import { useState, useRef, useCallback, useEffect } from 'react'
import { apiFetch, type Identity } from './api'
export interface Worker {
  name: string
  platform: string
  online: boolean
  draining: boolean
  go_installed?: boolean | null
  docker_reachable?: boolean | null
  cache_configured?: boolean | null
  go_max_procs: number | null
  heap_bytes: number | null
  goroutines: number | null
  last_seen: string
  active_id: number | null
}
interface Job {
  id: number
  job: string
  priority: number
  retries: number
}
export interface Run extends Job {
  project_writable: boolean
  pipeline_id: number | null
  step_name: string | null
  status: string
  attempt: number
  retry_of: number | null
  schedule_id: number | null
  output: string
  started_at: string | null
  finished_at: string | null
  available_at: string
  created_at: string
  worker_name: string | null
  elapsed_ms: number | null
  exit_code: number | null
}
interface Schedule extends Job {
  cron: string
  next_at: string | null
}
async function read<T>(path: string): Promise<T> {
  const res = await apiFetch('/api/' + path, { cache: 'no-store' })
  if (!res.ok) throw Error(String(res.status))
  return res.json()
}

export function useDashboard(identity: Identity) {
  const [workers, setWorkers] = useState<Worker[]>([])
  const [runs, setRuns] = useState<Run[]>([])
  const [schedules, setSchedules] = useState<Schedule[]>([])

  const [connected, connect] = useState<boolean | null>(null)
  const [setup, setSetup] = useState<boolean>()
  // A manual refresh can overtake a scheduled poll. Only apply the latest response.
  const seq = useRef(0)
  const refresh = useCallback(async () => {
    const key = ++seq.current
    try {
      const [nextWorkers, nextRuns, nextSchedules] = await Promise.all([
        read<Worker[]>('workers'),
        read<Run[]>('runs'),
        read<Schedule[]>('schedules'),
      ])
      if (key !== seq.current) return
      setWorkers(nextWorkers)
      setRuns(nextRuns)
      setSchedules(nextSchedules)
      connect(true)
      setSetup(
        (previous) =>
          previous ??
          (identity.role === 'ADMIN' && nextRuns.length === 0 && identity.environment === 'DEMO'),
      )
    } catch {
      if (key === seq.current) connect(false)
    }
  }, [identity.role, identity.environment])
  useEffect(() => {
    refresh()
    const timer = setInterval(refresh, 1500)
    return () => clearInterval(timer)
  }, [refresh])

  return { workers, runs, schedules, connected, setup, setSetup, refresh }
}
