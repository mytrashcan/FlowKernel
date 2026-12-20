import { useState } from 'react'
import { apiFetch } from './api'
import type { Worker } from './useDashboard'

interface Props {
  workers: Worker[]
  refresh: () => Promise<void>
}

export function WorkerMaintenance({ workers, refresh }: Props) {
  const [pending, setPending] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  async function change(worker: Worker) {
    const action = worker.draining ? 'resume' : 'drain'
    setPending(worker.name)
    setMessage('')
    setError('')
    try {
      const response = await apiFetch(
        '/api/admin/workers/' + encodeURIComponent(worker.name) + '/' + action,
        { method: 'POST' },
      )
      if (!response.ok) throw Error()
      await refresh()
      setMessage(
        worker.name +
          (worker.draining
            ? ' can accept jobs again.'
            : ' will finish active work and accept no new jobs.'),
      )
    } catch {
      setError('Could not confirm worker state. Check the latest status before retrying.')
    } finally {
      setPending('')
    }
  }
  return (
    <section className="maintenance" aria-label="Worker maintenance">
      <h3>Worker maintenance</h3>
      <p>
        Drain a worker before maintenance. Active runs continue. Jobs pinned to it wait until you
        resume it.
      </p>
      {workers.length === 0 && <p>No workers have checked in.</p>}
      {workers.length > 0 && !workers.some((w) => w.online && !w.draining) && (
        <p role="alert">No online worker is accepting new jobs.</p>
      )}
      {workers.map((w) => (
        <div key={w.name} className="workerRow">
          <div>
            <strong>{w.name}</strong>
            <small>{w.platform}</small>
          </div>
          <div>
            <strong>{!w.online ? 'Offline' : w.active_id ? 'Run #' + w.active_id : 'Idle'}</strong>
            <small>{w.draining ? 'Draining' : w.online ? 'Accepting jobs' : 'Disconnected'}</small>
          </div>
          <div>
            {w.online && w.go_max_procs != null && w.heap_bytes != null && w.goroutines != null ? (
              <>
                <strong>{(w.heap_bytes / 1048576).toFixed(1)} MiB heap</strong>
                <small>
                  GOMAXPROCS {w.go_max_procs} · {w.goroutines} goroutines
                </small>
              </>
            ) : (
              <small>No live sample</small>
            )}
          </div>
          <button
            type="button"
            disabled={!!pending}
            aria-label={(w.draining ? 'Resume ' : 'Drain ') + w.name}
            onClick={() => change(w)}
          >
            {pending === w.name ? 'Saving…' : w.draining ? 'Resume' : 'Drain'}
          </button>
        </div>
      ))}
      <small>
        Samples cover the Go worker process. Build containers and child processes have separate
        resource usage.
      </small>
      {message && <p role="status">{message}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
