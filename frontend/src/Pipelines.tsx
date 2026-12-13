import { apiFetch } from './access'
import { useEffect, useState } from 'react'
import { CheckCheck, FileCode2, Play, Split, RotateCcw } from 'lucide-react'
import './pipelines.css'

const sample = `name: System check
steps:
  prepare:
    job: success
  inspect:
    job: inventory
    needs: [prepare]
  verify:
    job: success
    needs: [prepare]
  finish:
    job: success
    needs: [inspect, verify]`

interface Step {
  id: string
  job: string
  needs: string[]
  status?: string
}
type Summary = { id: number; name: string; status: string }
type Attempt = {
  id: number
  step_name: string
  job: string
  dependencies: string
  attempt: number
  worker_name: string | null
  status: string
  output: string
  elapsed_ms: number | null
}
type Result = Summary & { definition: string; steps: Attempt[] }
type Props = { labels: Record<string, string> }

async function api<T>(path: string, body?: string): Promise<T> {
  const res = await apiFetch(
    '/api/pipelines' + path,
    body === undefined
      ? {}
      : {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
          body,
        },
  )
  if (!res.ok) {
    const error = await res.json().catch(() => ({}))
    throw Error(error.message || 'Pipeline request failed · ' + res.status)
  }
  return res.json()
}

function Graph({ steps, labels }: Props & { steps: Step[] }) {
  const depth = new Map<string, number>()
  const levels: Step[][] = []
  for (const step of steps) {
    const level = Math.max(0, ...step.needs.map((parent) => (depth.get(parent) ?? 0) + 1))
    depth.set(step.id, level)
    ;(levels[level] ??= []).push(step)
  }
  const height = Math.max(1, ...levels.map((l) => l.length)) * 88 + 24
  const width = levels.length * 196
  const positions = new Map<string, { x: number; y: number }>()
  levels.forEach((level, i) =>
    level.forEach((s, j) =>
      positions.set(s.id, {
        x: i * 196 + 20,
        y: height / 2 + (j - (level.length - 1) / 2) * 88 - 30,
      }),
    ),
  )
  return (
    <div className="graph">
      <div style={{ width, height, position: 'relative', margin: 'auto' }}>
        <svg width={width} height={height} aria-hidden="true">
          <defs>
            <marker
              id="arrow"
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="5"
              markerHeight="5"
              orient="auto"
            >
              <path d="M0 0L10 5L0 10Z" fill="#7694ba" />
            </marker>
          </defs>
          {steps.flatMap((s) =>
            s.needs.map((parent) => {
              const from = positions.get(parent)!,
                to = positions.get(s.id)!
              const x = from.x + 156,
                y = from.y + 30,
                end = to.y + 30
              return (
                <path
                  key={s.id + ':' + parent}
                  d={`M${x} ${y} C${x + 20} ${y},${to.x - 20} ${end},${to.x - 1} ${end}`}
                  fill="none"
                  stroke="#7694ba"
                  strokeWidth="1.8"
                  markerEnd="url(#arrow)"
                />
              )
            }),
          )}
        </svg>
        {steps.map((s) => {
          const p = positions.get(s.id)!
          return (
            <div
              key={s.id}
              className={'step ' + (s.status || '')}
              style={{ top: p.y, left: p.x }}
              title={s.id + ' ← ' + (s.needs.join(', ') || 'Start')}
            >
              <strong>{s.id}</strong>
              <small>
                {s.job}
                {s.status ? ' · ' + labels[s.status] : ''}
              </small>
            </div>
          )
        })}
      </div>
    </div>
  )
}

export function Pipelines({ labels, writable }: Props & { writable: boolean }) {
  const [source, setSource] = useState(sample)
  const [history, setHistory] = useState<Summary[]>([])
  const [selected, select] = useState<number | null>(null)
  const [preview, setPreview] = useState<Step[]>([])
  const [result, setResult] = useState<Result | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [offline, setOffline] = useState(false)

  useEffect(() => {
    let closed = false,
      timer: number
    async function refresh() {
      try {
        const [list, item] = await Promise.all([
          api<Summary[]>(''),
          selected ? api<Result>('/' + selected) : null,
        ])
        if (!closed) {
          setHistory(list)
          setResult(item)
          setOffline(false)
        }
      } catch {
        if (!closed) setOffline(true)
      } finally {
        if (!closed) timer = window.setTimeout(refresh, 1500)
      }
    }
    refresh()
    return () => {
      closed = true
      clearTimeout(timer)
    }
  }, [selected])

  function edit(text: string) {
    setSource(text)
    setPreview([])
    setError('')
    setResult(null)
    select(null)
  }
  async function submit(validate: boolean) {
    setBusy(true)
    setError('')
    try {
      if (validate) setPreview((await api<{ steps: Step[] }>('/validate', source)).steps)
      else select((await api<{ id: number }>('', source)).id)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not submit')
    } finally {
      setBusy(false)
    }
  }
  const attempts = result?.steps ?? []
  const latest = new Map(attempts.map((a) => [a.step_name, a]))
  const steps = selected
    ? [...latest.values()].map((a) => ({
        id: a.step_name,
        job: a.job,
        status: a.status,
        needs: a.dependencies ? a.dependencies.split(',') : [],
      }))
    : preview
  return (
    <div className="pipeline">
      <div className="line pipelineNav">
        <h2>
          <Split size={18} /> Pipelines
        </h2>
        <select
          aria-label="Select pipeline run"
          value={selected ?? ''}
          disabled={busy}
          onChange={(e) => {
            select(Number(e.target.value) || null)
            setResult(null)
            setError('')
          }}
        >
          <option value="">New YAML</option>
          {selected && !history.some((r) => r.id === selected) && (
            <option value={selected}>#{selected}</option>
          )}
          {history.map((r) => (
            <option value={r.id} key={r.id}>
              #{r.id} · {r.name} · {labels[r.status]}
            </option>
          ))}
        </select>
      </div>
      {offline && <p role="alert">Could not refresh runs.</p>}
      {!selected ? (
        <div className="editor">
          <div>
            <textarea
              aria-label="Pipeline YAML"
              spellCheck={false}
              disabled={busy}
              maxLength={16384}
              value={source}
              onChange={(e) => edit(e.target.value)}
            />
            <div className="line">
              <button disabled={busy} onClick={() => edit(sample)}>
                <RotateCcw />
                Example
              </button>
              <button disabled={busy || !source.trim()} onClick={() => submit(true)}>
                <CheckCheck />
                Validate
              </button>
              <button
                className="primary"
                disabled={!writable || busy || !source.trim()}
                onClick={() => submit(false)}
              >
                <Play />
                Run
              </button>
            </div>
          </div>
          <div className="guide">
            <h3>Execution preview</h3>
            {error ? (
              <p role="alert">{error}</p>
            ) : steps.length ? (
              <Graph steps={steps} labels={labels} />
            ) : (
              <>
                <p>Validate the YAML to see step dependencies.</p>
                <p>
                  <code>job</code> inventory · success · failure · slow
                </p>
                <p>
                  <code>needs</code> IDs of steps that must succeed first
                </p>
                <p>
                  <code>priority</code> 0–2 · Default 1
                </p>
                <p>
                  <code>retries</code> 0–3 · Default 0
                </p>
              </>
            )}
          </div>
        </div>
      ) : result ? (
        <>
          <div className="line pipelineNav">
            <strong>
              #{result.id} · {result.name}{' '}
              <span className={'badge ' + result.status}>{labels[result.status]}</span>
            </strong>
            <button onClick={() => edit(result.definition)}>
              <FileCode2 />
              Copy and edit
            </button>
          </div>
          <Graph steps={steps} labels={labels} />
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  {[
                    'Step',
                    'Dependencies',
                    'Run',
                    'Attempt',
                    'Worker',
                    'Status',
                    'Duration',
                    'Output',
                  ].map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {attempts.map((a) => (
                  <tr key={a.id}>
                    <td>{a.step_name}</td>
                    <td>{a.dependencies || '—'}</td>
                    <td>#{a.id}</td>
                    <td>{a.attempt}</td>
                    <td>{a.worker_name || '—'}</td>
                    <td>
                      <span className={'badge ' + a.status}>{labels[a.status]}</span>
                    </td>
                    <td>{a.elapsed_ms == null ? '—' : a.elapsed_ms + ' ms'}</td>
                    <td className="output">{a.output || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <p>Loading run details…</p>
      )}
    </div>
  )
}
