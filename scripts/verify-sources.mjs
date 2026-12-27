// Windows dev tools or a Linux CI checkout with Java, Go, psql and .tools/worker.
import { createServer } from 'node:http'
import { transportFixture } from './verify-mtls.mjs'
import { githubFixture } from './verify-github.mjs'
import { fixture } from './verify-managed.mjs'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomBytes, createHash } from 'node:crypto'
import { cp, readFile, writeFile, mkdir, rm, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

const root = fileURLToPath(new URL('../', import.meta.url))
const tools = join(root, '.tools')
const windows = process.platform === 'win32'
const docker = process.env.FLOWKERNEL_TEST_DOCKER === '1'
const password = (await readFile(join(root, '.data/password'), 'utf8')).trim()
const temp = await mkdtemp(join(root, '.data', 'multi-'))
const db = 'fk_sources_' + randomBytes(10).toString('hex')
const workerToken = randomBytes(32).toString('hex')
const platform =
  (windows ? 'windows' : process.platform) + '/' + (process.arch === 'x64' ? 'amd64' : process.arch)
const admin = randomBytes(24).toString('hex')
const secret = '  ' + randomBytes(24).toString('hex') + " $()'=" + String.fromCharCode(92)
const sources = [
  { id: 'ledger', origin: join(temp, 'ledger'), branch: 'main', module: '.' },
  { id: 'reports', origin: join(temp, 'reports'), branch: 'release/v2', module: 'cmd/reports' },
]
const workflows = docker
  ? [
      { id: 'dag', image: 'python:3.13-slim', artifact: 'report.txt' },
      { id: 'c', image: 'gcc:14-bookworm', artifact: 'line-count' },
      { id: 'cpp', image: 'gcc:14-bookworm', artifact: 'unique-words' },
      { id: 'java', image: 'eclipse-temurin:21-jdk-jammy', artifact: 'app.jar' },
      { id: 'node', image: 'node:22-bookworm-slim', artifact: 'index.html' },
      { id: 'python', image: 'python:3.13-slim', artifact: null },
    ].map((s) => ({ ...s, origin: join(temp, s.id), branch: 'main', module: '.' }))
  : []
const config = join(temp, 'sources.json')
const sql = (statement, database = 'postgres') =>
  execFileSync(
    windows ? join(tools, 'pgcli/psql.exe') : 'psql',
    [
      '-X',
      '-w',
      '-v',
      'ON_ERROR_STOP=1',
      '-h',
      '127.0.0.1',
      '-p',
      '55432',
      '-U',
      'flowkernel',
      '-d',
      database,
      '-c',
      statement,
    ],
    { env: { ...process.env, PGPASSWORD: password }, timeout: 20000 },
  )
function git(source, ...args) {
  return execFileSync(
    'git',
    [
      '-c',
      'core.autocrlf=false',
      '-c',
      'maintenance.auto=false',
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@localhost',
      '-c',
      'commit.gpgsign=false',
      ...args,
    ],
    { cwd: source.origin, encoding: 'utf8', timeout: 15000 },
  ).trim()
}

let base,
  cookie = '',
  csrf = ''
async function request(path, status = 200, body, headers = {}) {
  const response = await fetch(base + path, {
    signal: AbortSignal.timeout(200000),
    redirect: 'error',
    headers: {
      cookie,
      'X-CSRF-TOKEN': csrf,
      ...headers,
      ...(body instanceof URLSearchParams ? {} : { 'Content-Type': 'application/json' }),
    },
    method: body ? 'POST' : 'GET',
    body: body instanceof URLSearchParams ? body : JSON.stringify(body),
  })
  for (const line of response.headers.getSetCookie())
    if (line.startsWith('JSESSIONID=')) cookie = line.split(';')[0]
  assert.equal(response.status, status, path + ' HTTP ' + response.status)
  return response
}
const json = async (...args) => (await request(...args)).json()
async function build(source) {
  const query = '?source=' + source.id
  const { revision, ref, module } = await json('builds/source' + query)
  assert.equal(revision, git(source, 'rev-parse', 'HEAD'))
  assert.equal(ref, source.branch)
  assert.equal(module, source.module)
  const remote = source.id === 'reports',
    pooled = source.id === 'dag'
  const { id } = await json('builds', 202, {
    source: source.id,
    revision,
    worker: remote ? 'satellite' : undefined,
    platform: pooled ? platform : undefined,
  })
  if (source.id === 'reports') {
    await delay(1400)
    assert.equal((await json('builds' + query))[0].status, 'QUEUED')
    await stopSatellite()
    startSatellite(workerToken)
  }
  const streams = await Promise.all(
    Array.from({ length: source.id === 'ledger' ? 4 : 1 }, async () =>
      (await request('builds/' + id + '/events')).text(),
    ),
  )
  const log = await readFile(join(temp, 'builds', String(id), 'build.log'), 'utf8')
  const decode = (text) =>
    Buffer.concat(
      [...text.matchAll(/^data: ?([A-Za-z0-9+/=]+)\r?$/gm)]
        .slice(0, -1)
        .map(([, data]) => Buffer.from(data, 'base64')),
    )
  for (const events of streams) {
    assert.match(events, /^data: ?SUCCEEDED$/m, log)
    assert.deepEqual(decode(events), Buffer.from(log))
  }
  const resumed = await request('builds/' + id + '/events', 200, undefined, {
    'Last-Event-ID': '3',
  })
  assert.deepEqual(decode(await resumed.text()), Buffer.from(log).subarray(3))
  assert.ok(log.includes(revision) && log.includes(source.image ? '[step]' : 'TestBuild'))
  const list = await json('builds' + query)
  assert.equal(list.length, 1)
  const [row] = list
  assert.equal(row.run_id, id)
  assert.equal(row.source_id, source.id)
  assert.equal(row.target_worker, remote ? 'satellite' : null)
  assert.equal(row.target_platform, remote || pooled ? platform : null)
  if (remote || pooled) assert.equal(row.worker_name, 'satellite')
  assert.equal(row.revision, revision)
  assert.equal(row.branch, source.branch)
  assert.equal(row.module_dir, source.module)
  const steps = await json('builds/' + id + '/steps')
  if (source.id === 'dag') {
    assert.ok(
      !log.includes(secret) && log.includes('[prepare] [redacted]'),
      'secret log masking failed',
    )
    assert.deepEqual(
      steps.map((s) => s.id),
      ['prepare', 'unit', 'format', 'publish'],
    )
    assert.deepEqual(steps.at(-1).needs, ['unit', 'format'])
    assert(steps.every((s) => s.status === 'SUCCEEDED' && s.elapsedMs >= 0 && !('run' in s)))
    console.log(
      'Verified step states, dependencies and timing',
      steps.map((s) => s.elapsedMs),
    )
  } else assert.deepEqual(steps, [])
  assert.equal(row.image, source.image ?? '')
  if (source.image) {
    assert.equal(row.artifact_name, source.artifact)
    if (!source.artifact) {
      assert.equal(row.sha256, null)
      await request('builds/' + id + '/artifact', 404)
      console.log('Test-only workflow passed', source.id)
      return
    }
  }
  const res = await request('builds/' + id + '/artifact')
  assert.ok(
    res.headers
      .get('content-disposition')
      .endsWith(
        source.image
          ? source.id + '-' + id + '-' + source.artifact
          : source.id + '-linux-arm64-' + id,
      ),
  )
  assert.equal(Number(res.headers.get('content-length')), row.artifact_size)
  const bytes = Buffer.from(await res.arrayBuffer())
  assert.equal(bytes.length, row.artifact_size)
  if (!source.image) assert.equal(bytes.readUInt16LE(18), 183)
  if (source.id === 'dag') assert.equal(bytes.toString(), 'unit passed\nformat passed\n')
  if (source.id === 'node') assert.equal(bytes.toString(), '<h1>FlowKernel Node</h1>')
  if (['c', 'cpp'].includes(source.id))
    assert.equal(bytes.subarray(0, 4).toString('hex'), '7f454c46')
  if (source.id === 'java') assert.equal(bytes.subarray(0, 2).toString(), 'PK')
  assert.equal(createHash('sha256').update(bytes).digest('hex'), row.sha256)
  if (source.id === 'ledger') {
    bytes[0] ^= 1
    await writeFile(join(temp, 'builds', String(id), 'flowkernel-worker-linux-arm64'), bytes)
    const denied = await request('builds/' + id + '/artifact', 409)
    assert.equal(denied.headers.get('content-disposition'), null)
    await denied.arrayBuffer()
    console.log('Verified concurrent log readers, resume offsets and corrupt artifact rejection.')
  }
  console.log(source.id, ref, revision, row.worker_name, row.sha256)
  return row.sha256
}

let satellite, remoteEnv, grpcPort, transport
const secondToken = randomBytes(32).toString('hex')
let secondWorker
function startSatellite(token, port = transport.port) {
  satellite = launchWorker('satellite', token, port)
}
function launchWorker(name, token, port, binary = remoteEnv.FLOWKERNEL_WORKER) {
  const env = { ...remoteEnv, FLOWKERNEL_GRPC: '127.0.0.1:' + port, FLOWKERNEL_TOKEN: token }
  for (const key of Object.keys(env))
    if (
      (key.startsWith('FLOWKERNEL_') && !['FLOWKERNEL_GRPC', 'FLOWKERNEL_TOKEN'].includes(key)) ||
      key.startsWith('SPRING_')
    )
      delete env[key]
  if (name === 'satellite' && transport) {
    env.FLOWKERNEL_GRPC = 'tls://' + env.FLOWKERNEL_GRPC
    env.FLOWKERNEL_WORKER_TLS = transport.worker
  }
  return spawn(binary, ['serve', name], {
    cwd: temp,
    env,
    windowsHide: true,
    stdio: 'ignore',
  })
}
async function stopSatellite() {
  await Promise.all(
    [satellite, secondWorker].map(async (worker) => {
      if (worker?.pid && worker.exitCode === null && worker.signalCode === null) {
        const end = new Promise((resolve) => worker.once('exit', resolve))
        worker.kill()
        await end
      }
    }),
  )
  satellite = undefined
  secondWorker = undefined
}

let created = false,
  child,
  exited,
  timer,
  managed,
  health,
  github
async function start(env) {
  cookie = ''
  csrf = ''
  remoteEnv = env
  const portProbe = createServer()
  await new Promise((resolve) => portProbe.listen(0, '127.0.0.1', resolve))
  grpcPort = portProbe.address().port
  await new Promise((resolve) => portProbe.close(resolve))
  child = spawn(
    windows ? join(tools, 'jdk/bin/java.exe') : 'java',
    [
      '-jar',
      join(root, 'server/target/server-0.43.0.jar'),
      '--spring.datasource.url=jdbc:postgresql://127.0.0.1:55432/' + db,
      '--server.address=127.0.0.1',
      '--server.port=0',
      '--flowkernel.grpc-port=' + grpcPort,
      '--flowkernel.local-workers=true',
    ],
    { cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
  )
  exited = new Promise((resolve) => child.once('exit', resolve))
  child.stderr.resume()
  base = await new Promise((resolve, reject) => {
    let logs = ''
    timer = setTimeout(() => reject(Error('Server startup timed out')), 60000)
    child.once('error', reject)
    child.once('exit', () => reject(Error('Server exited early')))
    child.stdout.on('data', (chunk) => {
      logs = (logs + chunk).slice(-8192)
      const port = logs.match(/Tomcat started on port (\d+)/)?.[1]
      if (port && logs.includes('Started FlowKernel in '))
        resolve('http://127.0.0.1:' + port + '/api/')
    })
  })
  clearTimeout(timer)
  await request('builds/sources', 401)
  csrf = (await json('session')).csrf
  for (let i = 0; i < 20; i++) {
    const auth = await fetch(base + 'login', {
      method: 'POST',
      headers: { cookie, 'X-CSRF-TOKEN': csrf },
      body: new URLSearchParams({ username: 'admin', password: admin }),
      signal: AbortSignal.timeout(5000),
    })
    if (auth.status === 204) {
      for (const line of auth.headers.getSetCookie())
        if (line.startsWith('JSESSIONID=')) cookie = line.split(';')[0]
      break
    }
    assert.equal(auth.status, 401)
    await delay(250)
  }
  const session = await json('session')
  assert.equal(session.username, 'admin')
  csrf = session.csrf
}
async function stop() {
  await stopSatellite()
  clearTimeout(timer)
  if (child?.pid) {
    if (child.exitCode === null) {
      if (windows)
        execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
      else child.kill('SIGTERM')
    }
    await exited
  }
  child = undefined
}
try {
  for (const source of sources) {
    const dir = join(source.origin, source.module)
    await mkdir(dir, { recursive: true })
    git(source, 'init', '-q', '-b', source.branch)
    await writeFile(join(dir, 'go.mod'), 'module example.org/' + source.id + '\n\ngo 1.25\n')
    await writeFile(
      join(dir, 'main.go'),
      'package main\nfunc main(){ println("' + source.id + '") }\n',
    )
    await writeFile(
      join(dir, 'main_test.go'),
      'package main\nimport "testing"\nfunc TestBuild(t *testing.T){main()}\n',
    )
    git(source, 'add', '.')
    git(source, 'commit', '-qm', 'fixture')
  }
  for (const source of workflows) {
    await cp(join(root, 'examples/ci', source.id), source.origin, { recursive: true })
    if (source.id === 'dag') {
      const path = join(source.origin, '.flowkernel.yml')
      const digest = createHash('sha256').update(secret).digest('hex')
      const spec = (await readFile(path, 'utf8'))
        .replace(
          'run: mkdir results',
          [
            'secrets: [FK_TEST]',
            '    run: |',
            '      mkdir results',
            '      printf "%s\\n" "$FK_TEST"',
            '      test "$(printf %s "$FK_TEST" | sha256sum | cut -d " " -f 1)" = ' + digest,
          ].join('\n'),
        )
        .replace('run: python check.py unit', 'run: test -z "$FK_TEST" && python check.py unit')
      await writeFile(path, spec)
    }
    git(source, 'init', '-q', '-b', source.branch)
    git(source, 'add', '.')
    git(source, 'commit', '-qm', 'workflow')
  }
  await writeFile(
    config,
    JSON.stringify([...sources, ...workflows.map(({ artifact, ...entry }) => entry)]),
  )
  sql('CREATE DATABASE ' + db + ' TEMPLATE template0')
  created = true
  managed = await fixture(root, temp, git)
  const env = {
    ...process.env,
    ...managed.env,
    SPRING_DATASOURCE_PASSWORD: password,
    FLOWKERNEL_REPO: root,
    FLOWKERNEL_BUILD_TIMEOUTS: 'reports=420',
    FLOWKERNEL_BUILDS: join(temp, 'builds'),
    FLOWKERNEL_TIMEZONE: 'UTC',
    FLOWKERNEL_CACHE_DIR: join(temp, 'cache'),
    FLOWKERNEL_SOURCES: config,
    FLOWKERNEL_ADMIN_PASSWORD: admin,
    FLOWKERNEL_MASTER_KEY: randomBytes(32).toString('hex'),
    FLOWKERNEL_TOKEN: randomBytes(32).toString('hex'),
    FLOWKERNEL_WORKER: join(tools, windows ? 'worker.exe' : 'worker'),
    GOCACHE: join(tools, 'go-cache'),
    GOPATH: join(tools, 'gopath'),
    PATH: windows ? join(tools, 'go/bin') + ';' + process.env.PATH : process.env.PATH,
  }
  const remoteDir = process.env.FLOWKERNEL_REMOTE_FIXTURE
  const remote = (slot) =>
    remoteDir
      ? {
          host: '127.0.0.1',
          port: 19222,
          user: process.env.FLOWKERNEL_REMOTE_USER,
          slot,
          identity: join(remoteDir, slot + '.key'),
          knownHosts: join(remoteDir, 'known_hosts'),
        }
      : undefined
  const stage = join(temp, 'reports-stage')
  const production = join(temp, 'reports-production')
  let unhealthy = '',
    offline = false
  const notifications = []
  health = createServer(async (req, res) => {
    try {
      if (req.url === '/notify') {
        let data = ''
        for await (const chunk of req) data += chunk
        notifications.push(JSON.parse(data))
        return res.writeHead(204).end()
      }
      if (remoteDir && ['/production', '/staging'].includes(req.url)) {
        const port = req.url === '/production' ? 19192 : 19191
        const response = await fetch('http://127.0.0.1:' + port, {
          signal: AbortSignal.timeout(1500),
        })
        const digest = response.headers.get('X-FlowKernel-SHA256')
        return res
          .writeHead(offline || unhealthy === digest ? 503 : 200, {
            'X-FlowKernel-SHA256': digest,
          })
          .end()
      }
      const bytes = await readFile(req.url === '/production' ? production : stage)
      const digest = createHash('sha256').update(bytes).digest('hex')
      res
        .writeHead(offline || unhealthy === digest ? 503 : 200, { 'X-FlowKernel-SHA256': digest })
        .end()
    } catch {
      res.writeHead(404).end()
    }
  })
  await new Promise((resolve) => health.listen(0, '127.0.0.1', resolve))
  const check = 'http://127.0.0.1:' + health.address().port
  env.FLOWKERNEL_NOTIFICATIONS = join(temp, 'notifications.json')
  await writeFile(
    env.FLOWKERNEL_NOTIFICATIONS,
    JSON.stringify([{ source: 'reports', channel: 'slack', url: check + '/notify' }]),
  )
  env.FLOWKERNEL_DEPLOY_TARGETS = join(temp, 'targets.json')
  await writeFile(
    env.FLOWKERNEL_DEPLOY_TARGETS,
    JSON.stringify([
      {
        source: 'reports',
        environment: 'staging',
        file: stage,
        health: check + '/staging',
        remote: remote('staging'),
      },
      {
        source: 'reports',
        environment: 'production',
        file: production,
        remote: remote('production'),
        health: check + '/production',
      },
      {
        source: 'private',
        environment: 'development',
        file: join(temp, 'private-dev'),
        health: check + '/dev',
      },
      {
        source: 'ledger',
        environment: 'development',
        file: join(temp, 'ledger-dev'),
        health: check + '/dev',
      },
    ]),
  )
  github = await githubFixture(
    temp,
    () => base,
    json,
    platform,
    stopSatellite,
    () => startSatellite(workerToken),
  )
  env.FLOWKERNEL_GITHUB_HOOKS = github.config
  env.FLOWKERNEL_REMOTE_WORKERS = join(temp, 'workers.json')
  await writeFile(
    env.FLOWKERNEL_REMOTE_WORKERS,
    JSON.stringify([
      {
        name: 'satellite',
        requireTls: true,
        platform,
        tokenSha256: createHash('sha256').update(workerToken).digest('hex'),
        sources: ['reports', 'dag', 'private'],
      },
      {
        name: 'wing',
        platform,
        tokenSha256: createHash('sha256').update(secondToken).digest('hex'),
        sources: ['dag'],
      },
    ]),
  )
  delete env.FLOWKERNEL_WEBHOOK_SECRET
  transport = await transportFixture(temp, env, platform, workerToken, secondToken)
  await start(env)
  await transport.verify(grpcPort)
  if (process.env.FLOWKERNEL_TEST_BROWSER === '1') {
    const { verifyDiscovery } = await import('../frontend/check-discovery.mjs')
    await verifyDiscovery(base.slice(0, -4), admin, managed.env.FLOWKERNEL_GIT_HOSTS)
  }
  const list = await json('builds/sources')
  assert.equal(list.find((s) => s.id === 'reports').timeoutSeconds, 420)
  assert.equal(list.find((s) => s.id === 'ledger').timeoutSeconds, 180)
  assert.deepEqual(
    list.map((item) => item.id),
    ['flowkernel', 'ledger', 'reports', ...workflows.map((w) => w.id)],
  )
  assert.ok(list.every((item) => !('origin' in item)))
  const stale = (await json('builds/source?source=ledger')).revision
  for (const { id: source } of [...sources, ...workflows]) {
    const { revision } = await json('builds/source?source=' + source)
    assert.deepEqual(await json('builds/preflight', 200, { source, revision }), {
      revision,
      status: 'FOUND',
    })
  }
  await request('builds/preflight', 400, { source: 'ledger', revision: 'main' })
  git(sources[0], 'commit', '--allow-empty', '-qm', 'advance branch')
  await request('builds/preflight', 409, { source: 'ledger', revision: stale })
  await request('builds', 409, { source: 'ledger', revision: stale })
  await request('builds', 404, { source: 'unknown', revision: stale })
  assert.deepEqual(await json('builds'), [])
  assert.deepEqual(list.find((s) => s.id === 'reports').targets, [{ name: 'satellite', platform }])
  assert.deepEqual(list.find((s) => s.id === 'ledger').targets, [])
  await request('builds', 400, { source: 'ledger', revision: stale, worker: 'satellite' })
  await request('builds', 400, { source: 'reports', revision: stale, worker: 'unknown' })
  for (const options of [
    { platform: 'unknown/os' },
    { worker: 'satellite', platform },
    { worker: 'satellite', retryOnDisconnect: true },
    { retryOnDisconnect: true },
  ])
    await request('builds', 400, { source: 'reports', revision: stale, ...options })
  await request('builds', 400, { source: 'ledger', revision: stale, platform })
  startSatellite(randomBytes(32).toString('hex'))
  const results = await Promise.all(sources.map(build))
  console.log('Verified remote identity, project routing, snapshot transfer and artifact upload.')
  assert.notEqual(results[0], results[1])
  const [allowed] = await json('builds?source=reports')
  const [restricted] = await json('builds?source=ledger')
  for (let n = 0; n < 60 && !notifications.length; n++) await delay(100)
  assert.deepEqual(notifications, [
    {
      text:
        'FlowKernel | reports #' +
        allowed.run_id +
        ' | SUCCEEDED | ' +
        allowed.revision.slice(0, 12),
    },
  ])
  console.log('Verified project-scoped build notification through a loopback receiver.')
  const passwordForReader = randomBytes(24).toString('hex')
  await request('admin/users', 201, {
    username: 'reviewer',
    role: 'OPERATOR',
    password: passwordForReader,
  })
  await request('admin/projects/reports/reviewer', 204, { role: 'VIEWER' })
  const adminCookie = cookie,
    adminToken = csrf
  cookie = ''
  csrf = (await json('session')).csrf
  await request(
    'login',
    204,
    new URLSearchParams({ username: 'reviewer', password: passwordForReader }),
  )
  csrf = (await json('session')).csrf
  assert.deepEqual(
    (await json('builds/sources')).map((s) => [s.id, s.writable]),
    [['reports', false]],
  )
  assert.deepEqual(
    (await json('builds')).map((b) => b.run_id),
    [allowed.run_id],
  )
  assert.deepEqual(
    (await json('runs')).map((r) => r.id),
    [allowed.run_id],
  )
  const file = await request('builds/' + allowed.run_id + '/artifact')
  assert.equal(
    createHash('sha256')
      .update(Buffer.from(await file.arrayBuffer()))
      .digest('hex'),
    allowed.sha256,
  )
  await request('admin/workers/satellite/drain', 403, {})
  assert.ok(
    (await json('workers')).every(
      (w) =>
        w.heap_bytes === null &&
        w.goroutines === null &&
        w.go_max_procs === null &&
        w.go_installed === null &&
        w.docker_reachable === null &&
        w.cache_configured === null,
    ),
  )
  await request('builds/preflight', 403, { source: 'reports', revision: allowed.revision })
  await request('builds/preflight', 404, { source: 'ledger', revision: restricted.revision })
  await request('builds', 403, { source: 'reports', revision: allowed.revision })
  for (const suffix of ['artifact', 'events', 'steps'])
    await request('builds/' + restricted.run_id + '/' + suffix, 404)
  await request('runs/' + restricted.run_id, 404)
  await request('builds/source?source=ledger', 404)
  await request('builds', 404, { source: 'ledger', revision: restricted.revision })
  await request('builds/github/events?source=ledger', 404)
  await request('deployments?source=ledger', 404)
  await request('deployments', 403, {
    run: allowed.run_id,
    environment: 'staging',
    sha256: allowed.sha256,
  })
  await request('admin/deployments/1', 403, { action: 'approve', sha256: allowed.sha256 })
  await request('admin/sources', 403)
  await request('admin/sources', 403, {})
  await request('admin/secrets', 403)
  await request('admin/secrets/dag/FK_TEST', 403, { value: secret })
  cookie = adminCookie
  csrf = adminToken
  const propose = (row, environment = 'staging', status = 201) =>
    json('deployments', status, { run: row.run_id, environment, sha256: row.sha256 })
  const decide = (id, row, action = 'approve') =>
    json('admin/deployments/' + id, 200, { action, sha256: row.sha256 })
  const prod = await propose(allowed, 'production')
  await request('admin/deployments/' + prod.id, 403, { action: 'approve', sha256: allowed.sha256 })
  assert.equal((await decide(prod.id, allowed, 'reject')).status, 'REJECTED')
  await request('admin/projects/reports/reviewer', 204, { role: 'OPERATOR' })
  cookie = ''
  csrf = (await json('session')).csrf
  await request(
    'login',
    204,
    new URLSearchParams({ username: 'reviewer', password: passwordForReader }),
  )
  csrf = (await json('session')).csrf
  const approvedProd = await propose(allowed, 'production')
  await request('admin/deployments/' + approvedProd.id, 403, {
    action: 'approve',
    sha256: allowed.sha256,
  })
  cookie = adminCookie
  csrf = adminToken
  assert.equal((await decide(approvedProd.id, allowed)).status, 'SUCCEEDED')
  const broken = await propose(restricted, 'development')
  assert.equal((await decide(broken.id, restricted)).detail, 'PRECHECK_FAILED')
  const first = await propose(allowed)
  await request('deployments', 409, {
    run: allowed.run_id,
    environment: 'staging',
    sha256: allowed.sha256,
  })
  await request('admin/deployments/' + first.id, 409, { action: 'approve', sha256: '0'.repeat(64) })
  assert.equal((await decide(first.id, allowed)).status, 'SUCCEEDED')
  await request('admin/deployments/' + first.id, 409, { action: 'approve', sha256: allowed.sha256 })
  const installed = await readFile(stage)
  assert.deepEqual(await readFile(production), installed)
  assert.equal(createHash('sha256').update(installed).digest('hex'), allowed.sha256)
  await writeFile(
    join(sources[1].origin, sources[1].module, 'main.go'),
    'package main\nfunc main(){println("update")}\n',
  )
  git(sources[1], 'commit', '-qam', 'new release')
  const newBuild = await json('builds', 202, {
    source: 'reports',
    revision: git(sources[1], 'rev-parse', 'HEAD'),
  })
  assert.match(
    await (await request('builds/' + newBuild.id + '/events')).text(),
    /^data: ?SUCCEEDED$/m,
  )
  const [next] = await json('builds?source=reports')
  assert.notEqual(allowed.sha256, next.sha256)
  unhealthy = next.sha256
  const bad = await propose(next)
  assert.equal((await decide(bad.id, next)).status, 'ROLLED_BACK')
  assert.deepEqual(await readFile(stage), installed)
  const another = await propose(next)
  offline = true
  assert.equal((await decide(another.id, next)).status, 'ROLLBACK_FAILED')
  offline = false
  assert.equal((await decide(another.id, next, 'retry')).status, 'ROLLED_BACK')
  assert.deepEqual(await readFile(stage), installed)
  if (remoteDir) {
    for (const slot of ['production', 'staging'])
      assert.deepEqual(await readFile(join(remoteDir, slot, 'release')), installed)
    console.log('Verified SSH publication to Docker and Compose, rollback and recovery retry.')
  }
  const history = await json('deployments?source=reports')
  assert.equal(history.items[0].previous_id, first.id)
  assert.equal(history.items[0].decided_by, 'admin')
  assert.ok((await json('admin/audit')).some((a) => a.action === 'DEPLOY ROLLED_BACK'))
  console.log(
    'Verified deployment approval, digest rejection, health checks, automatic rollback and recovery retry.',
  )
  const old = restricted.run_id
  assert.match(db, /^fk_sources_[0-9a-f]+$/)
  assert.ok(Number.isSafeInteger(old))
  sql("UPDATE flowkernel.job_run SET finished_at=now()-interval '90 days' WHERE id=" + old, db)
  const replacement = await json('builds', 202, { source: 'ledger', revision: restricted.revision })
  const finished = await (await request('builds/' + replacement.id + '/events')).text()
  assert.match(finished, /^data: ?SUCCEEDED$/m)
  const retention = 'admin/retention/ledger'
  const defaults = await json(retention)
  assert.equal(defaults.enabled, false)
  const policy = { ...defaults, keepLast: 1, logDays: 30, artifactDays: 14 }
  const preview = await json(retention + '/preview', 200, policy)
  assert.deepEqual(
    preview.items.map((i) => [i.id, i.log, i.artifact]),
    [[old, true, true]],
  )
  assert.ok(preview.bytes > restricted.artifact_size)
  assert.ok((await readFile(join(temp, 'builds', String(old), 'build.log'))).length > 0)
  const saved = await json(retention + '/save', 200, { policy, token: preview.token })
  await request(retention + '/run', 409, { token: preview.token })
  const approved = await json(retention + '/preview', 200, saved)
  const result = await json(retention + '/run', 200, { token: approved.token })
  assert.deepEqual(result, { runs: 1, pending: 0, deletedBytes: preview.bytes })
  await request('builds/' + old + '/artifact', 410)
  await request('builds/' + old + '/events', 410)
  await request('builds/' + old + '/steps', 200)
  const [fresh, expired] = await json('builds?source=ledger')
  assert.equal(expired.sha256, restricted.sha256)
  assert.ok(expired.log_expired_at && expired.artifact_expired_at)
  assert.equal(fresh.artifact_expired_at, null)
  assert.equal((await json(retention + '/preview', 200, saved)).items.length, 0)
  console.log(
    'Verified retention preview, stale confirmation, expiry and preserved build metadata.',
  )
  console.log(
    'Verified project grants across history, logs, steps, checkout and verified downloads.',
  )
  await request('admin/secrets/flowkernel/FK_TEST', 400, { value: secret })
  if (docker) {
    await request('admin/secrets/dag/FK_TEST', 204, { value: secret })
    const metadata = await json('admin/secrets')
    assert.deepEqual(Object.keys(metadata[0]).sort(), ['name', 'source_id', 'updated_at'])
    assert.ok(!JSON.stringify(await json('admin/audit')).includes(secret))
  }
  for (const source of workflows) await build(source)
  if (docker) {
    if (process.env.FLOWKERNEL_TEST_BROWSER === '1') {
      const { verifyDockerGraph } = await import('../frontend/check-graph.mjs')
      await verifyDockerGraph(base.slice(0, -4), admin)
    }
    const source = workflows.find((s) => s.id === 'dag')
    const file = join(source.origin, '.flowkernel.yml')
    await writeFile(
      file,
      (await readFile(file, 'utf8'))
        .replace('mkdir results', 'mkdir results\n      printf %s "$FK_TEST" > leak.bin')
        .replace('artifact: report.txt', 'artifact: leak.bin'),
    )
    git(source, 'commit', '-am', 'unsafe output', '-q')
    const revision = (await json('builds/source?source=dag')).revision
    for (const failure of ['collect artifact', 'requested project secret unavailable']) {
      const { id } = await json('builds', 202, { source: 'dag', revision })
      const events = await (await request('builds/' + id + '/events')).text()
      assert.match(events, /^data: ?FAILED$/m)
      const [row] = await json('builds?source=dag')
      assert.ok(row.output.includes(failure) && !row.output.includes(secret))
      await request('builds/' + id + '/artifact', 404)
      if (failure === 'collect artifact') await request('admin/secrets/dag/FK_TEST/remove', 204, {})
    }
    console.log('Verified Docker secret delivery, redaction, artifact rejection and removal.')
  }
  await github.push(sources[1], git)
  // Recreate the crash window between atomic publish and the health verdict.
  const interrupted = await propose(next)
  assert.ok([first.id, interrupted.id].every(Number.isSafeInteger))
  await managed.verify(
    request,
    json,
    docker,
    async () => {
      await stop()
      sql(
        "UPDATE flowkernel.deployment SET status='DEPLOYING',previous_id=" +
          first.id +
          ' WHERE id=' +
          interrupted.id,
        db,
      )
      await writeFile(join(temp, '.flowkernel-' + interrupted.id + '.previous'), installed)
      await writeFile(
        stage,
        await readFile(join(temp, 'builds', String(next.run_id), 'flowkernel-worker-linux-arm64')),
      )
      await start(env)
      startSatellite(workerToken)
      assert.equal((await json('deployments?source=reports')).items[0].status, 'ROLLED_BACK')
      assert.deepEqual(await readFile(stage), installed)
      console.log(
        'Verified independent production approval and restart recovery after interrupted publication.',
      )
    },
    github,
  )
  assert.deepEqual(await json('builds?source=flowkernel'), [])
  await stopSatellite()
  // A pool build must stay queued while the worker is offline, then run on reconnect.
  const revision = (await json('builds/source?source=reports')).revision
  const pooled = await json('builds', 202, {
    source: 'reports',
    revision,
    platform,
    retryOnDisconnect: true,
  })
  await delay(900)
  const [waiting] = await json('builds?source=reports')
  assert.equal(waiting.run_id, pooled.id)
  assert.equal(waiting.status, 'QUEUED')
  assert.equal(waiting.retry_on_disconnect, true)
  startSatellite(workerToken)
  const events = await (await request('builds/' + pooled.id + '/events')).text()
  assert.match(events, /^data: ?SUCCEEDED$/m)
  const [completed] = await json('builds?source=reports')
  assert.equal(completed.worker_name, 'satellite')
  assert.equal(completed.target_platform, platform)
  assert.equal(completed.target_worker, null)
  const data = await (await request('builds/' + pooled.id + '/artifact')).arrayBuffer()
  assert.equal(createHash('sha256').update(Buffer.from(data)).digest('hex'), completed.sha256)
  console.log('Verified platform routing, reconnect and pooled artifact delivery.')
  if (docker) {
    const { verifyTransfers } = await import('./verify-transfers.mjs')
    const transferRevision = await verifyTransfers({
      source: workflows.find((s) => s.id === 'dag'),
      git,
      json,
      request,
      platform,
      port: transport.port,
      storage: env.FLOWKERNEL_BUILDS,
      start: (port) => startSatellite(workerToken, port),
      startPool: () => {
        startSatellite(workerToken)
        secondWorker = launchWorker('wing', secondToken, grpcPort)
      },
      stop: stopSatellite,
    })
    const options = {
      port: Number(new URL(base).port),
      username: 'admin',
      password: admin,
      source: 'dag',
      revision: transferRevision,
      platform,
      workers: ['satellite', 'wing'],
      rounds: process.env.FLOWKERNEL_EXTENDED_TRANSFERS === '1' ? 8 : 3,
    }
    if (process.platform === 'linux') {
      const { attachStatus } = await import('./soak-monitor.mjs')
      const samples = [satellite, secondWorker].map((child, i) =>
        JSON.parse(
          execFileSync(
            'python3',
            [join(root, 'scripts/soak-probe.py'), String(child.pid), options.workers[i]],
            { encoding: 'utf8' },
          ),
        ),
      )
      const hosts = attachStatus(samples, await json('workers'), platform)
      assert.equal(hosts[0].boot, hosts[1].boot)
      assert.notEqual(hosts[0].process, hosts[1].process)
      assert.ok(hosts.every((host) => host.online && !host.draining && host.rssKiB > 0))
      console.log('Verified the local soak baseline against two live worker processes.')
    }
    if (process.env.FLOWKERNEL_ARM64_ENDURANCE === '1') {
      const { endurance } = await import('./arm64-endurance.mjs')
      await endurance({
        options,
        request,
        directory: env.FLOWKERNEL_BUILDS,
        processes: [child, satellite, secondWorker],
      })
    } else if (process.platform === 'linux') {
      const { verifyLatency, benchmarkUploads } = await import('./delay-transfers.mjs')
      const previous = process.env.FLOWKERNEL_PREVIOUS_WORKER
      const verify = previous ? benchmarkUploads : verifyLatency
      await verify({
        previous,
        options,
        directory: env.FLOWKERNEL_BUILDS,
        processes: () => [child, satellite, secondWorker],
        ports: [transport.port, grpcPort],
        start: (tlsPort, localPort, binary) => {
          satellite = launchWorker('satellite', workerToken, tlsPort, binary)
          secondWorker = launchWorker('wing', secondToken, localPort, binary)
        },
        stop: stopSatellite,
      })
    } else {
      const { runTransfers } = await import('./run-transfers.mjs')
      console.log('TRANSFER_BASELINE', JSON.stringify(await runTransfers(options)))
    }
  }
  await request('admin/workers/missing/drain', 404, {})
  await request('admin/workers/satellite/drain', 204, {})
  const drained = (await json('workers')).find((w) => w.name === 'satellite')
  assert.ok(
    drained.draining &&
      drained.heap_bytes > 0 &&
      drained.go_max_procs > 0 &&
      drained.goroutines > 0 &&
      drained.go_installed === true &&
      typeof drained.cache_configured === 'boolean' &&
      typeof drained.docker_reachable === 'boolean',
  )
  // Roll back the same identity to the original loopback endpoint after draining.
  await stop()
  const registry = JSON.parse(await readFile(env.FLOWKERNEL_REMOTE_WORKERS, 'utf8'))
  delete registry.find((entry) => entry.name === 'satellite').requireTls
  await writeFile(env.FLOWKERNEL_REMOTE_WORKERS, JSON.stringify(registry))
  delete env.FLOWKERNEL_MTLS_DIR
  transport = undefined
  await start(env)
  startSatellite(workerToken, grpcPort)
  const rollback = await json('builds', 202, { source: 'reports', revision, worker: 'satellite' })
  await delay(1500)
  const stillDrained = (await json('workers')).find((w) => w.name === 'satellite')
  assert.ok(stillDrained.online && stillDrained.draining)
  assert.equal((await json('builds?source=reports'))[0].status, 'QUEUED')
  await request('admin/workers/satellite/resume', 204, {})
  assert.ok(
    (await json('admin/audit')).some(
      (a) => a.action === 'POST /api/admin/workers/satellite/resume' && a.response_code === 204,
    ),
  )
  console.log(
    'Verified operator denial, admin-only stats, persistent drain, queued work and audited resume.',
  )
  assert.match(
    await (await request('builds/' + rollback.id + '/events')).text(),
    /^data: ?SUCCEEDED$/m,
  )
  assert.equal((await json('builds?source=reports'))[0].worker_name, 'satellite')
  console.log('Verified explicit rollback of the same worker to loopback after controller restart.')
  if (process.env.FLOWKERNEL_TEST_BROWSER === '1') {
    const { verifyOnboarding } = await import('../frontend/check-discovery.mjs')
    await verifyOnboarding(base.slice(0, -4), admin, managed.env.FLOWKERNEL_GIT_HOSTS)
    assert.deepEqual(await json('builds?source=welcome'), [])
  }
  if (process.env.FLOWKERNEL_TEST_RECOVERY === '1') {
    await stop()
    execFileSync(process.execPath, [join(root, 'scripts/recovery.mjs'), 'verify'], {
      env: {
        ...process.env,
        FLOWKERNEL_RECOVERY_FIXTURE: db,
        FLOWKERNEL_RECOVERY_DATA: temp,
        FLOWKERNEL_RECOVERY_PASSWORD: admin,
        FLOWKERNEL_MASTER_KEY: env.FLOWKERNEL_MASTER_KEY,
      },
      stdio: 'inherit',
      timeout: 240000,
    })
  }
  console.log(
    'Verified independent builds, stale and unknown source rejection, and filtered history.',
  )
} finally {
  github?.close()
  health?.close()
  managed?.close()
  await stop()
  try {
    if (created) sql('DROP DATABASE ' + db + ' WITH (FORCE)')
  } finally {
    await rm(temp, { recursive: true, force: true, maxRetries: 4, retryDelay: 500 })
  }
}
