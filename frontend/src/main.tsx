import { useEffect, useRef, useState, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import {
  ChartColumn,
  Shield,
  Hammer,
  GitBranch,
  Activity,
  Layers,
  CalendarClock,
  Plus,
  Clock,
  CircleCheck,
  CircleAlert,
  X,
  ArrowRight,
  ChevronRight,
  Pause,
  Play,
  Trash2,
  RefreshCw,
} from 'lucide-react'
import './styles.css'
import { Operations } from './Operations'
import { Access, Admin, roles, apiFetch, type Identity } from './access'
import { FirstBuild } from './FirstBuild'
import { Builds } from './Builds'
import { Pipelines } from './Pipelines'

const jobs: Record<string, string> = {
  'worker-ci': 'Repository build',
  inventory: 'System inventory',
  success: 'Success demo',
  failure: 'Failure demo',
  slow: 'Timeout demo',
}
const labels: Record<string, string> = {
  SKIPPED: 'Skipped',
  WAITING: 'Blocked',
  QUEUED: 'Queued',
  RUNNING: 'Running',
  SUCCEEDED: 'Succeeded',
  FAILED: 'Failed',
  TIMED_OUT: 'Timed out',
  CANCELLED: 'Cancelled',
  INTERRUPTED: 'Interrupted',
}
const priorities = ['Low', 'Normal', 'High']
interface Worker {
  name: string
  platform: string
  online: boolean
  last_seen: string
  active_id: number | null
}
interface Job {
  id: number
  job: string
  priority: number
  retries: number
}
interface Run extends Job {
  project_writable: boolean
  pipeline_id: number | null
  step_name: string | null
  status: string
  attempt: number
  retry_of: number | null
  schedule_id: number | null
  output: string
  started_at: string | null
  finished_at: string | null
  available_at: string
  created_at: string
  worker_name: string | null
  elapsed_ms: number | null
  exit_code: number | null
}
interface Schedule extends Job {
  cron: string
  next_at: string | null
}
const date = (value: string | null) =>
  value ? new Date(value).toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }) : '—'
const duration = (r: Run) => (r.elapsed_ms == null ? '—' : r.elapsed_ms + ' ms')
const badge = (r: Run) => <span className={'badge ' + r.status}>{labels[r.status]}</span>

async function read<T>(path: string): Promise<T> {
  const res = await apiFetch('/api/' + path, { cache: 'no-store' })
  if (!res.ok) throw Error(String(res.status))
  return res.json()
}

function App({ identity, logout }: { identity: Identity; logout: () => void }) {
  const writable = identity.role !== 'VIEWER'
  const [workers, setWorkers] = useState<Worker[]>([])
  const [runs, setRuns] = useState<Run[]>([])
  const [schedules, setSchedules] = useState<Schedule[]>([])
  const [tab, setTab] = useState<
    'runs' | 'schedules' | 'pipelines' | 'builds' | 'admin' | 'operations'
  >('runs')
  const [setup, setSetup] = useState<boolean>()
  const [filter, setFilter] = useState('')
  const [connected, connect] = useState<boolean | null>(null)
  const [error, fail] = useState('')
  const [busy, setBusy] = useState(false)
  const [recurring, repeat] = useState(false)
  const [selected, select] = useState<number | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const seq = useRef(0)
  const detail = runs.find((r) => r.id === selected)
  async function refresh() {
    const key = ++seq.current
    try {
      const [w, r, s] = await Promise.all([
        read<Worker[]>('workers'),
        read<Run[]>('runs'),
        read<Schedule[]>('schedules'),
      ])
      if (key !== seq.current) return
      setWorkers(w)
      setRuns(r)
      setSchedules(s)
      connect(true)
      setSetup(
        (previous) =>
          previous ??
          (identity.role === 'ADMIN' && r.length === 0 && identity.environment === 'DEMO'),
      )
    } catch {
      if (key === seq.current) connect(false)
    }
  }
  useEffect(() => {
    refresh()
    const timer = setInterval(refresh, 1500)
    return () => clearInterval(timer)
  }, [])
  async function send(path: string, done?: () => void) {
    if (busy) return
    setBusy(true)
    fail('')
    try {
      const res = await apiFetch('/api/' + path, { method: 'POST' })
      if (!res.ok)
        throw Error(
          res.status === 409
            ? 'Job already left the queue.'
            : res.status === 400
              ? 'Check the job settings and cron expression.'
              : 'Request failed · ' + res.status,
        )
      done?.()
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Server unavailable')
    } finally {
      setBusy(false)
      refresh()
    }
  }
  function register(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const params = new URLSearchParams()
    new FormData(e.currentTarget).forEach((value, key) => params.set(key, String(value)))
    const target = recurring ? 'schedules' : 'runs'
    send(target + '?' + params, () => {
      setTab(target)
      setFilter('')
      dialog.current?.close()
    })
  }
  function open(id: number | null) {
    fail('')
    select(id)
    repeat(tab === 'schedules')
    dialog.current?.showModal()
  }
  const cards = [
    { label: 'Queued', icon: Clock, states: ['QUEUED'], color: 'amber' },
    { label: 'Running', icon: Activity, states: ['RUNNING'], color: 'blue' },
    { label: 'Succeeded', icon: CircleCheck, states: ['SUCCEEDED'], color: 'green' },
    {
      label: 'Unsuccessful',
      icon: CircleAlert,
      states: ['FAILED', 'TIMED_OUT', 'INTERRUPTED'],
      color: 'red',
    },
  ]
  const visible = runs.filter((r) => !filter || r.status === filter)
  return (
    <>
      <header>
        <nav>
          <Layers size={26} />
          FlowKernel<span className="env">{identity.environment}</span>
          <small className={connected ? 'online' : ''}>
            {connected === null ? 'Connecting' : connected ? '● Connected' : 'Disconnected'}
          </small>
          <span className="identity">
            {identity.username} · {roles[identity.role]}
          </span>
          <button onClick={logout}>Sign out</button>
        </nav>
      </header>
      <main>
        {setup ? (
          <FirstBuild
            workers={workers}
            labels={labels}
            close={(builds) => {
              setSetup(false)
              setTab(builds ? 'builds' : 'runs')
            }}
          />
        ) : (
          <>
            <div className="line hero">
              <div>
                <h1>Job dashboard</h1>
                <small>Last 100 runs · Korea Standard Time</small>
              </div>
              <div className="line">
                {identity.role === 'ADMIN' && (
                  <button onClick={() => setSetup(true)}>Quick start</button>
                )}
                <button className="primary" disabled={!writable} onClick={() => open(null)}>
                  <Plus />
                  New job
                </button>
              </div>
            </div>
            <div className="cards">
              {cards.map((c) => (
                <article key={c.label}>
                  <span className={c.color}>
                    <c.icon />
                  </span>
                  <div>
                    {c.label}
                    <b>{runs.filter((r) => c.states.includes(r.status)).length}</b>
                  </div>
                </article>
              ))}
            </div>
            <div className="nodes" aria-label="Worker status">
              <strong>
                Workers {workers.filter((w) => w.online).length}/{workers.length}
              </strong>
              {workers.map((w) => (
                <div key={w.name} className="node" title={'Last seen ' + date(w.last_seen)}>
                  <i className={w.online ? 'alive' : ''} />
                  <b>{w.name}</b>
                  <small>{w.platform}</small>
                  <span>
                    {!w.online ? 'Disconnected' : w.active_id ? 'Run #' + w.active_id : 'Idle'}
                  </span>
                </div>
              ))}
            </div>
            {error && !dialog.current?.open && <p role="alert">{error}</p>}
            <section>
              <div className="line tabs">
                <button aria-pressed={tab === 'runs'} onClick={() => setTab('runs')}>
                  <Activity />
                  Run history
                </button>
                <button aria-pressed={tab === 'schedules'} onClick={() => setTab('schedules')}>
                  <CalendarClock />
                  Schedules ({schedules.length})
                </button>
                <button aria-pressed={tab === 'pipelines'} onClick={() => setTab('pipelines')}>
                  <GitBranch />
                  Pipelines
                </button>
                <button aria-pressed={tab === 'builds'} onClick={() => setTab('builds')}>
                  <Hammer />
                  Builds
                </button>
                <button aria-pressed={tab === 'operations'} onClick={() => setTab('operations')}>
                  <ChartColumn />
                  Operations
                </button>
                {identity.role === 'ADMIN' && (
                  <button aria-pressed={tab === 'admin'} onClick={() => setTab('admin')}>
                    <Shield />
                    Administration
                  </button>
                )}
                {tab === 'runs' && (
                  <select
                    aria-label="Filter by status"
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                  >
                    <option value="">All statuses</option>
                    {Object.entries(labels).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                )}
              </div>
              {tab === 'operations' ? (
                <Operations />
              ) : tab === 'admin' && identity.role === 'ADMIN' ? (
                <Admin username={identity.username} />
              ) : tab === 'builds' ? (
                <Builds labels={labels} writable={writable} />
              ) : tab === 'pipelines' ? (
                <Pipelines labels={labels} writable={writable} />
              ) : (
                <>
                  <div className="scroll">
                    {tab === 'runs' ? (
                      <table>
                        <thead>
                          <tr>
                            {[
                              'Run ID',
                              'Job',
                              'Status',
                              'Priority',
                              'Attempt',
                              'Submitted',
                              'Duration',
                              '',
                            ].map((h) => (
                              <th key={h}>{h}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {visible.map((r) => (
                            <tr key={r.id}>
                              <td>#{r.id}</td>
                              <td>
                                <strong>{jobs[r.job]}</strong>
                                {r.pipeline_id && (
                                  <small>
                                    #{r.pipeline_id} · {r.step_name}
                                  </small>
                                )}
                                {r.schedule_id && <small>Schedule #{r.schedule_id}</small>}
                                {r.retry_of && <small>Retry of #{r.retry_of}</small>}
                              </td>
                              <td>
                                {badge(r)}
                                <small>{r.worker_name}</small>
                              </td>
                              <td>{priorities[r.priority]}</td>
                              <td>
                                {r.attempt}/{r.retries + 1}
                              </td>
                              <td>{date(r.created_at).slice(5)}</td>
                              <td>{duration(r)}</td>
                              <td>
                                <button onClick={() => open(r.id)}>
                                  Details
                                  <ChevronRight />
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    ) : (
                      <table>
                        <thead>
                          <tr>
                            {[
                              'Schedule ID',
                              'Job',
                              'Cron',
                              'Priority',
                              'Retries',
                              'Next run',
                              'Actions',
                            ].map((h) => (
                              <th key={h}>{h}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {schedules.map((s) => {
                            const act = (name: string) => send('schedules/' + s.id + '/' + name)
                            return (
                              <tr key={s.id}>
                                <td>#{s.id}</td>
                                <td>{jobs[s.job]}</td>
                                <td>
                                  <code>{s.cron}</code>
                                </td>
                                <td>{priorities[s.priority]}</td>
                                <td>{s.retries}</td>
                                <td>{s.next_at ? date(s.next_at) : 'Paused'}</td>
                                <td>
                                  <div className="line">
                                    <button
                                      disabled={!writable || busy}
                                      onClick={() => act(s.next_at ? 'pause' : 'resume')}
                                    >
                                      {s.next_at ? (
                                        <>
                                          <Pause />
                                          Pause
                                        </>
                                      ) : (
                                        <>
                                          <Play />
                                          Resume
                                        </>
                                      )}
                                    </button>
                                    <button
                                      aria-label={'Schedule ' + s.id + ' Delete'}
                                      disabled={!writable || busy}
                                      onClick={() => {
                                        if (confirm('Remove schedule? Existing runs will be kept.'))
                                          act('remove')
                                      }}
                                    >
                                      <Trash2 />
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            )
                          })}
                        </tbody>
                      </table>
                    )}
                  </div>
                  {!(tab === 'runs' ? visible : schedules).length && (
                    <div className="empty">
                      {connected === false
                        ? 'Check your server connection.'
                        : tab === 'runs'
                          ? 'No runs to display.'
                          : 'No schedules yet.'}
                    </div>
                  )}
                </>
              )}
            </section>
          </>
        )}
      </main>
      <dialog
        ref={dialog}
        onClose={() => {
          select(null)
          fail('')
        }}
      >
        <div className="line">
          <h2>{selected ? 'Run #' + selected : 'New job'}</h2>
          <button aria-label="Close" onClick={() => dialog.current?.close()}>
            <X />
          </button>
        </div>
        {selected ? (
          detail ? (
            <>
              <h3>
                {jobs[detail.job]} {badge(detail)}
              </h3>
              <dl>
                {Object.entries({
                  Worker: detail.worker_name ?? '—',
                  Submitted: date(detail.created_at),
                  Ready: date(detail.available_at),
                  Start: date(detail.started_at),
                  Finished: date(detail.finished_at),
                  'Exit code': detail.exit_code ?? '—',
                  Duration: duration(detail),
                }).map(([k, v]) => (
                  <div className="line" key={k}>
                    <dt>{k}</dt>
                    <dd>{v}</dd>
                  </div>
                ))}
              </dl>
              <pre>{detail.output || 'No output'}</pre>
              {detail.status === 'QUEUED' ? (
                <button
                  disabled={!writable || !detail.project_writable || busy}
                  onClick={() =>
                    send('runs/' + selected + '/cancel', () => dialog.current?.close())
                  }
                >
                  Cancel queued run
                </button>
              ) : (
                !detail.pipeline_id &&
                detail.job !== 'worker-ci' &&
                detail.status !== 'RUNNING' && (
                  <button
                    disabled={!writable || busy}
                    onClick={() =>
                      send(
                        'runs?job=' +
                          detail.job +
                          '&priority=' +
                          detail.priority +
                          '&retries=' +
                          detail.retries,
                        () => {
                          setFilter('')
                          dialog.current?.close()
                        },
                      )
                    }
                  >
                    <RefreshCw />
                    Run again
                  </button>
                )
              )}
            </>
          ) : (
            <p>This run is outside the latest 100.</p>
          )
        ) : (
          <form onSubmit={register}>
            <label>
              Job
              <select name="job">
                {Object.entries(jobs)
                  .filter(([k]) => k !== 'worker-ci')
                  .map(([k, v]) => (
                    <option value={k} key={k}>
                      {v}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              Run mode
              <select
                value={recurring ? 'schedule' : 'now'}
                onChange={(e) => repeat(e.target.value === 'schedule')}
              >
                <option value="now">Run now</option>
                <option value="schedule">Recurring</option>
              </select>
            </label>
            {recurring && (
              <label>
                Cron expression · Asia/Seoul
                <input name="cron" required defaultValue="0 0 9 * * *" maxLength={100} />
                <small>Second, minute, hour, day, month, weekday · Default 9 AM daily</small>
              </label>
            )}
            <div className="line">
              <label>
                Priority
                <select name="priority" defaultValue="1">
                  {priorities.map((v, i) => (
                    <option key={i} value={i}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Automatic retries
                <select name="retries">
                  {[0, 1, 2, 3].map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <button className="primary" disabled={!writable || busy}>
              {recurring ? 'Create schedule' : 'Queue job'}
              <ArrowRight />
            </button>
          </form>
        )}
        {error && <p role="alert">{error}</p>}
      </dialog>
    </>
  )
}
createRoot(document.getElementById('root')!).render(
  <Access>{(identity, logout) => <App identity={identity} logout={logout} />}</Access>,
)
