import { report, checkSpace, residentKiB, measureEndurance } from './arm64-endurance.mjs'
import { attachStatus } from './soak-monitor.mjs'
import { soak, summarizeSoak, compareSoaks } from './soak-transfers.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { exercise, verifyDownload } from './transfer-load.mjs'
import { compare } from './compare-transfers.mjs'

const payload = Buffer.alloc(16 * 2 ** 20)
const sha256 = createHash('sha256').update(payload).digest('hex')
const options = {
  source: 'fixture',
  revision: 'a'.repeat(40),
  platform: 'linux/arm64',
  workers: ['east', 'west'],
  rounds: 2,
}

function controller(override = {}) {
  const rows = []
  return async (path, status, body) => {
    if (path === 'builds/sources')
      return Response.json([
        {
          id: options.source,
          targets: options.workers.map((name) => ({ name, platform: options.platform })),
        },
      ])
    if (path.startsWith('builds/source?')) return Response.json({ revision: options.revision })
    if (path === 'builds') {
      assert.deepEqual(body, {
        source: 'fixture',
        revision: options.revision,
        platform: 'linux/arm64',
      })
      const id = rows.length + 1
      rows.unshift({
        run_id: id,
        worker_name: id % 2 ? 'east' : 'west',
        status: 'SUCCEEDED',
        sha256,
        revision: body.revision,
        ...override,
      })
      return Response.json({ id })
    }
    if (path === 'builds?source=fixture') return Response.json(rows)
    assert.match(path, /^builds\/\d+\/artifact$/)
    return { body: [payload] }
  }
}

test('pin the revision and count each batch independently', async () => {
  const report = await exercise({ ...options, request: controller() })
  assert.deepEqual(
    report.batches.map((b) => b.split),
    [
      { east: 4, west: 4 },
      { east: 4, west: 4 },
    ],
  )
  for (const b of report.batches) Object.assign(b, { buildMs: 100, downloadMs: 10 })
  const second = structuredClone(report)
  second.batches[1].buildMs = 140
  const result = compare(report, second)
  assert.equal(result.baseline.verifiedMiB, 256)
  assert.equal(result.buildDeltaMs, 20)
  assert.throws(() => compare(report, { ...second, revision: 'b'.repeat(40) }), /revision/)
  assert.throws(() => compare(report, { ...second, batches: [] }), /batch count/)
  second.batches[1].ids[0] = 1
  assert.throws(() => compare(report, second), /run ID/)
})

test('reject invalid options and moved branches before creating builds', async () => {
  for (const rounds of [0, 21, 1.5]) await assert.rejects(exercise({ ...options, rounds }))
  await assert.rejects(exercise({ ...options, workers: ['east', 'east'] }))
  await assert.rejects(
    exercise({ ...options, request: controller(), workers: ['east', 'extra'] }),
    /dedicated/,
  )
  let calls = 0
  const request = async (path) => {
    if (path === 'builds/sources') return controller()(path)
    calls++
    return Response.json({ revision: 'b'.repeat(40) })
  }
  await assert.rejects(exercise({ ...options, request }), /revision changed/)
  assert.equal(calls, 1)
})

test('reject failed jobs, wrong workers, single-worker batches and invalid digests', async () => {
  for (const [override, message] of [
    [{ status: 'FAILED' }, /FAILED/],
    [{ worker_name: 'north' }, /Unexpected worker/],
    [{ worker_name: 'east' }, /Both workers/],
    [{ sha256: 'wrong' }, /checksum/],
  ])
    await assert.rejects(exercise({ ...options, request: controller(override) }), message)
})

test('reject truncated, oversized or silently corrupted downloads', async () => {
  await assert.rejects(verifyDownload({ body: [payload.subarray(1)] }), /Incomplete/)
  await assert.rejects(verifyDownload({ body: [payload, Buffer.of(1)] }), /Oversized/)
  await assert.rejects(verifyDownload({ body: [Buffer.alloc(payload.length, 1)] }), /checksum/)
})

test('a simulated 24-hour transfer run requires 1000 distinct verified jobs', async () => {
  const rows = []
  let clock = 0
  let count = 0
  const run = async ({ source, revision, platform }) => ({
    source,
    revision,
    platform,
    bytes: payload.length,
    digest: sha256,
    batches: [
      {
        ids: Array.from({ length: 8 }, () => ++count),
        split: { east: 3, west: 5 },
        buildMs: 100,
        downloadMs: 40,
      },
    ],
  })
  const plan = { ...options, hours: 24, topology: 'local', password: 'omit-this' }
  await soak(
    plan,
    (r) => rows.push(r),
    run,
    () => clock,
    (ms) => {
      clock += ms
    },
  )
  assert.equal(clock, 86400000)
  assert.ok(!JSON.stringify(rows).includes(plan.password))
  const second = structuredClone(rows)
  second[0].plan.topology = 'separate'
  const report = compareSoaks(rows, second)
  assert.equal(report.local.jobs, 1000)
  assert.equal(report.separate.p95BatchMs, 140)
  assert.deepEqual(report.local.split, { east: 375, west: 625 })
  assert.throws(() => summarizeSoak(rows.slice(0, -1)), /Incomplete/)
  second[0].plan.hours = 72
  assert.throws(() => compareSoaks(rows, second))
  rows[2].offsetMs = 0
  assert.throws(() => summarizeSoak(rows), /schedule/)
  rows[2].offsetMs = second[2].offsetMs
  rows[2].result.batches[0].ids[0] = 1
  assert.throws(() => summarizeSoak(rows), /Duplicate/)
  await assert.rejects(soak({ ...plan, hours: 23 }, () => {}, run))
  await assert.rejects(
    soak(
      plan,
      () => {},
      run,
      () => clock,
      () => {
        clock += 86400000
      },
    ),
    /Missed/,
  )
})

test('ARM64 endurance requires space, exact worker identities and 1000 unique IDs', () => {
  const required = 16000 * 2 ** 20 + 3 * 2 ** 30
  checkSpace(required, 125)
  assert.throws(() => checkSpace(required - 1, 125), /Insufficient/)
  let id = 0
  const batches = Array.from({ length: 125 }, (_, i) => ({
    ids: Array.from({ length: 8 }, () => ++id),
    split: { east: 4, west: 4 },
    buildMs: i + 1,
    downloadMs: 10,
  }))
  const result = report(batches, options.workers)
  assert.equal(result.jobs, 1000)
  assert.equal(result.p95BatchMs, 129)
  assert.equal(result.verifiedMiB, 16000)
  assert.deepEqual(result.split, { east: 500, west: 500 })
  assert.throws(() => report(batches, ['east', 'other']))
  assert.throws(() => report(batches.slice(1), options.workers))
  batches[124].ids[0] = 1
  assert.throws(() => report(batches, options.workers), /Invalid run ID/)
})

test('memory sampling identifies unavailable and exited workers', () => {
  const worker = { pid: 47 }
  assert.equal(
    residentKiB('wing', worker, () => 'State:\tS\nVmRSS:\t 128 kB\n'),
    128,
  )
  assert.throws(
    () => residentKiB('wing', worker, () => 'State:\tZ\n'),
    /Missing VmRSS for wing \(pid 47\)/,
  )
  assert.throws(
    () =>
      residentKiB('satellite', worker, () => {
        throw Object.assign(Error(), { code: 'ENOENT' })
      }),
    /satellite \(pid 47\): ENOENT/,
  )
  assert.throws(
    () => residentKiB('controller', { ...worker, exitCode: 1 }, () => ''),
    /controller \(pid 47\) exited/,
  )
})

test('endurance rechecks remaining space before submitting each batch', async () => {
  let completed = 0
  let id = 0
  const run = async () => {
    completed++
    return {
      digest: sha256,
      batches: [
        {
          ids: Array.from({ length: 8 }, () => ++id),
          split: { east: 4, west: 4 },
          buildMs: 100,
          downloadMs: 10,
        },
      ],
    }
  }
  const free = () =>
    (125 - completed) * 8 * payload.length + 3 * 2 ** 30 - (completed === 2 ? 1 : 0)
  await assert.rejects(
    measureEndurance({ options, free, rss: () => [10, 20, 30], run, record: () => {} }),
    /Insufficient/,
  )
  assert.equal(completed, 2)
  completed = 0
  const summary = await measureEndurance({
    options,
    free: () => 20 * 2 ** 30,
    rss: () => [10, 20, 30],
    run,
    record: () => {},
  })
  assert.equal(completed, 125)
  assert.equal(summary.jobs, 1000)
  assert.deepEqual(summary.peakKiB, [10, 20, 30])
})

function snapshot(local = false) {
  const controller = 'a'.repeat(64)
  return {
    controller,
    freeBytes: 21 * 2 ** 30,
    hosts: options.workers.map((worker, i) => ({
      worker,
      boot: local || i === 0 ? controller : 'b'.repeat(64),
      process: String(i).repeat(64),
      online: true,
      draining: false,
      rssKiB: 1024 + i,
      arch: 'aarch64',
    })),
  }
}

async function observed(topology = 'separate', probe = () => snapshot(topology === 'local')) {
  let clock = 0,
    id = 0
  const rows = []
  const run = async ({ source, revision, platform }) => {
    clock += 1000
    return {
      source,
      revision,
      platform,
      bytes: payload.length,
      digest: sha256,
      batches: [
        {
          ids: Array.from({ length: 8 }, () => ++id),
          split: { east: 4, west: 4 },
          buildMs: 800,
          downloadMs: 200,
        },
      ],
    }
  }
  await soak(
    { ...options, hours: 24, topology, password: 'private' },
    (row) => rows.push(row),
    run,
    () => clock,
    (ms) => {
      clock += ms
    },
    () => {
      clock += 10
      return { ...probe(), unixMs: 1700000000000 + clock }
    },
  )
  return rows
}

test('monitored journal covers a full simulated day and both host layouts', async () => {
  const local = await observed('local')
  const separate = await observed()
  const result = compareSoaks(local, separate)
  assert.equal(result.separate.jobs, 1000)
  assert.ok(result.separate.lastBatchOffsetMs >= 86400000)
  assert.ok(result.local.monitoring.samples > 1440)
  assert.ok(result.separate.monitoring.peakGapMs <= 60010)
  assert.deepEqual(result.separate.monitoring.peakRssKiB, { east: 1024, west: 1025 })
  assert.ok(!JSON.stringify(separate).includes('private'))
  assert.throws(() => summarizeSoak(separate.slice(0, -1)), /Missing observation/)
  assert.throws(() => summarizeSoak([...separate, separate.at(-1)]), /trailing/)
  const gap = separate.slice()
  gap.splice(4, 3)
  assert.throws(() => summarizeSoak(gap), /gap/)
  const paused = structuredClone(separate)
  paused.at(-1).sample.unixMs += 180000
  assert.throws(() => summarizeSoak(paused), /Wall clock/)
  separate.at(-1).sample.hosts[0].process = 'c'.repeat(64)
  assert.throws(() => summarizeSoak(separate), /restarted/)
})

test('monitor rejects incorrect placement, worker drift, lost samples and low space', async () => {
  await assert.rejects(
    observed('separate', () => snapshot(true)),
    /share a Linux boot/,
  )
  await assert.rejects(
    observed('local', () => snapshot()),
    /outside controller/,
  )
  await assert.rejects(
    observed('separate', () => ({ ...snapshot(), freeBytes: 1 })),
    /Insufficient/,
  )
  await assert.rejects(
    observed('separate', () => {
      throw Error('SSH unavailable')
    }),
    /SSH unavailable/,
  )
  let count = 0
  await assert.rejects(
    observed('separate', () => {
      const row = snapshot()
      if (++count === 3) row.hosts[1].worker = 'other'
      return row
    }),
    /Unexpected worker/,
  )
})

test('host samples require matching online workers accepting jobs', async () => {
  const { hosts } = snapshot()
  const nodes = hosts.map(({ worker }) => ({
    name: worker,
    platform: options.platform,
    online: true,
    draining: false,
  }))
  assert.deepEqual(attachStatus(hosts, nodes.toReversed(), options.platform), hosts)
  assert.throws(() => attachStatus(hosts, nodes.slice(1), options.platform), /controller record/)
  for (const state of [{ online: false }, { draining: true }]) {
    const updated = [{ ...nodes[0], ...state }, nodes[1]]
    await assert.rejects(
      observed('separate', () => ({
        ...snapshot(),
        hosts: attachStatus(hosts, updated, options.platform),
      })),
      /offline|draining/,
    )
  }
})
