// Back up only the local application schema and its completed build files.
// The drill never restores over an existing database or existing file tree.
import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { createReadStream, openSync, closeSync } from 'node:fs'
import { readFile, writeFile, mkdir, copyFile, stat, rename, rm, mkdtemp } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const root = fileURLToPath(new URL('../', import.meta.url))
const windows = process.platform === 'win32'
const testDB = process.env.FLOWKERNEL_RECOVERY_FIXTURE
if (testDB) assert(/^fk_sources_[a-f0-9]{20}$/.test(testDB))
const sourceDB = testDB || 'postgres'
const data = testDB ? process.env.FLOWKERNEL_RECOVERY_DATA : join(root, '.data')
const dir = join(data, 'backups')
const env = {
  ...process.env,
  PGHOST: '127.0.0.1',
  PGPORT: '55432',
  PGUSER: 'flowkernel',
  PGPASSWORD: (await readFile(join(root, '.data', 'password'), 'utf8')).trim(),
  PGCLIENTENCODING: 'UTF8',
}
const tables = [
  'audit_event',
  'ci_build',
  'flyway_schema_history',
  'job',
  'job_run',
  'job_schedule',
  'operator_account',
  'pipeline_run',
  'worker_node',
]
function pg(command, args) {
  // Match the server's PostgreSQL major version on hosted runners.
  const container = process.env.FLOWKERNEL_PG_CONTAINER
  if (testDB && container && command !== 'psql') {
    assert(/^[0-9a-f]{12,64}$/.test(container))
    const dump = command === 'pg_dump'
    const path = dump ? args.splice(args.indexOf('-f'), 2)[1] : args.pop()
    const file = openSync(path, dump ? 'wx' : 'r')
    try {
      execFileSync(
        'docker',
        ['exec', '-i', container, command, '-U', 'flowkernel', '-w', ...args],
        {
          stdio: dump ? ['ignore', file, 'inherit'] : [file, 'ignore', 'inherit'],
          timeout: 180000,
        },
      )
    } finally {
      closeSync(file)
    }
    return
  }
  return execFileSync(
    windows ? join(root, '.tools', 'pgcli', command + '.exe') : command,
    ['-w', ...args],
    {
      env,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      timeout: 180000,
    },
  )
}
const sql = (db, statement) =>
  pg('psql', ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-d', db, '-c', statement]).trim()
const source = (statement) => sql(sourceDB, statement)
async function digest(file) {
  const hash = createHash('sha256')
  for await (const part of createReadStream(file)) hash.update(part)
  return hash.digest('hex')
}
function fingerprint(db) {
  const names = [...tables]
  if (sql(db, "SELECT to_regclass('flowkernel.project_grant') IS NOT NULL") === 't')
    names.push('project_grant')
  if (sql(db, "SELECT to_regclass('flowkernel.project_secret') IS NOT NULL") === 't')
    names.push('project_secret')
  if (sql(db, "SELECT to_regclass('flowkernel.build_retention') IS NOT NULL") === 't')
    names.push('build_retention')
  if (sql(db, "SELECT to_regclass('flowkernel.managed_source') IS NOT NULL") === 't')
    names.push('managed_source')
  if (sql(db, "SELECT to_regclass('flowkernel.deployment') IS NOT NULL") === 't')
    names.push('deployment')
  if (sql(db, "SELECT to_regclass('flowkernel.github_delivery') IS NOT NULL") === 't')
    names.push('github_delivery')
  if (sql(db, "SELECT to_regclass('flowkernel.build_notification') IS NOT NULL") === 't')
    names.push('build_notification', 'notification_target')
  return Object.fromEntries(
    names.map((name) => {
      // Worker heartbeats continue while taking an online backup.
      const col =
        name === 'worker_node'
          ? "to_jsonb(t)-'last_seen'-'go_max_procs'-'heap_bytes'-'goroutines'-'go_installed'-'docker_reachable'-'cache_configured'"
          : 'to_jsonb(t)'
      const rows = sql(db, `SELECT md5((${col})::text) FROM flowkernel.${name} t ORDER BY 1`)
      return [
        name,
        {
          count: rows ? rows.split(/\r?\n/).length : 0,
          digest: createHash('sha256').update(rows).digest('hex'),
        },
      ]
    }),
  )
}
function artifacts(db) {
  return JSON.parse(
    sql(
      db,
      `SELECT coalesce(json_agg(json_build_object('id',run_id,
    'logExpired',to_jsonb(b)->>'log_expired_at' IS NOT NULL,
    'hash',CASE WHEN to_jsonb(b)->>'artifact_expired_at' IS NULL THEN sha256 END,'size',artifact_size,
    'file',CASE WHEN to_jsonb(b)->>'artifact_name' IS NULL THEN 'flowkernel-worker-linux-arm64' ELSE 'artifact.bin' END)
    ORDER BY run_id),'[]'::json) FROM flowkernel.ci_build b`,
    ),
  )
}
async function backup() {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const key =
    new Date().toISOString().replaceAll(/[-:.]/g, '') + '-' + randomBytes(3).toString('hex')
  const stage = join(dir, '.staging-' + key)
  await mkdir(stage, { mode: 0o700 })
  try {
    const before = fingerprint(sourceDB)
    assert.equal(
      source("SELECT count(*) FROM flowkernel.job_run WHERE status='RUNNING'"),
      '0',
      'Retry after active jobs finish',
    )
    pg('pg_dump', [
      '-Fc',
      '-n',
      'flowkernel',
      '--no-acl',
      '-f',
      join(stage, 'database.dump'),
      '-d',
      sourceDB,
    ])
    const files = ['database.dump']
    for (const { id, hash, size, logExpired, file: artifact } of artifacts(sourceDB)) {
      assert(Number.isSafeInteger(id))
      const path = 'builds/' + id
      await mkdir(join(stage, path), { recursive: true })
      for (const file of ['build.log', 'steps.json', artifact]) {
        const relative = path + '/' + file
        const origin = join(data, relative)
        if (file === artifact && !hash) continue
        if (file === 'build.log' && logExpired) continue
        if (file === 'steps.json' && !(await stat(origin).catch(() => null))) continue
        if (file === 'build.log' && !hash && !(await stat(origin).catch(() => null))) continue
        const dest = join(stage, relative)
        await copyFile(origin, dest)
        if (file === artifact) {
          assert.equal((await stat(dest)).size, size)
          assert.equal(await digest(dest), hash)
        }
        files.push(relative)
      }
    }
    assert.deepEqual(
      fingerprint(sourceDB),
      before,
      'Database changed during backup. Retry when idle.',
    )
    const checksums = {}
    for (const relative of files) checksums[relative] = await digest(join(stage, relative))
    await writeFile(
      join(stage, 'manifest.json'),
      JSON.stringify({ format: 1, createdAt: new Date(), tables: before, checksums }, null, 2),
    )
    await rename(stage, join(dir, key))
    console.log('Created private backup', key)
    return key
  } catch (e) {
    await rm(stage, { recursive: true, force: true })
    throw e
  }
}
async function smoke(db, temp, restored, binary) {
  const child = spawn(
    windows ? join(root, '.tools/jdk/bin/java.exe') : 'java',
    [
      '-jar',
      join(root, 'server/target/server-0.34.0.jar'),
      '--server.port=0',
      '--server.address=127.0.0.1',
      '--flowkernel.dispatch=false',
      '--flowkernel.local-workers=false',
      '--spring.datasource.url=jdbc:postgresql://127.0.0.1:55432/' + db,
    ],
    {
      cwd: root,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: {
        ...env,
        FLOWKERNEL_GITHUB_HOOKS: '',
        FLOWKERNEL_NOTIFICATIONS: '',
        FLOWKERNEL_REMOTE_WORKERS: '',
        FLOWKERNEL_MTLS_DIR: '',
        FLOWKERNEL_DEPLOY_TARGETS: '',
        FLOWKERNEL_SOURCES: '',
        SPRING_DATASOURCE_PASSWORD: env.PGPASSWORD,
        FLOWKERNEL_REPO: root,
        FLOWKERNEL_BUILDS: join(temp, 'builds'),
      },
    },
  )
  const stopped = new Promise((resolve) => child.once('close', resolve))
  let timer
  try {
    const port = await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(Error('Restore server startup timeout')), 60000)
      child.once('error', reject)
      child.once('exit', (code) => reject(Error('Restore server exited: ' + code)))
      let out = ''
      child.stdout.on('data', (chunk) => {
        out = (out + chunk).slice(-8192)
        const match = out.match(/Tomcat started on port (\d+)/)
        if (match) resolve(match[1])
      })
    })
    let cookie = '',
      csrf = ''
    async function request(path, options = {}) {
      const res = await fetch('http://127.0.0.1:' + port + '/api/' + path, {
        signal: AbortSignal.timeout(15000),
        redirect: 'error',
        ...options,
        headers: { cookie, 'X-CSRF-TOKEN': csrf },
      })
      for (const line of res.headers.getSetCookie())
        if (line.startsWith('JSESSIONID=')) cookie = line.split(';')[0]
      return res
    }
    assert.equal((await request('runs')).status, 401)
    csrf = (await (await request('session')).json()).csrf
    const password =
      process.env.FLOWKERNEL_RECOVERY_PASSWORD ||
      (await readFile(join(data, 'admin-password.txt'), 'utf8')).trim()
    assert.equal(
      (
        await request('login', {
          method: 'POST',
          body: new URLSearchParams({ username: 'admin', password }),
        })
      ).status,
      204,
    )
    assert.equal(
      (await (await request('runs')).json()).length,
      Math.min(100, restored.job_run.count),
    )
    assert.equal(
      (await (await request('admin/users')).json()).length,
      restored.operator_account.count,
    )
    const catalog = await (await request('admin/sources')).json()
    assert.equal(catalog.items.length, restored.managed_source?.count ?? 0)
    if (binary) {
      const response = await request('builds/' + binary.id + '/artifact')
      assert.equal(response.status, 200)
      assert.equal(
        createHash('sha256')
          .update(Buffer.from(await response.arrayBuffer()))
          .digest('hex'),
        binary.hash,
      )
    }
    console.log(
      'Restored API verified: anonymous denial, login, history, accounts, artifact ID',
      binary?.id ?? 'none',
    )
  } finally {
    clearTimeout(timer)
    child.kill()
    await stopped
  }
}
async function drill(key) {
  assert(/^[0-9]{8}T[0-9]{9}Z-[a-f0-9]{6}$/.test(key), 'Invalid backup ID')
  const from = join(dir, key)
  const manifest = JSON.parse(await readFile(join(from, 'manifest.json'), 'utf8'))
  assert.equal(manifest.format, 1)
  assert(manifest.checksums['database.dump'])
  const paths = Object.keys(manifest.checksums)
  for (const p of paths) {
    assert(
      /^(database\.dump|builds\/[0-9]+\/(build\.log|steps\.json|artifact\.bin|flowkernel-worker-linux-arm64))$/.test(
        p,
      ),
    )
    assert.equal(
      await digest(join(from, p)),
      manifest.checksums[p],
      'Backup checksum mismatch: ' + p,
    )
  }
  const db = 'fk_restore_' + randomBytes(12).toString('hex')
  const temp = await mkdtemp(join(data, 'verify-'))
  let created = false
  try {
    source('CREATE DATABASE ' + db + ' TEMPLATE template0')
    created = true
    pg('pg_restore', [
      '--exit-on-error',
      '--single-transaction',
      '--no-owner',
      '--no-acl',
      '-d',
      db,
      join(from, 'database.dump'),
    ])
    const restored = fingerprint(db)
    assert.deepEqual(restored, manifest.tables, 'Restored content differs')
    for (const path of paths.filter((p) => p.startsWith('builds/'))) {
      const dest = join(temp, path)
      await mkdir(resolve(dest, '..'), { recursive: true })
      await copyFile(join(from, path), dest)
      assert.equal(await digest(dest), manifest.checksums[path])
    }
    const binaries = artifacts(db).filter((row) => row.hash)
    for (const { id, hash, size, file } of binaries) {
      const binary = join(temp, 'builds', String(id), file)
      assert.equal((await stat(binary)).size, size)
      assert.equal(await digest(binary), hash)
    }
    if (testDB) assert(binaries.length > 0, 'Recovery CI requires an artifact')
    await smoke(db, temp, restored, binaries.at(-1))
    const next = sql(db, `INSERT INTO flowkernel.job_run(job) VALUES ('inventory') RETURNING id`)
    assert(Number(next) > 0)
    console.log(
      'Restore verified',
      JSON.stringify({
        tables: Object.fromEntries(Object.keys(restored).map((k) => [k, restored[k].count])),
        binaries: binaries.length,
        checksums: paths.length,
        identityInsert: true,
      }),
    )
  } finally {
    if (created) source('DROP DATABASE ' + db)
    await rm(temp, { recursive: true, force: true })
  }
}
const [mode = 'verify', key] = process.argv.slice(2)
if (mode === 'backup') await backup()
else if (mode === 'verify') await drill(key || (await backup()))
else throw Error('Use backup or verify [backup-id]')
