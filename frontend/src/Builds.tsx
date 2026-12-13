import { apiFetch } from './access'
import { useEffect, useState } from 'react'
import { Download, GitCommitHorizontal, Play, Terminal, RefreshCw, GitBranch } from 'lucide-react'
import './builds.css'
import { GitHubEvents } from './GitHubEvents'
import { Deployments } from './Deployments'

interface Source {
  targets: { name: string; platform: string }[]
  writable: boolean
  id: string
  branch: string
  module: string
  image: string
}
interface Props {
  labels: Record<string, string>
  writable: boolean
}
interface Build {
  log_expired_at: string | null
  artifact_expired_at: string | null
  source_id: string
  branch: string
  module_dir: string
  image: string
  artifact_name: string | null
  retry_on_disconnect: boolean
  retry_of: number | null
  target_worker: string | null
  target_platform: string | null
  run_id: number
  revision: string
  sha256: string | null
  artifact_size: number | null
  status: string
  created_at: string
  worker_name: string | null
  elapsed_ms: number | null
  output: string
  webhook: boolean
  github_event: string | null
  pr_number: number | null
  github_status: string | null
}

async function get<T>(path: string): Promise<T> {
  const response = await apiFetch('/api/builds' + path, { cache: 'no-store' })
  if (response.status === 423) throw Error('Repository paused. Existing builds remain available.')
  if (!response.ok) throw new Error('Could not load build details.')
  return response.json()
}

interface Step {
  id: string
  name: string
  needs: string[]
  status: string
  elapsedMs: number
}

function WorkflowSteps({ run, labels }: { run: Build; labels: Record<string, string> }) {
  const [steps, setSteps] = useState<Step[]>([])
  const [failed, setFailed] = useState(false)
  const { run_id: id, status } = run
  useEffect(() => {
    let closed = false,
      timer: number
    async function poll() {
      try {
        const next = await get<Step[]>('/' + id + '/steps')
        if (!closed) {
          setSteps(next)
          setFailed(false)
        }
      } catch {
        if (!closed) setFailed(true)
      } finally {
        if (!closed && (status === 'QUEUED' || status === 'RUNNING'))
          timer = window.setTimeout(poll, 850)
      }
    }
    poll()
    return () => {
      closed = true
      clearTimeout(timer)
    }
  }, [id, status])
  if (failed) return <p role="alert">Could not load step status.</p>
  if (!steps.length) return null
  return (
    <section className="workflowSteps" aria-label="Workflow steps">
      <div className="stepSummary">
        <strong>
          <GitBranch size={16} />
          Workflow steps
        </strong>
        <span>
          {steps.filter((s) => s.status === 'SUCCEEDED').length} / {steps.length} succeeded
        </span>
      </div>
      <ol>
        {steps.map((s) => (
          <li key={s.id} id={'step-' + id + '-' + s.id}>
            <span className={'badge ' + s.status}>{labels[s.status] ?? s.status}</span>
            <div>
              <b>{s.name}</b> {s.id !== s.name && <code>{s.id}</code>}
              {!!s.needs.length && (
                <div className="stepNeeds">
                  Needs{' '}
                  {s.needs.map((dep) => (
                    <a key={dep} href={'#step-' + id + '-' + dep}>
                      {dep}
                    </a>
                  ))}
                </div>
              )}
            </div>
            <small>{s.elapsedMs > 0 ? s.elapsedMs.toLocaleString() + ' ms' : '—'}</small>
          </li>
        ))}
      </ol>
    </section>
  )
}

export function Builds(props: Props) {
  const [sources, setSources] = useState<Source[]>()
  const [name, setName] = useState('flowkernel')
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let closed = false
    get<Source[]>('/sources')
      .then((list) => {
        if (!closed) setSources(list)
      })
      .catch(() => {
        if (!closed) setFailed(true)
      })
    return () => {
      closed = true
    }
  }, [])
  if (sources?.length === 0)
    return (
      <p className="builds">No repositories available. Ask an administrator for project access.</p>
    )
  const current = sources?.find((s) => s.id === name) ?? sources?.[0]
  if (!current || !sources)
    return (
      <p className="builds">{failed ? 'Could not load repositories.' : 'Loading repositories…'}</p>
    )
  return (
    <BuildPanel
      key={current.id}
      {...props}
      writable={props.writable && current.writable}
      sources={sources}
      current={current}
      change={setName}
    />
  )
}

function BuildPanel({
  labels,
  writable,
  sources,
  current,
  change,
}: Props & {
  sources: Source[]
  current: Source
  change: (value: string) => void
}) {
  const source = current.id
  const query = '?source=' + encodeURIComponent(source)
  const [refresh, reload] = useState(0)
  const [loading, setLoading] = useState(true)
  const [worker, setWorker] = useState('')
  const [retry, setRetry] = useState(false)
  const automatic = worker.includes('/')
  const platforms = [...new Set(current.targets.map((t) => t.platform))].sort()
  const [revision, setRevision] = useState('')
  const [items, setItems] = useState<Build[]>([])
  const [selected, select] = useState<number>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [log, setLog] = useState('')
  const [reconnecting, setReconnecting] = useState(false)
  const active = items.find((item) => item.run_id === selected) ?? items[0]
  const id = active?.run_id
  const replacement = id ? items.find((item) => item.retry_of === id) : undefined
  const expired = active?.log_expired_at
  useEffect(() => {
    let closed = false,
      timer: number
    async function poll() {
      try {
        const list = await get<Build[]>(query)
        if (!closed) setItems(list)
      } catch {
        if (!closed) setError('Could not refresh build history.')
      } finally {
        if (!closed) timer = window.setTimeout(poll, 1300)
      }
    }
    poll()
    return () => {
      closed = true
      clearTimeout(timer)
    }
  }, [query])
  useEffect(() => {
    let closed = false
    setLoading(true)
    get<{ revision: string }>('/source' + query)
      .then((s) => {
        if (!closed) setRevision(s.revision)
      })
      .catch((e) => {
        if (!closed) {
          setRevision('')
          setError(e instanceof Error ? e.message : 'Could not check the branch.')
        }
      })
      .finally(() => {
        if (!closed) setLoading(false)
      })
    return () => {
      closed = true
    }
  }, [query, refresh])
  useEffect(() => {
    setLog('')
    setReconnecting(false)
    if (!id || expired) return
    const events = new EventSource('/api/builds/' + id + '/events')
    const decoder = new TextDecoder()
    events.onopen = () => setReconnecting(false)
    events.onerror = () => setReconnecting(true)
    events.addEventListener('chunk', (e) => {
      const text = decoder.decode(
        Uint8Array.from(atob(e.data), (c) => c.charCodeAt(0)),
        { stream: true },
      )
      setLog((prev) => prev + text)
    })
    events.addEventListener('end', () => {
      events.close()
      const tail = decoder.decode()
      if (tail) setLog((prev) => prev + tail)
    })
    return () => events.close()
  }, [id, expired])
  async function submit() {
    setBusy(true)
    setError('')
    try {
      const res = await apiFetch('/api/builds', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source,
          revision,
          ...(automatic
            ? { platform: worker, retryOnDisconnect: retry }
            : { worker: worker || undefined }),
        }),
      })
      if (res.status === 400)
        throw Error('Invalid build target. Refresh to check available workers.')
      if (res.status === 409) {
        setRevision('')
        reload((n) => n + 1)
        throw Error('Branch changed. Review the new commit and try again.')
      }
      if (res.status === 423) {
        setRevision('')
        throw Error('Repository paused.')
      }
      if (res.status === 429) throw Error('Repository sync in progress. Try again shortly.')
      if (res.status === 503) throw Error('Could not fetch the commit from Git.')
      if (!res.ok) throw Error('Could not start build · ' + res.status)
      const next = await res.json()
      select(next.id)
      setItems(await get<Build[]>(query))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="builds">
      <div className="sourcePicker">
        <label>
          Repository
          <select
            aria-label="Repository"
            value={source}
            disabled={busy}
            onChange={(e) => change(e.target.value)}
          >
            {sources.map((item) => (
              <option key={item.id} value={item.id}>
                {item.id}
              </option>
            ))}
          </select>
        </label>
        {writable && current.targets.length > 0 && (
          <label>
            Worker
            <select
              aria-label="Worker"
              value={worker}
              disabled={busy}
              onChange={(e) => {
                setWorker(e.target.value)
                setRetry(false)
              }}
            >
              <option value="">Local pool</option>
              {platforms.map((p) => (
                <option key={p} value={p}>
                  Auto · {p}
                </option>
              ))}
              {current.targets.map((t) => (
                <option key={t.name} value={t.name}>
                  {t.name} · {t.platform}
                </option>
              ))}
            </select>
          </label>
        )}
        {automatic && (
          <label>
            <input
              type="checkbox"
              checked={retry}
              disabled={busy}
              onChange={(e) => setRetry(e.target.checked)}
            />
            Retry once on disconnect
          </label>
        )}
        {automatic && retry && <span>Only enable for builds safe to repeat.</span>}
        {!writable && <span>Read only</span>}
        <div className="targetInfo">
          <span>
            <GitBranch size={16} />
            {current.branch}
          </span>
          <span>
            Path <code>{current.module}</code>
          </span>
          <span>{current.image ? 'Docker · ' + current.image : 'Host · Go → Linux ARM64'}</span>
        </div>
      </div>
      <div className="line buildActions">
        <h2>Build history</h2>
        <code title={revision}>
          <GitCommitHorizontal size={17} />
          {loading ? 'Loading…' : revision.slice(0, 10) || 'Unavailable'}
        </code>
        <button
          aria-label="Refresh commit"
          disabled={busy || loading}
          onClick={() => {
            setError('')
            reload((n) => n + 1)
          }}
        >
          <RefreshCw size={16} />
        </button>
        <button
          className="primary"
          onClick={submit}
          disabled={!writable || !revision || busy || loading}
        >
          <Play />
          {busy ? 'Syncing…' : 'Test & build'}
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {!active ? (
        <div className="empty">Start a build to see test logs and artifacts here.</div>
      ) : (
        <div className="buildLayout">
          <aside aria-label="Build history">
            {items.map((b) => (
              <button
                key={b.run_id}
                aria-pressed={id === b.run_id}
                onClick={() => select(b.run_id)}
              >
                <div className="line">
                  <strong>#{b.run_id}</strong>
                  <span className={'badge ' + b.status}>{labels[b.status]}</span>
                </div>
                <small>
                  {b.revision.slice(0, 8)} ·{' '}
                  {b.pr_number
                    ? 'PR #' + b.pr_number
                    : b.webhook
                      ? 'GitHub'
                      : b.retry_of
                        ? 'Retry of #' + b.retry_of
                        : 'Manual'}
                </small>
                <small>
                  {new Date(b.created_at).toLocaleString('en-GB', { timeZone: 'Asia/Seoul' })}
                </small>
              </button>
            ))}
          </aside>
          <div className="buildDetail">
            {replacement && (
              <button onClick={() => select(replacement.run_id)}>
                View retry #{replacement.run_id} · {labels[replacement.status]}
              </button>
            )}
            <div className="line">
              <strong>
                <Terminal size={16} /> #{id} ·{' '}
                {active.worker_name ??
                  (active.status !== 'QUEUED'
                    ? 'Unassigned'
                    : 'Waiting for ' +
                      (active.target_worker ?? active.target_platform ?? 'a worker'))}
              </strong>
              <small>
                {reconnecting
                  ? 'Reconnecting to logs…'
                  : active.elapsed_ms == null
                    ? labels[active.status]
                    : active.elapsed_ms + ' ms'}
              </small>
            </div>
            {active.image && <WorkflowSteps key={active.run_id} run={active} labels={labels} />}
            <pre tabIndex={0} aria-label="Build log">
              {expired ? 'Log expired.' : log || 'Waiting for output…'}
            </pre>
            <p>{active.output}</p>
            <small>
              {active.source_id} · {active.branch} · {active.module_dir} ·{' '}
              {active.image || 'Go · Linux ARM64'}
            </small>
            {active.github_event && (
              <small>
                GitHub · {active.github_event} · {active.github_status ?? 'Status not sent'}
              </small>
            )}
            {active.target_platform && (
              <small>
                Remote target · {active.target_worker ?? 'Auto'} · {active.target_platform}
                {active.retry_on_disconnect ? ' · One retry on disconnect' : ''}
                {active.retry_of ? ' · Retry of #' + active.retry_of : ''}
              </small>
            )}
            <small>Git SHA · {active.revision}</small>
            {active.sha256 && active.status === 'SUCCEEDED' && (
              <>
                <small>SHA-256 · {active.sha256}</small>
                {active.artifact_expired_at ? (
                  <small>Artifact expired</small>
                ) : (
                  <a className="download" href={'/api/builds/' + id + '/artifact'} download>
                    <Download size={16} /> Download {active.artifact_name || 'executable'} ·{' '}
                    {(active.artifact_size ?? 0).toLocaleString()} B
                  </a>
                )}
              </>
            )}
          </div>
        </div>
      )}
      <GitHubEvents source={source} runs={items.map((item) => item.run_id)} select={select} />
      <Deployments source={source} run={active} writable={writable && !active?.pr_number} />
    </div>
  )
}
