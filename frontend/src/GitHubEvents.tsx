import { useEffect, useState } from 'react'
import { apiFetch } from './access'
import { GitPullRequest, GitCommitHorizontal } from 'lucide-react'

interface Delivery {
  id: number
  received_at: string
  branch: string
  revision: string
  pr_number: number | null
  state: string
  run_id: number | null
  reported: string | null
  report_attempts: number
}
const state: Record<string, string> = {
  RECEIVED: 'Awaiting checkout',
  STALE: 'Branch moved · Skipped',
  DISABLED: 'Rule disabled',
  FETCH_FAILED: 'Checkout failed',
  SUBMITTED: 'Build submitted',
  QUEUED: 'Sending status',
  REPORTED: 'Status sent',
  REPORT_FAILED: 'Status failed',
  SUPERSEDED: 'Superseded',
}

export function GitHubEvents({
  source,
  runs,
  select,
}: {
  source: string
  runs: number[]
  select: (id: number) => void
}) {
  const [items, setItems] = useState<Delivery[]>([])
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let closed = false,
      timer: number
    async function load() {
      try {
        const res = await apiFetch('/api/builds/github/events?source=' + encodeURIComponent(source))
        if (!res.ok) throw Error()
        const data = await res.json()
        if (!closed) {
          setItems(data)
          setFailed(false)
        }
      } catch {
        if (!closed) setFailed(true)
      } finally {
        if (!closed) timer = window.setTimeout(load, 10000)
      }
    }
    load()
    return () => {
      closed = true
      clearTimeout(timer)
    }
  }, [source])
  if (failed) return <p role="alert">Could not load GitHub events.</p>
  if (!items.length) return null
  return (
    <details className="githubEvents">
      <summary>GitHub events · {items.length}</summary>
      {items.map((item) => (
        <div className="line" key={item.id}>
          {item.pr_number ? <GitPullRequest size={15} /> : <GitCommitHorizontal size={15} />}
          <strong>
            {item.pr_number ? 'PR #' + item.pr_number : 'Push'} · {item.branch}
          </strong>
          <code title={item.revision}>{item.revision.slice(0, 10)}</code>
          <small>
            {new Date(item.received_at).toLocaleString('en-GB', {
              timeZone: 'Asia/Seoul',
              timeZoneName: 'short',
            })}
          </small>
          <span>
            {state[item.state]}
            {item.reported && ' · ' + item.reported}
          </span>
          {item.run_id !== null &&
            (runs.includes(item.run_id) ? (
              <button onClick={() => select(item.run_id!)}>Build #{item.run_id}</button>
            ) : (
              <small>Build #{item.run_id}</small>
            ))}
        </div>
      ))}
    </details>
  )
}
