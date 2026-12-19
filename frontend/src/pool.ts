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
  workers: (Target & { online: boolean })[],
  attempts: Attempt[],
) {
  const eligible = targets.filter((t) => t.platform === platform)
  const automatic = attempts.filter(
    (b) => b.target_platform === platform && b.target_worker === null,
  )
  const members = eligible.map((t) => {
    const assigned = automatic.filter((b) => b.worker_name === t.name)
    return {
      name: t.name,
      online: workers.some((w) => w.name === t.name && w.platform === platform && w.online),
      running: assigned.some((b) => b.status === 'RUNNING'),
      completed: assigned.filter((b) => !['QUEUED', 'RUNNING'].includes(b.status)).length,
    }
  })
  return {
    members,
    online: members.filter((m) => m.online).length,
    queued: automatic.filter((b) => b.status === 'QUEUED').length,
  }
}
