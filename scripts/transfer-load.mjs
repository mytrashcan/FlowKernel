import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

const bytes = 16 * 1024 * 1024
const digest = createHash('sha256').update(Buffer.alloc(bytes)).digest('hex')
export { digest as fixtureDigest }
const batch = 8

export async function verifyDownload(response) {
  const hash = createHash('sha256')
  let size = 0
  for await (const block of response.body) {
    size += block.length
    assert.ok(size <= bytes, 'Oversized payload')
    hash.update(block)
  }
  assert.equal(size, bytes, 'Incomplete payload')
  assert.equal(hash.digest('hex'), digest, 'Payload checksum mismatch')
}

export async function exercise({ request, source, revision, platform, workers, rounds }) {
  assert.match(source, /^[a-zA-Z0-9_-]+$/)
  assert.match(revision, /^[a-f0-9]{40}$/)
  assert.match(platform, /^linux\/(amd64|arm64)$/)
  assert.equal(workers.length, 2)
  assert.equal(new Set(workers).size, 2)
  for (const name of workers) assert.match(name, /^[a-zA-Z0-9_-]+$/)
  assert.ok(Number.isInteger(rounds) && rounds >= 1 && rounds <= 20)
  const json = async (...args) => (await request(...args)).json()
  const measured = []
  const seen = new Set()
  for (let i = 0; i < rounds; i++) {
    const projects = await json('builds/sources')
    const eligible = projects.find((p) => p.id === source)?.targets ?? []
    const pool = eligible.filter((t) => t.platform === platform).map((t) => t.name)
    assert.deepEqual(pool.sort(), [...workers].sort(), 'Expected a dedicated two-worker pool')
    const head = await json('builds/source?source=' + source)
    assert.equal(head.revision, revision, 'Fixture revision changed')
    const start = performance.now()
    const ids = []
    for (let n = 0; n < batch; n++) {
      const { id } = await json('builds', 202, { source, revision, platform })
      assert.ok(Number.isSafeInteger(id) && id > 0 && !seen.has(id), 'Invalid run ID')
      seen.add(id)
      ids.push(id)
    }
    const split = new Map(workers.map((name) => [name, 0]))
    const pending = new Set(ids)
    while (pending.size) {
      const history = await json('builds?source=' + source)
      for (const id of pending) {
        const row = history.find((item) => item.run_id === id)
        assert.ok(row, 'Missing run ' + id)
        if (['QUEUED', 'RUNNING'].includes(row.status)) continue
        assert.equal(row.status, 'SUCCEEDED', 'Run ' + id + ' ended ' + row.status)
        assert.equal(row.revision, revision)
        assert.ok(split.has(row.worker_name), 'Unexpected worker for run ' + id)
        assert.equal(row.sha256, digest, 'Unexpected checksum for run ' + id)
        split.set(row.worker_name, split.get(row.worker_name) + 1)
        pending.delete(id)
      }
      if (performance.now() - start > 180000) throw Error('Batch timeout: ' + [...pending])
      if (pending.size) await delay(250)
    }
    const built = performance.now()
    for (const id of ids) await verifyDownload(await request('builds/' + id + '/artifact'))
    const end = performance.now()
    assert.ok([...split.values()].every(Boolean), 'Both workers must finish work in each batch')
    measured.push({
      ids,
      split: Object.fromEntries(split),
      buildMs: Math.round(built - start),
      downloadMs: Math.round(end - built),
    })
  }
  return { source, revision, platform, bytes, digest, batches: measured }
}
