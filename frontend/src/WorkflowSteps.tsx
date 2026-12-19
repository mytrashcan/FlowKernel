import { useState, useEffect } from 'react'
import { GitBranch } from 'lucide-react'
import { getBuildData } from './buildApi'
import { StepGraph, type Step } from './StepGraph'
export function WorkflowSteps({
  run,
  labels,
}: {
  run: { run_id: number; status: string }
  labels: Record<string, string>
}) {
  const [graph, setGraph] = useState(true)
  const [steps, setSteps] = useState<Step[]>([])
  const [failed, setFailed] = useState(false)
  const { run_id: id, status } = run
  useEffect(() => {
    let closed = false,
      timer: number
    async function poll() {
      try {
        const next = await getBuildData<Step[]>('/' + id + '/steps')
        if (!closed) {
          setSteps(next)
          setFailed(false)
        }
      } catch {
        if (!closed) setFailed(true)
      } finally {
        if (!closed && (status === 'QUEUED' || status === 'RUNNING'))
          timer = window.setTimeout(poll, 850)
      }
    }
    poll()
    return () => {
      closed = true
      clearTimeout(timer)
    }
  }, [id, status])
  if (failed) return <p role="alert">Could not load step status.</p>
  if (!steps.length) return null
  return (
    <section className="workflowSteps" aria-label="Workflow steps">
      <div className="stepSummary">
        <strong>
          <GitBranch size={16} />
          Workflow steps
        </strong>
        <span>
          {steps.filter((s) => s.status === 'SUCCEEDED').length} / {steps.length} succeeded
        </span>
        <div role="group" aria-label="Step view" className="stepViews">
          <button aria-pressed={graph} onClick={() => setGraph(true)}>
            Graph
          </button>
          <button aria-pressed={!graph} onClick={() => setGraph(false)}>
            List
          </button>
        </div>
      </div>
      {graph ? (
        <StepGraph steps={steps} labels={labels} />
      ) : (
        <ol>
          {steps.map((s) => (
            <li key={s.id} id={'step-' + id + '-' + s.id}>
              <span className={'badge ' + s.status}>{labels[s.status] ?? s.status}</span>
              <div>
                <b>{s.name}</b> {s.id !== s.name && <code>{s.id}</code>}
                {!!s.needs.length && (
                  <div className="stepNeeds">
                    Needs{' '}
                    {s.needs.map((dep) => (
                      <a key={dep} href={'#step-' + id + '-' + dep}>
                        {dep}
                      </a>
                    ))}
                  </div>
                )}
              </div>
              <small>{s.elapsedMs > 0 ? s.elapsedMs.toLocaleString() + ' ms' : '—'}</small>
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}
