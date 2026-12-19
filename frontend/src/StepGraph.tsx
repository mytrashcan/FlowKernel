import { useState } from 'react'
import { CheckCircle2, Circle, CircleDashed, CircleX, SkipForward } from 'lucide-react'
import './stepGraph.css'

export interface Step {
  id: string
  name: string
  needs: string[]
  status: string
  elapsedMs: number
}

const width = 164,
  height = 68,
  column = 208,
  row = 90
type Node = Step & { x: number; y: number }

// Resolve forward references without assuming declaration order.
function layout(steps: Step[]) {
  const pending = new Set(steps)
  const depth = new Map<string, number>()
  while (pending.size) {
    const before = pending.size
    for (const step of pending) {
      if (step.needs.some((id) => !depth.has(id))) continue
      depth.set(step.id, Math.max(0, ...step.needs.map((id) => depth.get(id)! + 1)))
      pending.delete(step)
    }
    if (pending.size === before) return null
  }
  const levels = Array.from({ length: 1 + Math.max(...depth.values()) }, (_, i) =>
    steps.filter((s) => depth.get(s.id) === i),
  )
  const rows = Math.max(...levels.map((level) => level.length))
  const nodes = levels.flatMap((level, i) =>
    level.map((step, j) => ({
      ...step,
      x: i * column + 20,
      y: 32 + row * (j + (rows - level.length) / 2),
    })),
  )
  return { nodes, w: levels.length * column - 4, h: rows * row + 28 }
}

function path(from: Node, to: Node) {
  const x = from.x + width,
    y = from.y + height / 2,
    end = to.y + height / 2
  // Long edges bypass intermediate cards in a dedicated top gutter.
  if (to.x - from.x > column) return `M${x} ${y} h14 V14 H${to.x - 14} V${end} h14`
  return `M${x} ${y} C${x + 24} ${y} ${to.x - 24} ${end} ${to.x} ${end}`
}

const icon = (state: string) => {
  switch (state) {
    case 'SUCCEEDED':
      return CheckCircle2
    case 'FAILED':
    case 'CANCELLED':
      return CircleX
    case 'RUNNING':
      return CircleDashed
    case 'SKIPPED':
      return SkipForward
    default:
      return Circle
  }
}
export function StepGraph({ steps, labels }: { steps: Step[]; labels: Record<string, string> }) {
  const [focus, select] = useState('')
  const chart = layout(steps)
  if (!chart) return <p role="status">Incomplete dependencies. Open List to inspect each step.</p>
  const { nodes, w, h } = chart
  const selected = nodes.find((s) => s.id === focus)
  const edges = nodes.flatMap((to) =>
    to.needs.map((id) => ({ from: nodes.find((s) => s.id === id)!, to })),
  )
  const related = (s: Step) =>
    s.id === focus || s.needs.includes(focus) || selected?.needs.includes(s.id)
  return (
    <>
      <div className="stepScroll" role="region" aria-label="Workflow dependencies" tabIndex={0}>
        <div className="stepCanvas" style={{ width: w, height: h }}>
          <svg width={w} height={h} aria-hidden="true">
            {edges.map(({ from, to }) => (
              <path
                key={from.id + ':' + to.id}
                d={path(from, to)}
                className={selected && (from.id === focus || to.id === focus) ? 'emphasis' : ''}
              />
            ))}
          </svg>
          {nodes.map((s) => {
            const Icon = icon(s.status)
            return (
              <button
                key={s.id}
                type="button"
                className={'stepNode ' + s.status}
                style={{
                  left: s.x,
                  top: s.y,
                  width,
                  height,
                  opacity: selected && !related(s) ? 0.55 : 1,
                }}
                title={s.name}
                aria-pressed={s.id === focus}
                onClick={() => select(s.id === focus ? '' : s.id)}
              >
                <strong>{s.name}</strong>
                <span>
                  <Icon size={14} aria-hidden="true" />
                  {labels[s.status] ?? s.status}
                  <small>
                    {s.elapsedMs <= 0
                      ? '—'
                      : s.elapsedMs < 1000
                        ? s.elapsedMs + 'ms'
                        : (s.elapsedMs / 1000).toFixed(2) + 's'}
                  </small>
                </span>
              </button>
            )
          })}
        </div>
      </div>
      <div className="stepInspector" aria-live="polite">
        {selected ? (
          <>
            <strong>{selected.name}</strong> <code>{selected.id}</code>
            <div>Needs · {selected.needs.join(', ') || 'None'}</div>
            <div>
              Unlocks ·{' '}
              {nodes
                .filter((s) => s.needs.includes(focus))
                .map((s) => s.id)
                .join(', ') || 'None'}
            </div>
          </>
        ) : (
          'Select a step to inspect its dependencies.'
        )}
      </div>
    </>
  )
}
