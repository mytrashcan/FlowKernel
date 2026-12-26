import assert from 'node:assert/strict'
import { open, readFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { runTransfers } from './run-transfers.mjs'
import { summarize } from './compare-transfers.mjs'
import { fixtureDigest } from './transfer-load.mjs'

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

// Authenticate for each batch. Never repeat a submission after a lost response.
export async function soak(
  options,
  append,
  run = runTransfers,
  now = () => performance.now(),
  wait = sleep,
) {
  const { hours, source, revision, platform, workers, topology } = options
  const interval = schedule(hours)
  assert.ok(['local', 'separate'].includes(topology))
  const plan = { hours, source, revision, platform, workers, topology }
  await append({ plan })
  const seen = new Set()
  const start = now()
  for (let i = 0; i < batches; i++) {
    const due = Math.ceil(interval * i)
    while (now() - start < due) await wait(Math.max(1, Math.ceil(due - (now() - start))))
    const offsetMs = i === 0 ? 0 : Math.floor(now() - start)
    assert.ok(offsetMs < due + interval, 'Missed batch window')
    const result = await run({ ...options, rounds: 1 })
    validate(plan, result, seen)
    await append({ offsetMs, result })
  }
}

export function summarizeSoak([{ plan }, ...rows]) {
  const interval = schedule(plan.hours)
  assert.match(plan.revision, /^[a-f0-9]{40}$/)
  assert.match(plan.platform, /^linux\/(amd64|arm64)$/)
  assert.equal(rows[0]?.offsetMs, 0)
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
  assert.equal(first.topology, 'local')
  assert.equal(second.topology, 'separate')
  for (const key of ['source', 'revision', 'platform', 'hours'])
    assert.equal(first[key], second[key])
  return { local: summarizeSoak(local), separate: summarizeSoak(separate) }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [action, file, ...args] = process.argv.slice(2)
  const load = async (path) =>
    (await readFile(path, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
  if (action === 'compare') {
    assert.equal(args.length, 1)
    console.log(JSON.stringify(compareSoaks(await load(file), await load(args[0])), null, 2))
  } else {
    assert.equal(action, 'run')
    assert.equal(
      args.length,
      7,
      'Expected topology, hours, source, revision, platform and two workers',
    )
    const [topology, hours, source, revision, platform, ...workers] = args
    const journal = await open(file, 'wx', 0o600)
    try {
      await soak(
        {
          topology,
          hours: Number(hours),
          source,
          revision,
          platform,
          workers,
          port: Number(process.env.FLOWKERNEL_PORT || 8787),
          username: process.env.FK_USER,
          password: process.env.FK_PASSWORD,
        },
        async (record) => {
          await journal.writeFile(JSON.stringify(record) + '\n')
          await journal.sync()
        },
      )
    } finally {
      await journal.close()
    }
    console.log(JSON.stringify(summarizeSoak(await load(file)), null, 2))
  }
}
