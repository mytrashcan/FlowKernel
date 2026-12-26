import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

function median(values) {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return (sorted[mid] + sorted[sorted.length - 1 - mid]) / 2
}

export function summarize({ batches, bytes }) {
  const seen = new Set()
  const workers = Object.keys(batches[0].split).sort()
  assert.equal(workers.length, 2)
  for (const { ids, split, buildMs, downloadMs } of batches) {
    assert.equal(ids.length, 8)
    for (const id of ids) {
      assert.ok(Number.isSafeInteger(id) && id > 0 && !seen.has(id), 'Invalid run ID')
      seen.add(id)
    }
    assert.deepEqual(Object.keys(split).sort(), workers)
    const counts = Object.values(split)
    assert.ok(counts.every((n) => Number.isInteger(n) && n > 0) && counts[0] + counts[1] === 8)
    for (const ms of [buildMs, downloadMs]) assert.ok(Number.isSafeInteger(ms) && ms > 0)
  }
  return {
    verifiedMiB: (seen.size * bytes) / 2 ** 20,
    medianBuildMs: median(batches.map((b) => b.buildMs)),
    medianDownloadMs: median(batches.map((b) => b.downloadMs)),
  }
}

export function compare(baseline, candidate) {
  for (const key of ['revision', 'platform', 'bytes', 'digest']) {
    assert.equal(candidate[key], baseline[key], 'Mismatched ' + key)
  }
  assert.match(baseline.revision, /^[a-f0-9]{40}$/)
  assert.match(baseline.platform, /^linux\/(amd64|arm64)$/)
  assert.equal(baseline.bytes, 16 * 2 ** 20)
  assert.match(baseline.digest, /^[a-f0-9]{64}$/)
  assert.ok(baseline.batches.length >= 1 && baseline.batches.length <= 20)
  assert.equal(candidate.batches.length, baseline.batches.length, 'Mismatched batch count')
  const before = summarize(baseline)
  const after = summarize(candidate)
  return {
    baseline: before,
    candidate: after,
    buildDeltaMs: after.medianBuildMs - before.medianBuildMs,
    downloadDeltaMs: after.medianDownloadMs - before.medianDownloadMs,
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const load = async (file) => JSON.parse(await readFile(file, 'utf8'))
  console.log(
    JSON.stringify(compare(await load(process.argv[2]), await load(process.argv[3])), null, 2),
  )
}
