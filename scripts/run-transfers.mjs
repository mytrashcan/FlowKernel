import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { exercise } from './transfer-load.mjs'

export async function runTransfers({ port, username, password, ...options }) {
  return withController({ port, username, password }, (request) =>
    exercise({ ...options, request }),
  )
}

export async function withController({ port, username, password }, work) {
  assert.ok(Number.isInteger(port) && port > 0 && port <= 65535, 'Invalid controller port')
  assert.ok(username && password, 'Set FK_USER and FK_PASSWORD')
  let cookie = ''
  let csrf = ''
  async function request(path, status = 200, body) {
    const form = body instanceof URLSearchParams
    const response = await fetch('http://127.0.0.1:' + port + '/api/' + path, {
      signal: AbortSignal.timeout(60000),
      redirect: 'error',
      headers: {
        cookie,
        'X-CSRF-TOKEN': csrf,
        ...(form ? {} : { 'Content-Type': 'application/json' }),
      },
      method: body ? 'POST' : 'GET',
      body: form ? body : JSON.stringify(body),
    })
    for (const line of response.headers.getSetCookie()) {
      if (line.startsWith('JSESSIONID=')) cookie = line.split(';')[0]
    }
    assert.equal(response.status, status, path + ' HTTP ' + response.status)
    return response
  }
  async function session() {
    const data = await (await request('session')).json()
    csrf = data.csrf
    return data.username
  }
  await session()
  await request('login', 204, new URLSearchParams({ username, password }))
  try {
    assert.equal(await session(), username)
    return await work(request)
  } finally {
    await request('logout', 204, new URLSearchParams())
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [source, revision, platform, first, second, rounds = '3'] = process.argv.slice(2)
  const result = await runTransfers({
    port: Number(process.env.FLOWKERNEL_PORT || 8787),
    username: process.env.FK_USER,
    password: process.env.FK_PASSWORD,
    source,
    revision,
    platform,
    workers: [first, second],
    rounds: Number(rounds),
  })
  console.log(JSON.stringify(result))
}
