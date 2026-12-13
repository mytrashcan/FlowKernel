import { useEffect, useState } from 'react'
import { apiFetch } from './access'
import { RefreshCw } from 'lucide-react'

interface Release {
  id: number
  run_id: number
  environment: string
  status: string
  requested_by: string
  decided_by: string | null
  requested_at: string
  revision: string
  sha256: string
  detail: string | null
  previous_id: number | null
}
interface History {
  items: Release[]
  environments: string[]
  admin: boolean
  username: string
}
const names: Record<string, string> = {
  development: 'Development',
  staging: 'Staging',
  production: 'Production',
  PENDING: 'Awaiting approval',
  REJECTED: 'Rejected',
  DEPLOYING: 'Deploying',
  SUCCEEDED: 'Deployed',
  FAILED: 'Deployment failed',
  ROLLED_BACK: 'Rolled back',
  ROLLBACK_FAILED: 'Recovery needed',
  PRECHECK_FAILED: 'Preflight check failed',
  FIRST_RELEASE_REMOVED: 'First deployment failed. File removed.',
  PREVIOUS_HEALTHY: 'Previous release healthy',
  HEALTHY: 'Health check passed',
  RECOVERY_REQUIRED: 'Check the previous release and health endpoint.',
}

export function Deployments({
  source,
  run,
  writable,
}: {
  source: string
  run?: { run_id: number; sha256: string | null; artifact_expired_at: string | null }
  writable: boolean
}) {
  const [history, setHistory] = useState<History>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [refresh, reload] = useState(0)
  useEffect(() => {
    let closed = false
    async function read() {
      try {
        const response = await apiFetch('/api/deployments?source=' + encodeURIComponent(source))
        if (!response.ok) throw Error()
        const result = await response.json()
        if (!closed) setHistory(result)
      } catch {
        if (!closed) setError('Could not load deployment history.')
      }
    }
    read()
    const timer = setInterval(read, 15000)
    return () => {
      closed = true
      clearInterval(timer)
    }
  }, [source, refresh])
  async function submit(path: string, body: object, message: string) {
    if (!confirm(message)) return
    setBusy(true)
    setError('')
    try {
      const r = await apiFetch('/api/' + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!r.ok)
        throw Error(
          r.status === 409
            ? 'Target or approval status changed.'
            : 'Deployment request failed (' + r.status + ')',
        )
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed')
    } finally {
      setBusy(false)
      reload((n) => n + 1)
    }
  }
  if (!history?.environments.length && !history?.items.length && !error) return null
  return (
    <section className="deployments">
      <div className="line">
        <h2>Deployment history</h2>
        <button
          disabled={busy}
          aria-label="Refresh deployments"
          onClick={() => {
            setError('')
            reload((n) => n + 1)
          }}
        >
          <RefreshCw size={16} />
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {writable && run?.sha256 && !run.artifact_expired_at && (
        <div className="line">
          <strong>Deploy build #{run.run_id} to</strong>
          {history?.environments.map((environment) => (
            <button
              key={environment}
              disabled={
                busy ||
                history.items.some(
                  (r) =>
                    r.environment === environment &&
                    ['PENDING', 'DEPLOYING', 'ROLLBACK_FAILED'].includes(r.status),
                )
              }
              onClick={() =>
                submit(
                  'deployments',
                  { run: run.run_id, sha256: run.sha256, environment },
                  source +
                    ' #' +
                    run.run_id +
                    ' · ' +
                    names[environment] +
                    ' · Request deployment?',
                )
              }
            >
              {names[environment]}
            </button>
          ))}
        </div>
      )}
      {history?.items.map((row) => {
        const action = (action: string, label: string, disabled = false) => (
          <button
            disabled={busy || disabled}
            onClick={() =>
              submit(
                'admin/deployments/' + row.id,
                { action, sha256: row.sha256 },
                source +
                  ' · ' +
                  names[row.environment] +
                  ' · Build #' +
                  row.run_id +
                  '\nSHA-256 ' +
                  row.sha256 +
                  '\n' +
                  label +
                  '?',
              )
            }
          >
            {label}
          </button>
        )
        const self = row.environment === 'production' && history.username === row.requested_by
        return (
          <article key={row.id}>
            <div className="line">
              <strong>
                Deployment {row.id} · {names[row.environment]} · Build #{row.run_id}
              </strong>
              <span className={'badge ' + row.status}>{names[row.status]}</span>
            </div>
            <small>
              {new Date(row.requested_at).toLocaleString('en-GB', {
                timeZone: 'Asia/Seoul',
                timeZoneName: 'short',
              })}{' '}
              · Requested by {row.requested_by}{' '}
              {row.decided_by && ' · Reviewed by ' + row.decided_by}
            </small>
            {row.detail && (
              <p>
                {names[row.detail]} {row.previous_id && ' · Previous deployment ' + row.previous_id}
              </p>
            )}
            <details open={row.status === 'PENDING'}>
              <summary>Review commit and artifact</summary>
              <code>Git {row.revision}</code>
              <code>SHA-256 {row.sha256}</code>
            </details>
            {history.admin && row.status === 'PENDING' && (
              <div className="line">
                {self && <small>A different administrator must approve this release.</small>}
                {action('reject', 'Reject')}
                {action('approve', 'Approve and deploy', self)}
              </div>
            )}
            {history.admin && row.status === 'ROLLBACK_FAILED' && action('retry', 'Retry rollback')}
          </article>
        )
      })}
    </section>
  )
}
