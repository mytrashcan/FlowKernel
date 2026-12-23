import { apiFetch } from './api'
import { manifestProblem } from './readiness'

export async function checkManifest(source: string, revision: string) {
  const response = await apiFetch('/api/builds/preflight', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ source, revision }),
  })
  const errors: Record<number, string> = {
    403: 'Project operator access is required to check the build.',
    404: 'Repository unavailable. Check project access.',
    409: 'The branch changed. Refresh the commit and review it again.',
    423: 'Repository paused. Ask an administrator to resume it.',
    429: 'Repository sync in progress. Try again shortly.',
    503: 'Git fetch failed. Check the branch and repository credentials.',
  }
  if (!response.ok)
    throw Error(errors[response.status] ?? 'Cannot check the repository. Try again.')
  const result = await response.json()
  if (result.revision !== revision) throw Error('Unexpected revision. Refresh the commit.')
  const issue = manifestProblem(result.status)
  if (issue) throw Error(issue)
}

export async function getBuildData<T>(path: string): Promise<T> {
  const response = await apiFetch('/api/builds' + path, { cache: 'no-store' })
  if (response.status === 423) throw Error('Repository paused. Existing builds remain available.')
  if (!response.ok) throw new Error('Could not load build details.')
  return response.json()
}
// Platform targets use OS/architecture. A blank name selects the local pool.
export const isPlatform = (worker: string) => worker.includes('/')

export function submitBuild(source: string, revision: string, worker: string, retry: boolean) {
  const target = isPlatform(worker)
    ? { platform: worker, retryOnDisconnect: retry }
    : { worker: worker || undefined }
  return apiFetch('/api/builds', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ source, revision, ...target }),
  })
}
