import { RefreshCw } from 'lucide-react'
import type { Run } from './useDashboard'
export const jobs: Record<string, string> = {
  'worker-ci': 'Repository build',
  inventory: 'System inventory',
  success: 'Success demo',
  failure: 'Failure demo',
  slow: 'Timeout demo',
}
export const labels: Record<string, string> = {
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
export const priorities = ['Low', 'Normal', 'High']
export const date = (value: string | null) =>
  value ? new Date(value).toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }) : '—'
export const duration = (r: Run) => (r.elapsed_ms == null ? '—' : r.elapsed_ms + ' ms')
export const badge = (r: Run) => <span className={'badge ' + r.status}>{labels[r.status]}</span>

type Props = {
  detail: Run | undefined
  writable: boolean
  busy: boolean
  send: (path: string, done: () => void) => void
  close: () => void
  clearFilter: () => void
}

export function RunDetails({ detail, writable, busy, send, close, clearFilter }: Props) {
  if (!detail) return <p>This run is outside the latest 100.</p>
  const queued = detail.status === 'QUEUED'
  const repeatable =
    !queued && !detail.pipeline_id && detail.job !== 'worker-ci' && detail.status !== 'RUNNING'
  const repeatRun = () => {
    const params = new URLSearchParams({
      job: detail.job,
      priority: String(detail.priority),
      retries: String(detail.retries),
    })
    send('runs?' + params, () => {
      clearFilter()
      close()
    })
  }
  return (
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

      {queued && (
        <button
          disabled={!writable || !detail.project_writable || busy}
          onClick={() => send('runs/' + detail.id + '/cancel', close)}
        >
          Cancel queued run
        </button>
      )}
      {repeatable && (
        <button disabled={!writable || busy} onClick={repeatRun}>
          <RefreshCw />
          Run again
        </button>
      )}
    </>
  )
}
