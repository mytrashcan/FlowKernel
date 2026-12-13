import { apiFetch } from './api'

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
