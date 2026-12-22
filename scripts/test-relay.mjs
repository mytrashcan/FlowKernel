import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer, connect } from 'node:net'
import test from 'node:test'
import { relay } from './delay-transfers.mjs'

async function setup(t) {
  const server = createServer((socket) => {
    socket.on('error', () => socket.destroy())
    socket.pipe(socket)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const link = await relay(server.address().port)
  const clients = []
  t.after(async () => {
    for (const client of clients) client.destroy()
    await link.close()
    server.close()
  })
  const open = async () => {
    const client = connect(link.port, '127.0.0.1')
    clients.push(client)
    await once(client, 'connect')
    return client
  }
  return { link, open }
}

async function check(client, data) {
  const chunks = []
  let size = 0
  client.write(data)
  for await (const chunk of client) {
    chunks.push(chunk)
    size += chunk.length
    if (size >= data.length) break
  }
  assert.deepEqual(Buffer.concat(chunks), data)
}

test(
  'relay preserves both concurrent byte streams and counts only uploads',
  { timeout: 10000 },
  async (t) => {
    const { link, open } = await setup(t)
    const a = randomBytes(1024 * 1024)
    const b = randomBytes(512 * 1024)
    await Promise.all([check(await open(), a), check(await open(), b)])
    assert.equal(link.sent(), a.length + b.length)
  },
)

test('worker can reconnect after an unfinished write', { timeout: 10000 }, async (t) => {
  const { open } = await setup(t)
  const interrupted = await open()
  interrupted.write(randomBytes(128 * 1024))
  interrupted.destroy()
  await check(await open(), randomBytes(32768))
})
