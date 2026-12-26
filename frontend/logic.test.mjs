import { workerCacheHistory, dependencyCommand } from './src/dependencyChecks.ts'
import { localReadiness, manifestProblem, buildAdvice } from './src/readiness.ts'
import { poolSummary } from './src/pool.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { layout, column } from './src/stepLayout.ts'
import { setTimezone, timezone, clock, timestamp } from './src/format.ts'

const step = (id, ...needs) => ({ id, needs, name: id, status: 'WAITING', elapsedMs: 0 })
test('a join follows both parallel steps, even with forward references', () => {
  const graph = layout([
    step('publish', 'lint', 'test'),
    step('test', 'compile'),
    step('lint', 'compile'),
    step('compile'),
  ])
  const [root, test, lint, join] = graph.nodes
  assert.equal(join.x - root.x, 2 * column)
  assert.equal(test.x, lint.x)
  assert.notEqual(test.y, lint.y)
  assert.equal(root.y, join.y)
})
test('invalid graphs fall back to the list', () => {
  for (const malformed of [
    [],
    [step('a', 'a')],
    [step('a', 'b'), step('b', 'a')],
    [step('a', 'b')],
    [step('a'), step('a')],
  ])
    assert.equal(layout(malformed), null)
})
test('session timezone controls dates, clocks and daylight saving changes', () => {
  const iso = '2026-01-01T18:00:00Z'
  assert.equal(timestamp(iso), '2026-01-02 03:00:00')
  setTimezone('UTC')
  assert.equal(timestamp(iso), '2026-01-01 18:00:00')
  assert.equal(timestamp(null), '—')
  setTimezone('America/New_York')
  assert.equal(clock('2026-03-08T06:59:59Z'), '01:59:59')
  assert.equal(clock('2026-03-08T07:00:00Z'), '03:00:00')
  assert.throws(() => setTimezone('Bad/Zone'), RangeError)
  assert.equal(timezone, 'America/New_York')
})

test('pool activity excludes named runs, other platforms and unauthorized workers', () => {
  const arm = { name: 'edge', platform: 'linux/arm64' }
  const x86 = { name: 'fast', platform: 'linux/amd64' }
  const run = {
    target_platform: arm.platform,
    target_worker: null,
    worker_name: 'edge',
    status: 'SUCCEEDED',
  }
  const result = poolSummary(
    arm.platform,
    [arm, x86],
    [
      { ...arm, online: true },
      { name: 'other', platform: arm.platform, online: true },
    ],
    [
      run,
      { ...run, status: 'QUEUED', worker_name: null },
      { ...run, target_worker: 'edge' },
      { ...run, target_platform: x86.platform },
    ],
  )
  assert.deepEqual(result, {
    members: [{ name: 'edge', online: true, draining: false, running: false, completed: 1 }],
    accepting: 1,
    online: 1,
    queued: 1,
  })
})

test('draining workers remain online but do not accept more jobs', () => {
  const edge = { name: 'edge', platform: 'linux/arm64', online: true, draining: true }
  const pool = poolSummary(edge.platform, [edge], [edge], [])
  assert.equal(pool.online, 1)
  assert.equal(pool.accepting, 0)
  assert.ok(pool.members[0].draining)
})

test('only connected, non-draining local workers can accept the demo', () => {
  const workers = [
    { name: 'alpha', online: true, draining: true },
    { name: 'beta', online: false, draining: false },
    { name: 'edge', online: true, draining: false },
  ]
  assert.deepEqual(localReadiness(workers).accepting, [])
  workers[1].online = true
  assert.deepEqual(localReadiness(workers).accepting, [workers[1]])
})
test('preflight distinguishes missing inputs and never claims unknown results are ready', () => {
  assert.equal(manifestProblem('FOUND'), '')
  assert.match(manifestProblem('WORKFLOW_MISSING'), /commit/i)
  assert.match(manifestProblem('MODULE_MISSING'), /directory/)
  assert.ok(manifestProblem('NEW_CODE'))
  assert.match(
    buildAdvice('FAILED', 'workflow image does not match the registered image'),
    /tag or digest/,
  )
  assert.match(buildAdvice('INTERRUPTED', ''), /replacement/)
  assert.equal(buildAdvice('SUCCEEDED', ''), '')
})

test('worker cache history excludes failures and finds the latest observation per worker', () => {
  const run = (worker_name, run_id, cache, status = 'SUCCEEDED') => ({
    worker_name,
    run_id,
    status,
    output: 'Docker workflow passed ' + String.fromCharCode(183) + ' cache ' + cache,
  })
  assert.deepEqual(
    workerCacheHistory([
      run('b', 8, 'hit'),
      run('a', 5, 'miss'),
      run('a', 3, 'hit'),
      run('a', 6, 'hit', 'FAILED'),
      run('a', 2, 'disabled'),
      run(null, 9, 'hit'),
    ]),
    [
      ['a', { runs: 2, hits: 1, latest: 5, hit: false }],
      ['b', { runs: 1, hits: 1, latest: 8, hit: true }],
    ],
  )
})
test('worker commands quote shell arguments and never opt in to fetching packages', () => {
  const command = dependencyCommand('app', "fix/o'neil$(id)", 'web', 'node:22')
  assert.ok(command.includes("--branch='fix/o'\\''neil$(id)'"))
  assert.ok(command.startsWith('worker doctor deps ./snapshot '))
  assert.ok(!command.includes('--download'))
  assert.equal(dependencyCommand('app', 'main\nother', '.', 'node:22'), '')
})
