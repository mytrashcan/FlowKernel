type Run = {
  worker_name: string | null
  output: string
  run_id: number
  status: string
}

export function workerCacheHistory(items: Run[]) {
  const history = new Map<string, { hits: number; runs: number; latest: number; hit: boolean }>()
  for (const item of items) {
    if (
      !item.worker_name ||
      item.status !== 'SUCCEEDED' ||
      !/^Docker workflow passed · cache (hit|miss)$/.test(item.output)
    )
      continue
    const entry = history.get(item.worker_name) ?? { hits: 0, runs: 0, latest: -1, hit: false }
    const hit = item.output.endsWith(' hit')
    entry.runs++
    if (hit) entry.hits++
    if (item.run_id > entry.latest) {
      entry.latest = item.run_id
      entry.hit = hit
    }
    history.set(item.worker_name, entry)
  }
  return [...history.entries()].sort(([a], [b]) => a.localeCompare(b))
}

// Render only a read-only inspection command. Keep repository values in
// single-quoted POSIX arguments even when a branch contains shell syntax.
export function dependencyCommand(
  project: string,
  branch: string,
  moduleDir: string,
  image: string,
) {
  const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'"
  const fields = { project, branch, module: moduleDir, image }
  if (Object.values(fields).some((v) => !v || /[\r\n]/.test(v))) return ''
  return (
    'worker doctor deps ./snapshot ' +
    Object.entries(fields)
      .map(([key, value]) => '--' + key + '=' + quote(value))
      .join(' ')
  )
}
