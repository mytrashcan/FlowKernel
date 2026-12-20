import { timezone, clock } from './format'
import { useEffect, useState } from 'react'
import { apiFetch } from './api'
import type { Worker } from './useDashboard'
import { WorkerMaintenance } from './WorkerMaintenance'
import './operations.css'

interface Bucket {
  end_at: string
  succeeded: number
  failed: number
}
interface Snapshot {
  recordedAt: string
  queue: {
    ready: number
    delayed: number
    blocked: number
    running: number
    oldest_seconds: number
  }
  workers: { registered: number; online: number }
  hour: {
    completed: number
    succeeded: number
    failed: number
    run_p95_ms: number | null
    wait_p95_ms: number | null
  }
  buckets: Bucket[]
}
function duration(value: number | null) {
  if (value == null) return '—'
  return value >= 1000 ? (value / 1000).toFixed(2) + ' s' : Math.round(value) + ' ms'
}

export function Operations({ fleet, refresh }: { fleet?: Worker[]; refresh: () => Promise<void> }) {
  const [sample, setSample] = useState<Snapshot>()
  const [failed, setFailed] = useState(false)
  const [selected, select] = useState(11)
  useEffect(() => {
    let closed = false,
      timer: number
    async function load() {
      try {
        const response = await apiFetch('/api/operations', { cache: 'no-store' })
        if (!response.ok) throw Error()
        const snapshot = await response.json()
        if (!closed) {
          setSample(snapshot)
          setFailed(false)
        }
      } catch {
        if (!closed) setFailed(true)
      } finally {
        if (!closed) timer = window.setTimeout(load, 5000)
      }
    }
    load()
    return () => {
      closed = true
      clearTimeout(timer)
    }
  }, [])
  if (!sample)
    return <div className="empty">{failed ? 'Could not load metrics.' : 'Collecting metrics…'}</div>
  const { queue, workers, hour, buckets } = sample
  const peak = Math.max(1, ...buckets.map((b) => b.succeeded + b.failed))
  const current = buckets[selected]
  const stats = [
    ['Completed attempts', String(hour.completed)],
    [
      'Success rate',
      hour.completed ? ((hour.succeeded * 100) / hour.completed).toFixed(1) + '%' : '—',
    ],
    ['Queue P95', duration(hour.wait_p95_ms)],
    ['Runtime P95', duration(hour.run_p95_ms)],
  ]
  return (
    <div className="ops">
      <div className="line">
        <h2>Operations</h2>
        <small>
          {timezone} {clock(sample.recordedAt)} · Refreshes every 5 seconds
        </small>
      </div>
      {failed && <p role="alert">Refresh failed. Showing the last sample.</p>}
      {workers.online === 0 && <p role="alert">No workers online. Queued jobs cannot start.</p>}
      {queue.oldest_seconds > 60 && <p role="alert">A ready job has waited over a minute.</p>}
      {fleet && <WorkerMaintenance workers={fleet} refresh={refresh} />}
      <div className="opsLayout">
        <div>
          <h3>Last 60 minutes</h3>
          <div className="opsStats">
            {stats.map(([label, value]) => (
              <div key={label}>
                <small>{label}</small>
                <strong>{value}</strong>
              </div>
            ))}
          </div>
          <div className="line">
            <h3>Runs per 5 minutes</h3>
            <small>
              <i />
              Succeeded {hour.succeeded} <i className="failKey" />
              Unsuccessful {hour.failed}
            </small>
          </div>
          <div className="histogram" aria-label="Completed attempts by time">
            {buckets.map((b, i) => (
              <button
                key={i}
                aria-label={
                  clock(b.end_at) + ' · Succeeded ' + b.succeeded + ', failed ' + b.failed
                }
                aria-pressed={i === selected}
                onClick={() => select(i)}
              >
                <span>{b.succeeded + b.failed}</span>
                <div className="barArea">
                  <div className="failBar" style={{ height: (b.failed * 100) / peak + '%' }} />
                  <div className="okBar" style={{ height: (b.succeeded * 100) / peak + '%' }} />
                </div>
                <small>{clock(b.end_at).slice(0, 5)}</small>
              </button>
            ))}
          </div>
          <p className="bucketInfo">
            {clock(current.end_at)} · Previous 5 minutes · Succeeded {current.succeeded} ·
            Unsuccessful {current.failed}
          </p>
        </div>
        <aside>
          <h3>Queue overview</h3>
          {Object.entries({
            Ready: queue.ready,
            'Retry delay': queue.delayed,
            'Waiting for dependencies': queue.blocked,
            Running: queue.running,
            'Longest wait': duration(queue.oldest_seconds * 1000),
            'Online workers': workers.online + ' / ' + workers.registered,
          }).map(([label, n]) => (
            <div key={label} className="line">
              <span>{label}</span>
              <strong>{n}</strong>
            </div>
          ))}
        </aside>
      </div>
      <small>
        Retries count as separate attempts. Cancelled and skipped steps are excluded. P95 is the
        time at or below which 95% of samples fall.
      </small>
    </div>
  )
}
