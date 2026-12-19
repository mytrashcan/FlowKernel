import { setTimezone } from './format'
export const roles = { ADMIN: 'Admin', OPERATOR: 'Operator', VIEWER: 'Viewer' }
export type Role = keyof typeof roles
export interface Identity {
  timezone: string
  environment: string
  username: string
  role: Role
  csrf: string
}
let csrf = ''
export async function session(): Promise<Identity> {
  const res = await fetch('/api/session', { cache: 'no-store' })
  if (!res.ok) throw Error('Could not verify session.')
  const identity = await res.json()
  setTimezone(identity.timezone)
  csrf = identity.csrf
  return identity
}
export async function apiFetch(path: string, options: RequestInit = {}) {
  const headers = new Headers(options.headers)
  if (options.method === 'POST') headers.set('X-CSRF-TOKEN', csrf)
  const res = await fetch(path, { ...options, headers })
  if (res.status === 401) window.dispatchEvent(new Event('session-expired'))
  return res
}

// A rejected sign-in stays on the login form without firing session-expired.
export function signIn(body: URLSearchParams) {
  return fetch('/api/login', {
    method: 'POST',
    body,
    headers: { 'X-CSRF-TOKEN': csrf },
  })
}
