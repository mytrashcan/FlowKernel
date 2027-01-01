import { workerCacheHistory, dependencyCommand } from './src/dependencyChecks.ts'
import { buildDraft } from './src/workflowDraft.ts'
import {
  environmentSummary,
  localReadiness,
  manifestProblem,
  buildAdvice,
} from './src/readiness.ts'
import { poolSummary } from './src/pool.ts'
import { pollAfterCompletion } from './src/polling.ts'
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

test('drafts preserve script boundaries and enforce encoded byte limits', () => {
  const script = 'echo "a: b" # note\nsteps: []'
  const draft = { image: 'node:22', yaml: 'original', cache: 'npm', commands: [script] }
  const edit = (commands) => buildDraft(draft, { ...draft, commands })
  const result = edit([script])
  assert.equal(result.issue, '')
  assert.equal(JSON.parse(result.yaml.split('    run: ')[1]), script)
  assert.match(edit(['\u754c'.repeat(4000)]).issue, /UTF-8/)
  assert.match(edit(['"'.repeat(9000)]).issue, /16 KiB/)
  assert.equal(edit(Array(25).fill('true')).yaml, '')
  assert.equal(buildDraft(draft).yaml, 'original')
})

test('worker evidence requires an active grant and matching platform', () => {
  const node = { name: 'remote', platform: 'linux/arm64', online: true, draining: false }
  const check = (worker, target = node, name = node.name) =>
    environmentSummary([worker], [target], name, true)
  assert.equal(check(node).confirmed, 0)
  assert.match(check(node).notices[0], /unknown/)
  assert.equal(check({ ...node, docker_reachable: true }, node, node.platform).confirmed, 1)
  assert.equal(check(node, { ...node, platform: 'linux/amd64' }).count, 0)
  assert.equal(check({ ...node, draining: true }).count, 0)
  assert.equal(check({ ...node, online: false }).count, 0)
  assert.match(buildAdvice('FAILED', '', 'npm ERR! code ENOTCACHED'), /doctor deps/)
  assert.equal(buildAdvice('SUCCESS', '', 'npm ERR! code ENOTCACHED'), '')
})

test('slow dashboard requests do not overlap and cleanup stops polling', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let calls = 0
  let complete
  const refresh = () => {
    calls++
    return new Promise((resolve) => {
      complete = resolve
    })
  }
  const stop = pollAfterCompletion(refresh, 1500)
  try {
    t.mock.timers.tick(6000)
    assert.equal(calls, 1)
    complete()
    await Promise.resolve()
    t.mock.timers.tick(1499)
    assert.equal(calls, 1)
    t.mock.timers.tick(1)
    assert.equal(calls, 2)
    stop()
    complete()
    await Promise.resolve()
    t.mock.timers.tick(6000)
    assert.equal(calls, 2)
  } finally {
    stop()
  }
})
