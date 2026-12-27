import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, statfs } from 'node:fs/promises'
import { promisify } from 'node:util'
import { checkSpace } from './arm64-endurance.mjs'

const exec = promisify(execFile)
const fingerprint = /^[0-9a-f]{64}$/
const maxGap = 120000

async function probe(alias) {
  assert.match(alias, /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/)
  const { stdout } = await exec(
    'ssh',
    [
      '-nT',
      '-oBatchMode=yes',
      '-oStrictHostKeyChecking=yes',
      '-oClearAllForwardings=yes',
      '-oForwardAgent=no',
      alias,
      'flowkernel-soak-probe',
    ],
    {
      timeout: 15000,
      killSignal: 'SIGKILL',
      maxBuffer: 4096,
      env: { HOME: process.env.HOME, PATH: process.env.PATH },
    },
  )
  const { worker, boot, process: identity, rssKiB, arch } = JSON.parse(stdout)
  return { worker, boot, process: identity, rssKiB, arch }
}

export function attachStatus(hosts, nodes, platform) {
  return hosts.map((host) => {
    const rows = nodes.filter((node) => node.name === host.worker && node.platform === platform)
    assert.equal(rows.length, 1, 'Expected one controller record per worker')
    const [{ online, draining }] = rows
    return { ...host, online, draining }
  })
}

export async function hostMonitor(request, platform) {
  const aliases = (process.env.FK_PROBES ?? '').split(',')
  assert.equal(aliases.length, 2, 'Set FK_PROBES to two SSH aliases')
  const directory = process.env.FLOWKERNEL_BUILDS
  assert.ok(directory, 'Set FLOWKERNEL_BUILDS to the controller artifact directory')
  const id = (await readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim()
  const controller = createHash('sha256').update(id).digest('hex')
  return async () => {
    const observations = await Promise.all(aliases.map(probe))
    const hosts = attachStatus(observations, await (await request('workers')).json(), platform)
    const { bavail, bsize } = await statfs(directory)
    return { unixMs: Date.now(), controller, hosts, freeBytes: bavail * bsize }
  }
}

// Use identical acceptance rules online and when reading an operator's journal.
export function evidence(plan) {
  const { workers, topology, platform } = plan
  assert.ok(['local', 'separate'].includes(topology))
  assert.equal(workers.length, 2)
  assert.equal(new Set(workers).size, 2)
  for (const worker of workers) assert.match(worker, /^[a-zA-Z0-9_-]{1,48}$/)
  assert.match(platform, /^linux\/(arm64|amd64)$/)
  let first,
    previous,
    started,
    latest,
    peakGapMs = 0,
    samples = 0,
    minFreeBytes = Infinity
  const peak = [0, 0]
  function accept(row, remaining) {
    const { controller, hosts, freeBytes, atMs } = row
    assert.match(controller, fingerprint)
    assert.equal(hosts.length, 2)
    assert.ok(Number.isSafeInteger(atMs) && atMs >= 0)
    const { unixMs } = row
    assert.ok(Number.isSafeInteger(unixMs) && unixMs > 0 && unixMs <= 8.64e15)
    started ??= unixMs
    const wallGap = unixMs - (latest ?? started)
    assert.ok(
      wallGap >= 0 && wallGap <= maxGap && Math.abs(unixMs - started - atMs) <= 5000,
      'Wall clock gap or drift',
    )
    latest = unixMs
    const gap = atMs - (previous ?? 0)
    assert.ok(gap >= 0 && gap <= maxGap, 'Observation gap exceeds limit or clock moved backwards')
    assert.ok(Number.isSafeInteger(freeBytes))
    checkSpace(freeBytes, remaining)
    const identities = hosts.map(({ worker, boot, process, rssKiB, arch }, i) => {
      assert.equal(hosts[i].online, true, 'Worker offline')
      assert.equal(hosts[i].draining, false, 'Worker draining')
      assert.equal(worker, workers[i], 'Unexpected worker identity')
      assert.match(boot, fingerprint)
      assert.match(process, fingerprint)
      assert.equal(arch, platform === 'linux/arm64' ? 'aarch64' : 'x86_64')
      assert.ok(Number.isSafeInteger(rssKiB) && rssKiB > 0)
      peak[i] = Math.max(peak[i], rssKiB)
      return { boot, process }
    })
    assert.notEqual(hosts[0].process, hosts[1].process, 'Duplicate worker process')
    if (topology === 'local') {
      for (const host of hosts)
        assert.equal(host.boot, controller, 'Worker outside controller host')
    } else assert.notEqual(hosts[0].boot, hosts[1].boot, 'Workers share a Linux boot')
    first ??= { controller, identities }
    assert.deepEqual({ controller, identities }, first, 'Host or worker restarted')
    previous = atMs
    samples++
    minFreeBytes = Math.min(minFreeBytes, freeBytes)
    peakGapMs = Math.max(peakGapMs, gap, wallGap)
  }
  return {
    accept,
    report: () => ({
      samples,
      startedAt: new Date(started).toISOString(),
      lastObservedAt: new Date(latest).toISOString(),
      peakGapMs,
      minFreeBytes,
      peakRssKiB: Object.fromEntries(workers.map((name, i) => [name, peak[i]])),
    }),
  }
}
