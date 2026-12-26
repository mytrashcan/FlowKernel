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

export function buildAdvice(status: string, output: string, log = '') {
  if (status === 'INTERRUPTED')
    return 'Check the worker connection and look for a replacement run before retrying.'
  if (status === 'TIMED_OUT')
    return 'Time limit reached. Check the slowest step and cold cache. Prepare dependencies before increasing the project timeout.'
  if (status !== 'FAILED') return ''
  if (output.includes('missing .flowkernel.yml')) return fixes.WORKFLOW_MISSING
  if (output.includes('workflow image does not match'))
    return 'Match the workflow image exactly to the registered image, including the tag or digest.'
  if (output.includes('register a Docker image')) return fixes.IMAGE_REQUIRED
  const evidence = (output + '\n' + log).slice(-524288)
  if (
    /unable to find image|no such image|pull access denied|cannot identify local cache image/i.test(
      evidence,
    )
  )
    return 'Image missing. Check the approved tag or digest with worker doctor image on the assigned worker.'
  if (
    /ENOTCACHED|no matching distribution found|module lookup disabled|cannot access .*offline mode|no cached version|could not resolve .*offline|no matching package named/i.test(
      evidence,
    )
  )
    return 'Offline dependency missing. Prepare packages for this commit and run worker doctor deps with --verify before retrying.'
  if (/no space left on device|disk quota exceeded/i.test(evidence))
    return 'Storage exhausted. Check worker disk space and the container temporary workspace before retrying.'
  if (
    /cannot connect to the docker daemon|permission denied while trying to connect/i.test(evidence)
  )
    return 'Docker unavailable. Check the worker account and its Docker context.'
  if (/tests failed|FAILURES!!!|assertionerror|--- FAIL:|FAILED \(failures=/i.test(evidence))
    return 'Test failure. Inspect the first failed assertion in the build log and reproduce it at the reviewed commit.'
  if (output.includes('start Docker') || output.includes('exit status 125'))
    return 'Check Docker access on the selected worker and preload the registered image there.'
  if (output.includes('Docker workflow failed'))
    return 'Check the first failed step and make sure all dependencies are available offline.'
  return 'Open the build log and check the first error before retrying the reviewed commit.'
}

type Capability = Worker & {
  platform: string
  docker_reachable?: boolean | null
  go_installed?: boolean | null
  cache_configured?: boolean | null
}
export function environmentSummary(
  workers: Capability[],
  targets: { name: string; platform: string }[],
  worker: string,
  docker: boolean,
) {
  const pool = worker.includes('/')
  const selected = worker
    ? workers.filter(
        (w) =>
          w.online &&
          !w.draining &&
          (pool ? w.platform === worker : w.name === worker) &&
          targets.some((t) => t.name === w.name && t.platform === w.platform),
      )
    : localReadiness(workers).accepting
  const engine = docker ? 'Docker' : 'Go'
  const checks = selected.map((w) => (docker ? w.docker_reachable : w.go_installed))
  const missing = selected.filter((_, i) => checks[i] === false)
  const unknown = checks.filter((v) => v == null).length
  const disabled = docker ? selected.filter((w) => w.cache_configured === false) : []
  const notices: string[] = []
  if (missing.length)
    notices.push(engine + ' unavailable on ' + missing.map((w) => w.name).join(', ') + '.')
  if (unknown)
    notices.push(
      engine + ' status unknown on ' + unknown + (unknown === 1 ? ' worker.' : ' workers.'),
    )
  if (disabled.length)
    notices.push('Persistent cache disabled on ' + disabled.map((w) => w.name).join(', ') + '.')
  return {
    count: selected.length,
    confirmed: checks.filter((v) => v === true).length,
    engine,
    notices,
  }
}
