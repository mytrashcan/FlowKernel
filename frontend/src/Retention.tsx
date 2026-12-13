import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from './api'
import { Archive, Search, Trash2 } from 'lucide-react'

interface Policy {
  logDays: number
  artifactDays: number
  keepLast: number
  enabled: boolean
  generation: number
}
interface Item {
  id: number
  log: boolean
  artifact: boolean
  bytes: number
  blocked: boolean
}
interface Plan {
  policy: Policy
  items: Item[]
  bytes: number
  more: boolean
  token: string
}
interface Result {
  runs: number
  pending: number
  deletedBytes: number
}

const size = (n: number) =>
  n >= 1048576 ? (n / 1048576).toFixed(2) + ' MiB' : n.toLocaleString() + ' B'

export function Retention({ source }: { source: string }) {
  const [saved, setSaved] = useState<Policy>()
  const [draft, setDraft] = useState<Policy>()
  const [plan, setPlan] = useState<Plan>()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const base = '/api/admin/retention/' + source
  const request = useCallback(
    async <T,>(route: string, body?: unknown): Promise<T> => {
      const res = await apiFetch(
        base + route,
        body
          ? {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(body),
            }
          : { cache: 'no-store' },
      )
      if (!res.ok)
        throw Error(
          res.status === 409
            ? 'Policy or selection changed. Reload and review.'
            : 'Could not process the retention policy.',
        )
      return res.json()
    },
    [base],
  )
  const work = useCallback(async (action: () => Promise<void>) => {
    setBusy(true)
    setError('')
    setMessage('')
    try {
      await action()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Operation failed.')
      setPlan(undefined)
    } finally {
      setBusy(false)
    }
  }, [])
  const load = useCallback(() => {
    work(async () => {
      const current = await request<Policy>('')
      setSaved(current)
      setDraft(current)
      setPlan(undefined)
    })
  }, [request, work])
  useEffect(load, [load])
  function edit(change: Partial<Policy>) {
    if (!draft) return
    setDraft({ ...draft, ...change })
    setPlan(undefined)
    setMessage('')
    setError('')
  }
  const dirty =
    draft &&
    saved &&
    (draft.logDays !== saved.logDays ||
      draft.artifactDays !== saved.artifactDays ||
      draft.keepLast !== saved.keepLast ||
      draft.enabled !== saved.enabled)
  function save() {
    if (
      !plan ||
      !confirm(
        source +
          ' · Save retention policy? ' +
          (plan.policy.enabled
            ? 'Expired files will be removed hourly.'
            : 'Automatic cleanup will be off.'),
      )
    )
      return
    work(async () => {
      const current = await request<Policy>('/save', { policy: plan.policy, token: plan.token })
      setDraft(current)
      setSaved(current)
      setPlan(undefined)
      setMessage('Retention policy saved.')
    })
  }
  function run() {
    if (
      !plan ||
      dirty ||
      !confirm(
        source +
          ' · ' +
          plan.items.length +
          ' runs selected. Permanently delete their eligible files?',
      )
    )
      return
    work(async () => {
      const result = await request<Result>('/run', { token: plan.token })
      setPlan(undefined)
      setMessage(
        result.runs +
          ' processed · ' +
          size(result.deletedBytes) +
          ' removed · Pending retries ' +
          result.pending,
      )
    })
  }
  return (
    <section className="retention">
      <div className="line">
        <h2>File retention · {source}</h2>
        {saved && (
          <span className={'badge ' + (saved.enabled ? 'SUCCEEDED' : 'WAITING')}>
            Automatic cleanup {saved.enabled ? 'On' : 'Off'}
          </span>
        )}
      </div>
      <small>
        Use 0 to keep files indefinitely. Recent logs and successful artifacts are protected
        separately. History and step details are preserved.
      </small>
      {draft && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            work(async () => setPlan(await request<Plan>('/preview', draft)))
          }}
        >
          <label>
            Log lifetime (days)
            <input
              type="number"
              min={0}
              max={3650}
              required
              disabled={busy}
              value={Number.isNaN(draft.logDays) ? '' : draft.logDays}
              onChange={(e) => edit({ logDays: e.target.valueAsNumber })}
            />
          </label>
          <label>
            Artifact lifetime (days)
            <input
              type="number"
              min={0}
              max={3650}
              required
              disabled={busy}
              value={Number.isNaN(draft.artifactDays) ? '' : draft.artifactDays}
              onChange={(e) => edit({ artifactDays: e.target.valueAsNumber })}
            />
          </label>
          <label>
            Keep most recent
            <input
              type="number"
              min={1}
              max={1000}
              required
              disabled={busy}
              value={Number.isNaN(draft.keepLast) ? '' : draft.keepLast}
              onChange={(e) => edit({ keepLast: e.target.valueAsNumber })}
            />
          </label>
          <label>
            Automatic cleanup
            <select
              disabled={busy}
              value={draft.enabled ? 'on' : 'off'}
              onChange={(e) => edit({ enabled: e.target.value === 'on' })}
            >
              <option value="off">Off</option>
              <option value="on">Hourly</option>
            </select>
          </label>
          <button disabled={busy || (draft.enabled && draft.logDays + draft.artifactDays === 0)}>
            <Search />
            Preview cleanup
          </button>
        </form>
      )}
      {plan && (
        <div className="retentionPlan">
          <div className="line">
            <strong>
              Selected runs · {plan.items.length} · Estimated {size(plan.bytes)}
            </strong>
            {dirty ? (
              <button className="primary" disabled={busy} onClick={save}>
                <Archive />
                Save policy
              </button>
            ) : (
              <button disabled={busy || !plan.items.length} onClick={run}>
                <Trash2 />
                Clean up now
              </button>
            )}
          </div>
          {plan.more && (
            <small>
              Each pass processes up to 100 runs, oldest first. Preview again for remaining runs.
            </small>
          )}
          {plan.items.length > 0 && (
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th>Run</th>
                    <th>Files</th>
                    <th>Estimated size</th>
                  </tr>
                </thead>
                <tbody>
                  {plan.items.map((i) => (
                    <tr key={i.id}>
                      <td>#{i.id}</td>
                      <td>
                        {[i.log && 'Log', i.artifact && 'Artifact'].filter(Boolean).join(' · ')}
                      </td>
                      <td>{i.blocked ? 'Check path' : size(i.bytes)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
      {message && <p role="status">{message}</p>}
      {error && (
        <p role="alert">
          {error}{' '}
          <button disabled={busy} onClick={load}>
            Reload
          </button>
        </p>
      )}
    </section>
  )
}
