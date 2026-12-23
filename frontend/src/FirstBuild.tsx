import { useEffect, useState } from 'react'
import {
  ArrowRight,
  Check,
  ChevronLeft,
  Download,
  GitBranch,
  Layers,
  Play,
  RefreshCw,
  Server,
} from 'lucide-react'
import { apiFetch } from './api'
import './first-build.css'
import { checkManifest } from './buildApi'
import { Repositories } from './Repositories'
import { localReadiness, buildAdvice } from './readiness'
import type { Worker } from './useDashboard'
import { Starters } from './Starters'

type Result = {
  output: string
  run_id: number
  status: string
  revision: string
  sha256: string | null
  artifact_size: number | null
  worker_name: string | null
}
type Props = {
  workers: Worker[]
  connected: boolean
  close: (builds: boolean, source?: string) => void
  labels: Record<string, string>
}

export function FirstBuild({ workers, connected, close, labels }: Props) {
  const [connect, setConnect] = useState(false)
  const [examples, setExamples] = useState(false)
  const [step, setStep] = useState(0)
  const [revision, setRevision] = useState('')
  const [run, setRun] = useState<number>()
  const [result, setResult] = useState<Result>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [offline, setOffline] = useState(false)
  const [verified, setVerified] = useState(false)
  const { online, accepting } = localReadiness(workers)
  const ready = connected && accepting.length > 0
  const wait = !connected
    ? 'Waiting for the controller. Check the connection before starting.'
    : online.length
      ? 'All local workers are draining. Resume one in Operations.'
      : 'Waiting for a local worker. Check the app logs if this persists.'
  const finished = !!result && !['RUNNING', 'QUEUED'].includes(result.status)
  const success = result?.status === 'SUCCEEDED'
  const path = '/api/builds/' + run + '/artifact'
  useEffect(() => {
    if (!run || finished) return
    let closed = false,
      timer: number
    async function poll() {
      try {
        const res = await apiFetch('/api/builds?source=flowkernel', { cache: 'no-store' })
        if (!res.ok) throw Error()
        const list: Result[] = await res.json()
        const item = list.find((b) => b.run_id === run)
        if (!item) throw Error()
        if (!closed) {
          setOffline(false)
          setResult(item)
        }
      } catch {
        if (!closed) setOffline(true)
      } finally {
        if (!closed) timer = window.setTimeout(poll, 1200)
      }
    }
    poll()
    return () => {
      closed = true
      clearTimeout(timer)
    }
  }, [run, finished])

  async function review() {
    setBusy(true)
    setError('')
    try {
      const res = await apiFetch('/api/builds/source?source=flowkernel', { cache: 'no-store' })
      if (!res.ok) throw Error()
      const source = await res.json()
      if (!/^[a-f0-9]{40}$/.test(source.revision)) throw Error()
      try {
        await checkManifest('flowkernel', source.revision)
      } catch (error) {
        setError(error instanceof Error ? error.message : 'Could not check this commit.')
        return
      }
      setRevision(source.revision)
      setStep(1)
    } catch {
      setError(
        'Cannot read the bundled main branch. Check the controller repository and try again.',
      )
    } finally {
      setBusy(false)
    }
  }
  async function start() {
    setBusy(true)
    setError('')
    try {
      const res = await apiFetch('/api/builds', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: 'flowkernel', revision }),
      })
      if (res.status === 409) {
        setStep(0)
        setError('The branch changed. Review the latest commit.')
        return
      }
      if (!res.ok) throw Error()
      setRun((await res.json()).id)
      setStep(2)
    } catch {
      setError('Could not confirm submission. Check Builds before trying again.')
    } finally {
      setBusy(false)
    }
  }
  async function verify() {
    setBusy(true)
    setError('')
    try {
      const res = await apiFetch(path, { cache: 'no-store' })
      if (!res.ok) throw Error()
      const bytes = await res.arrayBuffer()
      const hash = await crypto.subtle.digest('SHA-256', bytes)
      const hex = Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, '0')).join('')
      if (
        result?.artifact_size !== bytes.byteLength ||
        result.sha256 !== hex ||
        result.revision !== revision
      )
        throw Error()
      setVerified(true)
    } catch {
      setError(
        'Verification failed. Check the artifact in Builds and use HTTPS or localhost for browser verification.',
      )
    } finally {
      setBusy(false)
    }
  }
  if (connect)
    return (
      <div className="admin">
        <Repositories back={() => setConnect(false)} changed={async (id) => close(true, id)} />
      </div>
    )
  if (examples) return <Starters back={() => setExamples(false)} />
  const own = (
    <button disabled={busy} onClick={() => setConnect(true)}>
      <GitBranch size={16} />
      Connect repository
    </button>
  )
  const browse = (
    <button disabled={busy} onClick={() => setExamples(true)}>
      Browse examples
    </button>
  )
  return (
    <section className="firstBuild" aria-label="First build">
      <div className="firstSteps">
        <div>
          <Layers size={20} /> Quick start
        </div>
        <ol>
          {['Check workers', 'Review source', 'Verify build'].map((label, i) => (
            <li
              key={label}
              aria-current={i === step ? 'step' : undefined}
              className={i < step || verified ? 'complete' : ''}
            >
              <b>{i < step || verified ? <Check size={16} /> : i + 1}</b>
              {label}
            </li>
          ))}
        </ol>
      </div>
      <div className="firstBody">
        <div className="firstTop">
          <small>STEP {step + 1} OF 3</small>
          <button disabled={busy} onClick={() => close(false)}>
            {run ? 'Dashboard' : 'Skip setup'}
          </button>
        </div>
        {step === 0 && (
          <>
            <h1>Run your first build</h1>
            <p>
              Test FlowKernel’s own Go worker and build a Linux ARM64 executable. The source is
              already here. No Git credentials or Docker worker needed for this demo.
            </p>
            <div className="firstInfo" role="status">
              <Server />
              {ready ? (
                <div>
                  <strong>
                    {online.length} local worker{online.length === 1 ? '' : 's'} online
                  </strong>
                  <small>
                    Accepting builds ·{' '}
                    {accepting.map((w) => w.name + ' · ' + w.platform).join('  /  ')}
                  </small>
                </div>
              ) : (
                wait
              )}
            </div>
            <div className="firstButtons">
              <button className="primary" onClick={review} disabled={busy || !ready}>
                Review source <ArrowRight />
              </button>
              {own}
              {browse}
            </div>
          </>
        )}
        {step === 1 && (
          <>
            <h1>Review the commit</h1>
            <p>
              A local worker will run Go tests and compile the worker directory at this revision. No
              deployment will run.
            </p>
            <div className="firstInfo">
              <GitBranch />
              <div>
                <strong>flowkernel / worker · main</strong>
                <small>
                  <code>{revision}</code>
                </small>
              </div>
            </div>
            <p role="status">
              {ready
                ? 'Found worker/go.mod at this commit. A local worker is accepting builds.'
                : wait}
            </p>
            <div className="firstButtons">
              <button disabled={busy} onClick={() => setStep(0)}>
                <ChevronLeft /> Back
              </button>
              <button className="primary" onClick={start} disabled={busy || !ready}>
                <Play /> {ready ? 'Run demo build' : 'Waiting for a worker'}
              </button>
            </div>
          </>
        )}
        {step === 2 && (
          <>
            <h1>
              {verified
                ? 'Artifact verified'
                : success
                  ? 'Build succeeded'
                  : finished
                    ? 'Build stopped'
                    : 'Building the worker'}
            </h1>
            <p role="status">
              {offline
                ? 'Reconnecting to the controller…'
                : 'Run #' +
                  run +
                  ' · ' +
                  (result ? labels[result.status] : 'Submitted') +
                  (result?.worker_name ? ' · ' + result.worker_name : '')}
            </p>
            {finished && !success && result && (
              <p role="alert">
                {buildAdvice(result.status, result.output ?? '') ||
                  'Review the run in Builds before retrying.'}
              </p>
            )}
            {result?.status === 'QUEUED' && !ready && (
              <p role="status">{wait} This run is already queued.</p>
            )}
            {success && (
              <div className="firstInfo">
                <Check />
                <div>
                  <strong>
                    Linux ARM64 · {((result?.artifact_size ?? 0) / 1048576).toFixed(1)} MiB
                  </strong>
                  <small>
                    SHA-256 · <code>{result?.sha256}</code>
                  </small>
                </div>
              </div>
            )}
            {success && !verified && (
              <p>Fetch the file and compare its size and SHA-256 in this browser.</p>
            )}
            <div className="firstButtons">
              {success && !verified && (
                <button className="primary" disabled={busy} onClick={verify}>
                  <RefreshCw />
                  {busy ? 'Checking…' : 'Verify artifact'}
                </button>
              )}
              {verified && (
                <a href={path} download>
                  <Download size={16} /> Download worker
                </a>
              )}
              {verified && own}
              {verified && browse}
              <button disabled={busy} onClick={() => close(true)}>
                Open Builds <ArrowRight />
              </button>
            </div>
          </>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </section>
  )
}
