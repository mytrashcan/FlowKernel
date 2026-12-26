import { workerCacheHistory } from './dependencyChecks'
import { BuildChecks } from './BuildChecks'
import { buildAdvice } from './readiness'
import { poolSummary } from './pool'
import type { Worker } from './useDashboard'
import { timestamp } from './format'
import { WorkflowSteps } from './WorkflowSteps'
import { useBuildLog } from './useBuildLog'
import { getBuildData, isPlatform, submitBuild } from './buildApi'
import { useEffect, useState } from 'react'
import { Download, GitCommitHorizontal, Play, Terminal, RefreshCw, GitBranch } from 'lucide-react'
import './builds.css'
import { GitHubEvents } from './GitHubEvents'
import { Deployments } from './Deployments'

interface Source {
  timeoutSeconds: number
  targets: { name: string; platform: string }[]
  writable: boolean
  id: string
  branch: string
  module: string
  image: string
}
interface Props {
  demo: boolean
  workers: Worker[]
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

function CacheSummary({ items }: { items: Build[] }) {
  const runs = items.filter(
    (b) => b.status === 'SUCCEEDED' && /^Docker workflow passed · cache (hit|miss)$/.test(b.output),
  )
  if (!runs.length) return null
  const hits = runs.filter((b) => b.output.endsWith(' hit'))
  const mean = (group: Build[]) => {
    const times = group.flatMap((b) => (b.elapsed_ms == null ? [] : [b.elapsed_ms]))
    return times.length
      ? (times.reduce((sum, t) => sum + t, 0) / times.length / 1000).toFixed(2) + ' s'
      : '—'
  }
  return (
    <section className="cacheSummary" aria-label="Dependency cache">
      <div>
        <strong>Cache hit rate · {Math.round((100 * hits.length) / runs.length)}%</strong>
        <meter min={0} max={runs.length} value={hits.length} aria-label="Cache hits" />
      </div>
      <span>
        {hits.length} hits in {runs.length} successful cache builds
      </span>
      <span>
        Mean duration · Cold {mean(runs.filter((b) => b.output.endsWith(' miss')))} · Warm{' '}
        {mean(hits)}
      </span>
      <details className="cacheHistory">
        <summary>Cache history by worker</summary>
        <p>
          Successful cache builds in this list. A previous hit does not guarantee the next build
          will find an entry.
        </p>
        {workerCacheHistory(runs).map(([name, row]) => (
          <div key={name}>
            <strong>{name}</strong>
            <span>
              {row.hits}/{row.runs} hits
            </span>
            <span>
              #{row.latest} · {row.hit ? 'Hit' : 'Miss'}
            </span>
          </div>
        ))}
      </details>
    </section>
  )
}

export function Builds({
  fallback,
  initialSource,
  ...props
}: Props & { initialSource?: string; fallback?: (tab: 'runs') => void }) {
  const [sources, setSources] = useState<Source[]>()
  const [name, setName] = useState(initialSource ?? 'flowkernel')
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let closed = false
    getBuildData<Source[]>('/sources')
      .then((list) => {
        if (closed) return
        if (!list.length && fallback) fallback('runs')
        else setSources(list)
      })
      .catch(() => {
        if (!closed) setFailed(true)
      })
    return () => {
      closed = true
    }
  }, [fallback])
  if (sources?.length === 0)
    return (
      <p className="builds">No repositories available. Ask an administrator for project access.</p>
    )
  const selected = sources?.find((s) => s.id === name)
  if (sources && !selected && initialSource === name)
    return (
      <p role="alert">
        The registered project is unavailable. Refresh Builds and check project access.
      </p>
    )
  const current = selected ?? sources?.[0]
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
  demo,
  workers,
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
  const automatic = isPlatform(worker)
  const platforms = [...new Set(current.targets.map((t) => t.platform))].sort()
  const [revision, setRevision] = useState('')
  const [items, setItems] = useState<Build[]>([])
  const pool = automatic ? poolSummary(worker, current.targets, workers, items) : null
  const [selected, select] = useState<number>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const active = items.find((item) => item.run_id === selected) ?? items[0]
  const id = active?.run_id
  const replacement = id ? items.find((item) => item.retry_of === id) : undefined
  const expired = active?.log_expired_at
  useEffect(() => {
    let closed = false,
      timer: number
    async function poll() {
      try {
        const list = await getBuildData<Build[]>(query)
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
    getBuildData<{ revision: string }>('/source' + query)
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
  const { log, reconnecting } = useBuildLog(id, expired)
  const advice = active ? buildAdvice(active.status, active.output ?? '', log) : ''
  async function submit() {
    setBusy(true)
    setError('')
    try {
      const res = await submitBuild(source, revision, worker, retry)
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
      setItems(await getBuildData<Build[]>(query))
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
        {!automatic && worker && workers.some((w) => w.name === worker && w.draining) && (
          <span role="status">
            This worker is draining. Named builds will wait until it resumes.
          </span>
        )}
        {automatic && retry && <span>Only enable for builds safe to repeat.</span>}
        {pool && (
          <section className="poolSummary" aria-label="Worker pool">
            <strong>
              {pool.online} / {pool.members.length} online · {pool.queued} queued
            </strong>
            <span>Auto assignments in the latest 50 project builds</span>
            <ul>
              {pool.members.map((m) => (
                <li key={m.name}>
                  <b>{m.name}</b> ·{' '}
                  {m.draining
                    ? 'Draining'
                    : m.online
                      ? m.running
                        ? 'Running'
                        : 'Online'
                      : 'Offline'}{' '}
                  · {m.completed} finished
                </li>
              ))}
            </ul>
            {pool.online > 0 && !pool.accepting && (
              <span role="status">All online workers are draining. Builds will wait.</span>
            )}
            {!pool.online && (
              <span role="status">Builds will wait for an authorized worker to connect.</span>
            )}
          </section>
        )}
        {!writable && <span>Read only</span>}
        <div className="targetInfo">
          <span>
            <GitBranch size={16} />
            {current.branch}
          </span>
          <span>
            Path <code>{current.module}</code>
          </span>
          {current.timeoutSeconds && <span>Timeout · {current.timeoutSeconds} s</span>}
          <span>{current.image ? 'Docker · ' + current.image : 'Host · Go → Linux ARM64'}</span>
        </div>
      </div>
      {writable && (
        <BuildChecks
          key={revision + ':' + refresh}
          source={source}
          revision={revision}
          workers={workers}
          image={current.image}
          targets={current.targets}
          latest={items.find((b) => b.revision === revision)}
          branch={current.branch}
          moduleDir={current.module}
          worker={worker}
          demo={demo}
          disabled={busy || loading}
        />
      )}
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
      <CacheSummary items={items} />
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
                <small>{timestamp(b.created_at, 'en-GB')}</small>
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
            {advice && <p className="setupIssue">{advice}</p>}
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
