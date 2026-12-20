type Target = { name: string; platform: string }
type Attempt = {
  target_platform: string | null
  target_worker: string | null
  worker_name: string | null
  status: string
}

export function poolSummary(
  platform: string,
  targets: Target[],
  workers: (Target & { online: boolean; draining?: boolean })[],
  attempts: Attempt[],
) {
  const eligible = targets.filter((t) => t.platform === platform)
  const automatic = attempts.filter(
    (b) => b.target_platform === platform && b.target_worker === null,
  )
  const members = eligible.map((t) => {
    const assigned = automatic.filter((b) => b.worker_name === t.name)
    const worker = workers.find((w) => w.name === t.name && w.platform === platform)
    return {
      name: t.name,
      online: !!worker?.online,
      draining: !!worker?.draining,
      running: assigned.some((b) => b.status === 'RUNNING'),
      completed: assigned.filter((b) => !['QUEUED', 'RUNNING'].includes(b.status)).length,
    }
  })
  return {
    members,
    online: members.filter((m) => m.online).length,
    accepting: members.filter((m) => m.online && !m.draining).length,
    queued: automatic.filter((b) => b.status === 'QUEUED').length,
  }
}
