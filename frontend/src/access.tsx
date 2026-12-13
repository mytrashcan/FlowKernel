import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { Layers, LogIn, RefreshCw, UserPlus } from 'lucide-react'
import './access.css'
import { Repositories } from './Repositories'
import { Retention } from './Retention'

export const roles = { ADMIN: 'Admin', OPERATOR: 'Operator', VIEWER: 'Viewer' }
type Role = keyof typeof roles
export interface Identity {
  environment: string
  username: string
  role: Role
  csrf: string
}
let csrf = ''
async function session(): Promise<Identity> {
  const res = await fetch('/api/session', { cache: 'no-store' })
  if (!res.ok) throw Error('Could not verify session.')
  const identity = await res.json()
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

export function Access({
  children,
}: {
  children: (identity: Identity, logout: () => void) => ReactNode
}) {
  const [identity, setIdentity] = useState<Identity>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    async function reload() {
      try {
        const next = await session()
        if (active) setIdentity(next)
      } catch {
        if (active) setError('Cannot connect to the server.')
      }
    }
    function expire() {
      setIdentity(undefined)
      setError('Session expired. Sign in again.')
      reload()
    }
    reload()
    window.addEventListener('session-expired', expire)
    return () => {
      active = false
      window.removeEventListener('session-expired', expire)
    }
  }, [])
  async function login(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const fields = new FormData(e.currentTarget)
    const body = new URLSearchParams()
    fields.forEach((v, k) => body.set(k, String(v)))
    setBusy(true)
    setError('')
    try {
      const res = await fetch('/api/login', {
        method: 'POST',
        body,
        headers: { 'X-CSRF-TOKEN': csrf },
      })
      if (!res.ok)
        setError(res.status === 401 ? 'Check your username and password.' : 'Please sign in again.')
      setIdentity(await session())
    } catch {
      setError('Cannot connect to the server.')
    } finally {
      setBusy(false)
    }
  }
  async function logout() {
    try {
      const res = await apiFetch('/api/logout', { method: 'POST' })
      if (!res.ok) throw Error()
      setIdentity(undefined)
      setError('')
      setIdentity(await session())
    } catch {
      setError('Could not confirm sign-out. Try again.')
    }
  }
  if (identity?.username)
    return (
      <>
        {error && <div role="alert">{error}</div>}
        {children(identity, logout)}
      </>
    )
  return (
    <div className="accessPage">
      <article>
        <h1>
          <Layers /> FlowKernel
        </h1>
        <h2>Sign in to the console</h2>
        {identity ? (
          <form onSubmit={login}>
            <label>
              Username
              <input name="username" autoComplete="username" autoFocus required />
            </label>
            <label>
              Password
              <input name="password" type="password" autoComplete="current-password" required />
            </label>
            <button className="primary" disabled={busy}>
              <LogIn />
              Sign in
            </button>
          </form>
        ) : !error ? (
          <small>Connecting…</small>
        ) : (
          <button onClick={() => location.reload()}>Reconnect</button>
        )}
        {error && <p role="alert">{error}</p>}
      </article>
    </div>
  )
}

interface Account {
  username: string
  role: Role
  enabled: boolean
}
interface Secret {
  source_id: string
  name: string
  updated_at: string
}
interface Grant {
  username: string
  source: string
  role: 'VIEWER' | 'OPERATOR'
}
interface Audit {
  id: number
  actor: string
  created_at: string
  action: string
  target: string | null
  response_code: number
}
export function Admin({ username }: { username: string }) {
  const [users, setUsers] = useState<Account[]>([])
  const [grants, setGrants] = useState<Grant[]>([])
  const [projects, setProjects] = useState<{ id: string; image: string }[]>([])
  const [secrets, setSecrets] = useState<Secret[]>([])
  const [secretError, setSecretError] = useState('')
  const [project, selectProject] = useState('')
  const [events, setEvents] = useState<Audit[]>([])
  const [actor, setActor] = useState('')
  const [error, fail] = useState('')
  const [busy, setBusy] = useState(false)
  async function refresh() {
    try {
      const [u, a, p, g, k] = await Promise.all([
        apiFetch('/api/admin/users'),
        apiFetch('/api/admin/audit?actor=' + encodeURIComponent(actor)),
        apiFetch('/api/builds/sources'),
        apiFetch('/api/admin/projects'),
        apiFetch('/api/admin/secrets'),
      ])
      if (!u.ok || !a.ok || !p.ok || !g.ok || !k.ok) throw Error()
      setSecrets(await k.json())
      setProjects(await p.json())
      setGrants(await g.json())
      setUsers(await u.json())
      setEvents(await a.json())
    } catch {
      fail('Could not load administrative records.')
    }
  }
  useEffect(() => {
    refresh()
  }, [actor])
  async function change(path: string, data: unknown, form?: HTMLFormElement) {
    fail('')
    setBusy(true)
    try {
      const res = await apiFetch('/api/admin/users' + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      })
      if (!res.ok)
        throw Error(
          res.status === 409
            ? 'Account already exists or cannot be changed.'
            : 'Check the username and password requirements.',
        )
      form?.reset()
      await refresh()
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Operation failed.')
    } finally {
      setBusy(false)
    }
  }
  const ids = [
    ...new Set([
      ...projects.map((p) => p.id),
      ...grants.map((g) => g.source),
      ...secrets.map((s) => s.source_id),
    ]),
  ]
  const current = ids.includes(project) ? project : ids[0]
  const registered = projects.some((p) => p.id === current)
  async function grant(user: string, role: string) {
    if (!confirm(user + ' · ' + current + ' · Change access and end active sessions?')) return
    fail('')
    setBusy(true)
    try {
      const res = await apiFetch('/api/admin/projects/' + current + '/' + user, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role }),
      })
      if (!res.ok) throw Error()
      await refresh()
    } catch {
      fail('Could not change access. Check account and repository settings.')
    } finally {
      setBusy(false)
    }
  }
  const stored = secrets.filter((s) => s.source_id === current)
  async function saveSecret(name: string, form?: HTMLFormElement) {
    const exists = stored.some((s) => s.name === name)
    if (
      exists &&
      !confirm(
        current + ' · ' + name + (form ? ' · Replace this value?' : ' · Delete this secret?'),
      )
    )
      return
    setSecretError('')
    setBusy(true)
    try {
      const body = form ? JSON.stringify({ value: new FormData(form).get('value') }) : undefined
      form?.reset()
      const res = await apiFetch(
        '/api/admin/secrets/' + current + '/' + name + (form ? '' : '/remove'),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body,
        },
      )
      if (!res.ok)
        throw Error(
          res.status === 503 ? 'Server master key is missing.' : 'Check the secret name and value.',
        )
      await refresh()
    } catch (e) {
      setSecretError(e instanceof Error ? e.message : 'Could not update secret.')
    } finally {
      setBusy(false)
    }
  }
  const options = Object.entries(roles).map(([key, text]) => (
    <option key={key} value={key}>
      {text}
    </option>
  ))
  return (
    <div className="admin">
      <h2>User management</h2>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          change('', Object.fromEntries(new FormData(e.currentTarget)), e.currentTarget)
        }}
      >
        <label>
          Username
          <input
            name="username"
            pattern="[a-z][a-z0-9_\-]{2,31}"
            placeholder="Start with a lowercase letter"
            required
          />
        </label>
        <label>
          Initial password
          <input
            name="password"
            autoComplete="new-password"
            type="password"
            minLength={12}
            required
          />
        </label>
        <label>
          Role
          <select name="role" defaultValue="VIEWER">
            {options}
          </select>
        </label>
        <button className="primary" disabled={busy}>
          <UserPlus />
          Add account
        </button>
      </form>
      <small>
        Use 3–32 lowercase letters, digits, underscores or hyphens. Passwords require at least 12
        characters and at most 72 bytes.
      </small>
      {error && <p role="alert">{error}</p>}
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th>Account</th>
              <th>Role</th>
              <th>Status</th>
              <th>Access</th>
            </tr>
          </thead>
          <tbody>
            {users.map((u) => {
              const locked = u.username === username || u.username === 'admin' || busy
              const update = (role: string, enabled: boolean) => {
                if (confirm(u.username + ' · Change account settings and end active sessions?'))
                  change('/' + u.username, { role, enabled })
              }
              return (
                <tr key={u.username}>
                  <td>{u.username}</td>
                  <td>
                    <select
                      disabled={locked}
                      aria-label={u.username + ' Role'}
                      value={u.role}
                      onChange={(e) => update(e.target.value, u.enabled)}
                    >
                      {options}
                    </select>
                  </td>
                  <td>{u.enabled ? 'Active' : 'Disabled'}</td>
                  <td>
                    <button disabled={locked} onClick={() => update(u.role, !u.enabled)}>
                      {u.enabled ? 'Disable' : 'Enable'}
                    </button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <Repositories
        changed={async (id) => {
          await refresh()
          selectProject(id)
          setSecretError('')
        }}
      />
      <div className="line">
        <h2>Project permissions</h2>
        <select
          aria-label="Repository for permissions"
          disabled={busy}
          value={current ?? ''}
          onChange={(e) => {
            selectProject(e.target.value)
            setSecretError('')
          }}
        >
          {ids.map((id) => (
            <option key={id} value={id}>
              {id}
              {projects.some((p) => p.id === id) ? '' : ' · Unregistered'}
            </option>
          ))}
        </select>
      </div>
      <small>Admins manage all projects. Viewers cannot start builds.</small>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th>User</th>
              <th>Account role</th>
              <th>Project permissions</th>
            </tr>
          </thead>
          <tbody>
            {users
              .filter((u) => u.role !== 'ADMIN')
              .map((u) => {
                const role =
                  grants.find((g) => g.source === current && g.username === u.username)?.role ??
                  'NONE'
                return (
                  <tr key={u.username}>
                    <td>
                      {u.username}
                      {!u.enabled && ' · Disabled'}
                    </td>
                    <td>{roles[u.role]}</td>
                    <td>
                      <select
                        aria-label={u.username + ' Project permissions'}
                        disabled={busy || !current}
                        value={role}
                        onChange={(e) => grant(u.username, e.target.value)}
                      >
                        <option value="NONE">No access</option>
                        <option disabled={!registered} value="VIEWER">
                          Read
                        </option>
                        {u.role === 'OPERATOR' && (
                          <option disabled={!registered} value="OPERATOR">
                            Read and run
                          </option>
                        )}
                      </select>
                    </td>
                  </tr>
                )
              })}
          </tbody>
        </table>
      </div>
      <div className="line">
        <h2>Build secrets · {current}</h2>
      </div>
      {projects.find((p) => p.id === current)?.image ? (
        <div>
          <small>
            Use trusted repositories only. Version 2 steps request secrets by name. Saved values
            cannot be viewed again.
          </small>
          <form
            key={current}
            className="secretForm"
            autoComplete="off"
            onSubmit={(e) => {
              e.preventDefault()
              saveSecret(String(new FormData(e.currentTarget).get('name')), e.currentTarget)
            }}
          >
            <label>
              Name
              <input
                name="name"
                pattern="FK_[A-Z][A-Z0-9_]{0,47}"
                placeholder="FK_API_TOKEN"
                required
              />
            </label>
            <label>
              Value
              <input
                name="value"
                type="password"
                autoComplete="new-password"
                pattern="[ -~]{8,4096}"
                placeholder="8–4096 printable ASCII characters"
                required
              />
            </label>
            <button className="primary" disabled={busy}>
              Save secret
            </button>
          </form>
        </div>
      ) : (
        <small>Register a Docker image to enable build secrets.</small>
      )}
      {secretError && <p role="alert">{secretError}</p>}
      {!!stored.length && (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Updated · KST</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {stored.map((s) => (
                <tr key={s.name}>
                  <td>
                    <code>{s.name}</code>
                  </td>
                  <td>
                    {new Date(s.updated_at).toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' })}
                  </td>
                  <td>
                    <button disabled={busy} onClick={() => saveSecret(s.name)}>
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {registered && <Retention key={current} source={current} />}
      <div className="line">
        <h2>Audit log</h2>
        <select
          value={actor}
          aria-label="Filter by actor"
          onChange={(e) => setActor(e.target.value)}
        >
          <option value="">All · Last 100</option>
          {[
            ...new Set([
              ...users.map((u) => u.username),
              'anonymous',
              'github',
              'system:retention',
            ]),
          ].map((a) => (
            <option key={a}>{a}</option>
          ))}
        </select>
        <button onClick={refresh}>
          <RefreshCw />
          Refresh
        </button>
      </div>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th>Time · KST</th>
              <th>User</th>
              <th>Request</th>
              <th>Target</th>
              <th>Response</th>
            </tr>
          </thead>
          <tbody>
            {events.map((e) => (
              <tr key={e.id}>
                <td>
                  {new Date(e.created_at).toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' })}
                </td>
                <td>{e.actor}</td>
                <td>
                  <code>{e.action}</code>
                </td>
                <td>{e.target ?? '—'}</td>
                <td>
                  <span className={'badge ' + (e.response_code < 400 ? 'SUCCEEDED' : 'FAILED')}>
                    {e.response_code}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
