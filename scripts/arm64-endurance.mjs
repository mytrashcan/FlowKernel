import assert from 'node:assert/strict'
import { readFileSync, statfsSync, appendFileSync } from 'node:fs'
import { exercise, fixtureDigest } from './transfer-load.mjs'
import { summarize } from './compare-transfers.mjs'

const count = 125
const payload = 16 * 2 ** 20
const reserve = 3 * 2 ** 30

export function checkSpace(free, remaining) {
  assert.ok(
    free >= remaining * 8 * payload + reserve,
    'Insufficient space for remaining payloads and 3 GiB reserve',
  )
}

export function report(batches, names) {
  assert.equal(batches.length, count)
  const result = summarize({ batches, bytes: payload })
  assert.deepEqual(Object.keys(batches[0].split).sort(), [...names].sort())
  const times = batches.map((b) => b.buildMs + b.downloadMs).sort((a, b) => a - b)
  return {
    ...result,
    jobs: count * 8,
    p95BatchMs: times[Math.ceil(0.95 * count) - 1],
    maxBatchMs: times.at(-1),
    split: Object.fromEntries(
      names.map((name) => [name, batches.reduce((n, b) => n + b.split[name], 0)]),
    ),
  }
}

export async function endurance({ options, request, directory, processes }) {
  assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted')
  assert.equal(process.env.GITHUB_EVENT_NAME, 'workflow_dispatch')
  assert.equal(options.platform, 'linux/arm64')
  const free = () => {
    const { bavail, bsize } = statfsSync(directory)
    return bavail * bsize
  }
  const rss = () =>
    processes.map(({ pid }) =>
      Number(readFileSync('/proc/' + pid + '/status', 'utf8').match(/^VmRSS:\s+(\d+) kB/m)[1]),
    )
  const initial = free()
  const startKiB = rss()
  const peakKiB = [...startKiB]
  const batches = []
  const ids = new Set()
  const start = performance.now()
  for (let i = 0; i < count; i++) {
    checkSpace(free(), count - i)
    const result = await exercise({ ...options, request, rounds: 1 })
    assert.equal(result.digest, fixtureDigest)
    const [batch] = result.batches
    for (const id of batch.ids) {
      assert.ok(!ids.has(id), 'Duplicate run across batches')
      ids.add(id)
    }
    batches.push(batch)
    const memory = rss()
    memory.forEach((value, j) => {
      peakKiB[j] = Math.max(peakKiB[j], value)
    })
    console.log(
      'ARM64_BATCH',
      i + 1,
      JSON.stringify({ ...batch, rssKiB: memory, freeBytes: free() }),
    )
  }
  const summary = {
    ...report(batches, options.workers),
    fixture: options.revision,
    elapsedMs: Math.round(performance.now() - start),
    initialFreeBytes: initial,
    finalFreeBytes: free(),
    startKiB,
    peakKiB,
    endKiB: rss(),
  }
  console.log('ARM64_ENDURANCE', JSON.stringify(summary))
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    '### Single-host ARM64 consecutive batches\n\n    ' + JSON.stringify(summary) + '\n',
  )
}
