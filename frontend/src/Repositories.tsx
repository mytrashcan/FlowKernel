import { useEffect, useState, type FormEvent } from 'react'
import { GitBranch, KeyRound, Plus, RefreshCw } from 'lucide-react'
import { Discovery, analyzeRepository, type Report } from './Discovery'
import { apiFetch } from './api'

interface Source {
  id: string
  origin: string
  branch: string
  module: string
  image: string
}
interface Repo {
  source: Source
  enabled: boolean
  authenticated: boolean
  generation: number
  allowed: boolean
}
interface Catalog {
  items: Repo[]
  hosts: string[]
  canEncrypt: boolean
}
const base = '/api/admin/sources'

function Credentials() {
  return (
    <>
      <label>
        Git username
        <input
          name="gitUser"
          required
          autoComplete="off"
          maxLength={128}
          placeholder="Read-only account"
        />
      </label>
      <label>
        Read token
        <input
          name="gitToken"
          type="password"
          required
          minLength={8}
          maxLength={4096}
          autoComplete="new-password"
        />
      </label>
    </>
  )
}

export function Repositories({
  changed,
  back,
}: {
  changed: (id: string) => Promise<void>
  back?: () => void
}) {
  const [report, setReport] = useState<Report>()
  const [catalog, setCatalog] = useState<Catalog>()
  const [editing, edit] = useState(back ? '+' : '')
  const [authenticated, setAuthenticated] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, show] = useState('')
  const [error, fail] = useState('')
  async function load() {
    try {
      const res = await apiFetch(base, { cache: 'no-store' })
      if (!res.ok) throw Error()
      setCatalog(await res.json())
    } catch {
      fail('Could not load repositories.')
    }
  }
  useEffect(() => {
    load()
  }, [])
  async function analyze(form: HTMLFormElement) {
    if (busy) return
    for (const input of form.querySelectorAll<HTMLInputElement>(
      'input:not([name=id]):not([name=image])',
    )) {
      if (!input.reportValidity()) return
    }
    setReport(undefined)
    setBusy(true)
    fail('')
    show('')
    try {
      const result = await analyzeRepository(form)
      if (form.isConnected) setReport(result)
    } catch (error) {
      fail(error instanceof Error ? error.message : 'Analysis failed.')
    } finally {
      setBusy(false)
    }
  }
  function toggle(id: string) {
    setReport(undefined)
    edit(id === editing ? '' : id)
    setAuthenticated(false)
    fail('')
    show('')
  }
  async function submit(id: string, action: string, body: object) {
    setBusy(true)
    show('')
    fail('')
    try {
      const path = action === 'create' ? base : base + '/' + id + '/' + action
      const res = await apiFetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!res.ok) {
        const messages: Record<number, string> = {
          400: 'Check the URL, branch, directory, image and credentials.',
          403: 'Use an HTTPS host allowed by the server.',
          409: 'ID in use or settings changed. Refresh the list.',
          429: 'Repository sync in progress. Try again shortly.',
          503: 'Connection failed. Check the branch, read access, certificate and master key.',
        }
        if (res.status === 409) await load()
        throw Error(messages[res.status] ?? 'Repository request failed.')
      }
      const result = await res.json()
      edit('')
      setAuthenticated(false)
      if (back) {
        await changed(id)
        return
      }
      await Promise.all([load(), changed(id)])
      show(
        id +
          ' · ' +
          (result.revision ? 'Connected · ' + result.revision.slice(0, 12) : 'Settings updated.'),
      )
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Connection failed.')
    } finally {
      setBusy(false)
    }
  }
  function save(e: FormEvent<HTMLFormElement>, repo?: Repo) {
    e.preventDefault()
    const form = e.currentTarget
    const data = new FormData(form)
    const text = (name: string) => String(data.get(name) ?? '')
    const credentials = { username: text('gitUser'), token: text('gitToken') }
    const input = form.querySelector<HTMLInputElement>('[name=gitToken]')
    if (input) input.value = ''
    if (repo)
      return submit(repo.source.id, 'rotate', { generation: repo.generation, ...credentials })
    const source = {
      id: text('id'),
      origin: text('origin'),
      branch: text('branch'),
      module: text('module'),
      image: text('image'),
    }
    return submit(source.id, 'create', { source, ...credentials })
  }
  return (
    <section className="repoAdmin">
      <div className="line">
        <h2>{back ? 'Connect a repository' : 'Repository management'}</h2>
        {back && (
          <button disabled={busy} onClick={back}>
            Back to guide
          </button>
        )}
        <button
          disabled={busy}
          aria-label="Refresh repositories"
          onClick={() => {
            fail('')
            load()
          }}
        >
          <RefreshCw />
        </button>
        {!back && (
          <button
            disabled={busy || !catalog?.hosts.length}
            className="primary"
            onClick={() => toggle('+')}
          >
            <Plus />
            {editing === '+' ? 'Close' : 'Add repository'}
          </button>
        )}
      </div>
      <small>
        Allowed hosts · {catalog?.hosts.join(', ') || 'None'}
        {!back && ' · Manage file-based repositories in the server configuration.'}
      </small>
      {back && (
        <p>
          Start with the URL and branch. Review the suggested workflow or enter your own settings.
          Registration opens Builds without starting a job.
        </p>
      )}
      {back && catalog && !catalog.hosts.length && (
        <p role="alert">
          No Git hosts are allowed. Configure FLOWKERNEL_GIT_HOSTS on the controller first.
        </p>
      )}
      {editing === '+' && !!catalog?.hosts.length && (
        <form
          autoComplete="off"
          inert={busy}
          onChange={(e) => {
            if (
              e.target.getAttribute('name') !== 'id' &&
              !(e.target as HTMLElement).closest('.discovery')
            )
              setReport(undefined)
          }}
          onSubmit={(e) => save(e)}
        >
          <label className="wide">
            HTTPS clone URL
            <input
              type="url"
              name="origin"
              placeholder="https://github.com/team/ledger.git"
              required
              maxLength={512}
            />
          </label>
          <label>
            Branch
            <input name="branch" defaultValue="main" required />
          </label>
          <label>
            Git authentication
            <select
              value={authenticated ? 'token' : 'public'}
              onChange={(e) => setAuthenticated(e.target.value === 'token')}
            >
              <option value="public">Public repository</option>
              <option value="token" disabled={!catalog?.canEncrypt}>
                Read token{catalog?.canEncrypt ? '' : ' · Key required'}
              </option>
            </select>
          </label>
          {authenticated && <Credentials />}
          <Discovery
            key={report?.revision ?? 'empty'}
            report={report}
            disabled={busy}
            analyze={analyze}
          />
          <label>
            Project ID
            <input name="id" pattern="[a-z][a-z0-9_\-]{0,39}" placeholder="ledger" required />
          </label>
          <label>
            Build directory
            <input name="module" defaultValue="." required />
          </label>
          <label>
            Docker image
            <input name="image" required placeholder="python:3.13-slim" />
          </label>
          <small className="wide">
            The ID and URL are permanent. Use a trusted branch and a preloaded image.
          </small>
          <button disabled={busy} className="primary">
            Verify and register
          </button>
        </form>
      )}
      {!back &&
        catalog?.items.map((repo) => {
          const { source: s, enabled, authenticated, allowed, generation } = repo
          const action = (op: string) => submit(s.id, op, { generation })
          return (
            <div className="repoRow" key={s.id}>
              <div className="line">
                <GitBranch size={16} />
                <strong>{s.id}</strong>
                <span className={'badge ' + (allowed && enabled ? 'SUCCEEDED' : 'WAITING')}>
                  {!allowed ? 'Host blocked' : enabled ? 'Active' : 'Paused'}
                </span>
                <span>{authenticated ? 'Token' : 'Anonymous'}</span>
              </div>
              <code>{s.origin}</code>
              <small>
                {s.branch} · {s.module === '.' ? 'Root' : s.module} · {s.image}
              </small>
              <div className="line">
                <button disabled={busy || !allowed} onClick={() => action('check')}>
                  Check connection
                </button>
                <button
                  disabled={busy || (!allowed && !enabled)}
                  onClick={() => action(enabled ? 'pause' : 'resume')}
                >
                  {enabled ? 'Pause' : 'Resume'}
                </button>
                <button
                  disabled={busy || !allowed || !catalog.canEncrypt}
                  onClick={() => toggle(s.id)}
                >
                  <KeyRound />
                  {editing === s.id ? 'Close' : authenticated ? 'Rotate token' : 'Add token'}
                </button>
                {authenticated && (
                  <button
                    disabled={busy}
                    onClick={() => {
                      if (confirm(s.id + ' · Remove stored credentials and pause new builds?'))
                        action('forget')
                    }}
                  >
                    Forget credentials
                  </button>
                )}
              </div>
              {editing === s.id && (
                <form autoComplete="off" onSubmit={(e) => save(e, repo)}>
                  <Credentials />
                  <button disabled={busy}>Verify and save</button>
                </form>
              )}
            </div>
          )
        })}
      {busy && <p role="status">Working…</p>}
      {message && <p role="status">{message}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
