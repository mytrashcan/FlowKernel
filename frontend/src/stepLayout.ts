export interface Step {
  id: string
  name: string
  needs: string[]
  status: string
  elapsedMs: number
}

export const width = 164,
  height = 68,
  column = 208,
  row = 90
export type Node = Step & { x: number; y: number }

// Resolve forward references without assuming declaration order.
export function layout(steps: Step[]) {
  if (!steps.length || new Set(steps.map((s) => s.id)).size !== steps.length) return null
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
