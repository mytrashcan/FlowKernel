import assert from 'node:assert/strict'
import { open, readFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { runTransfers, withController } from './run-transfers.mjs'
import { summarize } from './compare-transfers.mjs'
import { exercise, fixtureDigest } from './transfer-load.mjs'
import { evidence, hostMonitor } from './soak-monitor.mjs'

const batches = 125

function schedule(hours) {
  assert.ok(Number.isInteger(hours) && hours >= 24 && hours <= 72, 'Expected 24 to 72 hours')
  return (hours * 3600000) / (batches - 1)
}

function validate(plan, result, seen) {
  for (const key of ['source', 'revision', 'platform']) assert.equal(result[key], plan[key])
  assert.equal(result.digest, fixtureDigest)
  assert.equal(result.batches.length, 1)
  assert.equal(result.bytes, 16 * 2 ** 20)
  summarize(result)
  const batch = result.batches[0]
  assert.deepEqual(Object.keys(batch.split).sort(), [...plan.workers].sort())
  for (const id of batch.ids) {
    assert.ok(!seen.has(id), 'Duplicate run ID across batches')
    seen.add(id)
  }
  return batch
}

// Never repeat a submission after a lost response.
export async function soak(
  options,
  append,
  run = runTransfers,
  now = () => performance.now(),
  wait = sleep,
  monitor,
) {
  const { hours, source, revision, platform, workers, topology } = options
  const interval = schedule(hours)
  assert.ok(['local', 'separate'].includes(topology))
  const plan = { hours, source, revision, platform, workers, topology }
  const checks = monitor && evidence(plan)
  if (monitor) plan.observation = 1
  await append({ plan })
  const seen = new Set()
  let start = now()
  async function observe(phase, remaining) {
    const snapshot = await monitor()
    if (phase === 'before' && remaining === batches) start = now()
    const sample = { ...snapshot, atMs: Math.floor(now() - start) }
    checks.accept(sample, remaining)
    await append({ phase, sample })
    if (phase === 'before') assert.ok(now() - start - sample.atMs <= 5000, 'Stale preflight')
  }
  for (let i = 0; i < batches; i++) {
    const due = Math.ceil(interval * i)
    while (now() - start < due) {
      const delay = Math.max(1, Math.ceil(due - (now() - start)))
      await wait(monitor ? Math.min(60000, delay) : delay)
      if (monitor && now() - start < due) await observe('idle', batches - i)
    }
    if (monitor) await observe('before', batches - i)
    const offsetMs = i === 0 && !monitor ? 0 : Math.floor(now() - start)
    assert.ok(offsetMs < due + interval, 'Missed batch window')
    const result = await run({ ...options, rounds: 1 })
    validate(plan, result, seen)
    await append({ offsetMs, result })
    if (monitor) await observe('after', batches - i - 1)
  }
}

function replay(plan, rows) {
  const checks = evidence(plan)
  let index = 0
  const results = []
  function sample(phase, remaining) {
    const row = rows[index++]
    assert.equal(row?.phase, phase, 'Missing observation: ' + phase)
    checks.accept(row.sample, remaining)
    return row.sample.atMs
  }
  for (let i = 0; i < batches; i++) {
    while (i > 0 && rows[index]?.phase === 'idle') sample('idle', batches - i)
    const before = sample('before', batches - i)
    if (!i) assert.equal(before, 0, 'Invalid observation start')
    const result = rows[index++]
    assert.ok(
      result?.result && result.offsetMs >= before && result.offsetMs - before <= 5000,
      'Missing batch or stale preflight',
    )
    const after = sample('after', batches - i - 1)
    const { buildMs, downloadMs } = result.result.batches[0]
    assert.ok(
      after >= result.offsetMs && after - result.offsetMs + 2 >= buildMs + downloadMs,
      'Invalid batch duration',
    )
    results.push(result)
  }
  assert.equal(index, rows.length, 'Unexpected trailing observation')
  return { results, monitoring: checks.report() }
}

export function summarizeSoak([{ plan }, ...rows]) {
  const interval = schedule(plan.hours)
  assert.match(plan.source, /^[a-zA-Z0-9_-]+$/)
  assert.match(plan.revision, /^[a-f0-9]{40}$/)
  assert.match(plan.platform, /^linux\/(amd64|arm64)$/)
  let monitoring
  if (plan.observation !== undefined) {
    assert.equal(plan.observation, 1)
    const report = replay(plan, rows)
    rows = report.results
    monitoring = report.monitoring
  } else assert.equal(rows[0]?.offsetMs, 0)
  assert.equal(rows.length, batches, 'Incomplete soak')
  const seen = new Set()
  const samples = rows.map(({ offsetMs, result }, i) => {
    const due = Math.ceil(interval * i)
    assert.ok(
      Number.isSafeInteger(offsetMs) && offsetMs >= due && offsetMs < due + interval,
      'Invalid schedule',
    )
    return validate(plan, result, seen)
  })
  const times = samples.map((b) => b.buildMs + b.downloadMs).sort((a, b) => a - b)
  return {
    ...(monitoring && { monitoring }),
    jobs: seen.size,
    verifiedMiB: seen.size * 16,
    lastBatchOffsetMs: rows.at(-1).offsetMs,
    medianBatchMs: times[Math.floor(times.length / 2)],
    p95BatchMs: times[Math.ceil(times.length * 0.95) - 1],
    maxBatchMs: times.at(-1),
    split: Object.fromEntries(
      plan.workers.map((w) => [w, samples.reduce((n, b) => n + b.split[w], 0)]),
    ),
  }
}

export function compareSoaks(local, separate) {
  const first = local[0].plan
  const second = separate[0].plan
  assert.equal(first.observation, second.observation, 'Mismatched monitoring modes')
  assert.equal(first.topology, 'local')
  assert.equal(second.topology, 'separate')
  for (const key of ['source', 'revision', 'platform', 'hours'])
    assert.equal(first[key], second[key])
  return { local: summarizeSoak(local), separate: summarizeSoak(separate) }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [action, file, ...args] = process.argv.slice(2)
  const credentials = {
    port: Number(process.env.FLOWKERNEL_PORT || 8787),
    username: process.env.FK_USER,
    password: process.env.FK_PASSWORD,
  }
  const load = async (path) =>
    (await readFile(path, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
  if (action === 'check') {
    assert.equal(args.length, 3, 'Expected topology, platform and two workers')
    const [platform, ...workers] = args
    const checks = evidence({ topology: file, platform, workers })
    await withController(credentials, async (request) => {
      const monitor = await hostMonitor(request, platform)
      checks.accept({ ...(await monitor()), atMs: 0 }, batches)
    })
    console.log(JSON.stringify(checks.report(), null, 2))
  } else if (action === 'report') {
    assert.equal(args.length, 0)
    const rows = await load(file)
    assert.equal(rows[0].plan.observation, 1, 'Expected a monitored run')
    console.log(JSON.stringify({ plan: rows[0].plan, ...summarizeSoak(rows) }, null, 2))
  } else if (action === 'compare') {
    assert.equal(args.length, 1)
    console.log(JSON.stringify(compareSoaks(await load(file), await load(args[0])), null, 2))
  } else {
    assert.ok(['run', 'observe'].includes(action))
    assert.equal(
      args.length,
      7,
      'Expected topology, hours, source, revision, platform and two workers',
    )
    const [topology, hours, source, revision, platform, ...workers] = args
    const journal = await open(file, 'wx', 0o600)
    try {
      const plan = { topology, hours: Number(hours), source, revision, platform, workers }
      async function append(record) {
        await journal.writeFile(JSON.stringify(record) + '\n')
        await journal.sync()
      }
      if (action === 'observe') {
        await withController(credentials, async (request) => {
          const monitor = await hostMonitor(request, platform)
          await soak(
            plan,
            append,
            (options) => exercise({ ...options, request }),
            undefined,
            undefined,
            monitor,
          )
        })
      } else await soak({ ...plan, ...credentials }, append)
    } finally {
      await journal.close()
    }
    console.log(JSON.stringify(summarizeSoak(await load(file)), null, 2))
  }
}
