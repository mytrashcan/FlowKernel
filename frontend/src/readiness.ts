type Worker = { name: string; online: boolean; draining: boolean }

export function localReadiness<T extends Worker>(workers: T[]) {
  const online = workers.filter((w) => w.online && ['alpha', 'beta'].includes(w.name))
  const accepting = online.filter((w) => !w.draining)
  return { online, accepting }
}

const fixes: Record<string, string> = {
  MODULE_MISSING: 'Build directory not found. Check the module path and branch.',
  IMAGE_REQUIRED: 'This directory contains .flowkernel.yml. Register it with a Docker image.',
  WORKFLOW_MISSING:
    'Commit .flowkernel.yml in the build directory, push it and refresh the commit.',
  GO_MODULE_MISSING: 'Commit go.mod in the Go build directory or select the correct module.',
  NOT_REGULAR: 'Use a regular file for the build manifest. Links and directories cannot be used.',
  WORKFLOW_SIZE: 'Use a non-empty .flowkernel.yml no larger than 16 KiB.',
}

export function manifestProblem(status: string) {
  return status === 'FOUND'
    ? ''
    : (fixes[status] ?? 'Unexpected check result. Refresh the commit and try again.')
}

export function buildAdvice(status: string, output: string) {
  if (status === 'INTERRUPTED')
    return 'Check the worker connection and look for a replacement run before retrying.'
  if (status === 'TIMED_OUT')
    return 'Review the last logged step. Check for slow commands and unavailable offline dependencies.'
  if (status !== 'FAILED') return ''
  if (output.includes('missing .flowkernel.yml')) return fixes.WORKFLOW_MISSING
  if (output.includes('workflow image does not match'))
    return 'Match the workflow image exactly to the registered image, including the tag or digest.'
  if (output.includes('register a Docker image')) return fixes.IMAGE_REQUIRED
  if (output.includes('start Docker') || output.includes('exit status 125'))
    return 'Check Docker access on the selected worker and preload the registered image there.'
  if (output.includes('Docker workflow failed'))
    return 'Check the first failed step and make sure all dependencies are available offline.'
  return 'Open the build log and check the first error before retrying the reviewed commit.'
}
