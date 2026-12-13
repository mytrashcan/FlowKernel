// Exercise a running local FlowKernel and verify a real build.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))

let cookie = '',
  csrf = ''
async function access(path, options = {}) {
  const response = await fetch('http://127.0.0.1:8787/api/' + path, {
    signal: AbortSignal.timeout(210000),
    ...options,
    headers: {
      ...options.headers,
      ...(cookie ? { cookie } : {}),
      ...(csrf ? { 'X-CSRF-TOKEN': csrf } : {}),
    },
  })
  for (const line of response.headers.getSetCookie()) {
    if (line.startsWith('JSESSIONID=')) cookie = line.split(';')[0]
  }
  return response
}
csrf = (await (await access('session')).json()).csrf
const username = process.env.FLOWKERNEL_CI_USER || 'admin'
const password =
  process.env.FLOWKERNEL_CI_PASSWORD ||
  (await readFile(new URL('../.data/admin-password.txt', import.meta.url), 'utf8')).trim()
const login = await access('login', {
  method: 'POST',
  body: new URLSearchParams({ username, password }),
})
assert.equal(login.status, 204, 'CI authentication failed')
csrf = (await (await access('session')).json()).csrf
async function request(path = '', options = {}) {
  const res = await access('builds' + path, options)
  assert.ok(res.ok, path + ' HTTP ' + res.status)
  return res
}
const { revision } = await (await request('/source')).json()
assert.equal(
  revision,
  execFileSync('git', ['rev-parse', 'refs/heads/main'], { cwd: root, encoding: 'utf8' }).trim(),
)
const { id } = await (
  await request('', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ revision }),
  })
).json()
const chunks = []
let ended = false,
  bytes = 0,
  offset = 0
const stream = await request('/' + id + '/events')
for (const line of (await stream.text()).split(/\r?\n/)) {
  if (line.startsWith('id:')) offset = Number(line.slice(3))
  if (/^data: ?SUCCEEDED$/.test(line)) {
    ended = true
    break
  }
  if (!line.startsWith('data:')) continue
  const chunk = Buffer.from(line.slice(5), 'base64')
  chunks.push(chunk)
  bytes += chunk.length
  assert.equal(bytes, offset)
}
assert.ok(ended, 'Missing success event')
const log = await readFile(new URL('../.data/builds/' + id + '/build.log', import.meta.url))
assert.deepEqual(Buffer.concat(chunks), log)
assert.match(log.toString(), /^PASS$/m)
const build = (await (await request()).json()).find((b) => b.run_id === id)
assert.equal(build.revision, revision)
assert.equal(build.status, 'SUCCEEDED')
const binary = Buffer.from(await (await request('/' + id + '/artifact')).arrayBuffer())
assert.equal(binary.length, build.artifact_size)
assert.equal(createHash('sha256').update(binary).digest('hex'), build.sha256)
assert.equal(binary.subarray(0, 6).toString('hex'), '7f454c460201', 'ELF64 little endian')
assert.equal(binary.readUInt16LE(18), 183, 'AArch64')
console.log({ id, revision, bytes, sha256: build.sha256, elapsed: build.elapsed_ms })
assert.equal((await access('logout', { method: 'POST' })).status, 204)
