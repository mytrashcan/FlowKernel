// Only forward loopback traffic between the fixture controller and its worker.
import { createServer, connect } from 'node:net'
import { stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'

async function size(path) {
  try {
    return (await stat(path)).size
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

async function until(description, check, timeout = 40000) {
  const end = Date.now() + timeout
  do {
    const result = await check()
    if (result) return result
    await delay(150)
  } while (Date.now() < end)
  throw Error('Timed out waiting for ' + description)
}

export async function verifyTransfers({
  source,
  git,
  json,
  request,
  platform,
  port,
  storage,
  start,
  startPool,
  stop,
}) {
  const bytes = 16 * 1024 * 1024
  const digest = createHash('sha256').update(Buffer.alloc(bytes)).digest('hex')
  await writeFile(
    join(source.origin, '.flowkernel.yml'),
    [
      'version: 1',
      'image: python:3.13-slim',
      'steps:',
      '  - name: Prepare fixture',
      '    run: sleep 1 && dd if=/dev/zero of=payload.bin bs=1048576 count=16',
      'artifact: payload.bin',
      '',
    ].join('\n'),
  )
  git(source, 'commit', '-qam', 'Exercise interrupted transfer')
  const { revision } = await json('builds/source?source=dag')
  const submit = (retry) =>
    json('builds', 202, { source: 'dag', revision, platform, retryOnDisconnect: retry })
  const rows = () => json('builds?source=dag')
  await stop()
  let interrupted = false,
    received = 0
  const connections = new Set()
  const relay = createServer((worker) => {
    if (interrupted) return worker.destroy()
    const controller = connect(port, '127.0.0.1')
    const close = () => {
      worker.destroy()
      controller.destroy()
      connections.delete(close)
    }
    connections.add(close)
    for (const socket of [worker, controller]) {
      socket.on('error', close)
      socket.on('close', close)
    }
    worker.on('data', (data) => {
      received += data.length
      if (received > 8 * 1024 * 1024) {
        interrupted = true
        close()
      }
    })
    worker.pipe(controller).pipe(worker)
  })
  await new Promise((resolve, reject) =>
    relay.once('error', reject).listen(0, '127.0.0.1', resolve),
  )
  try {
    start(relay.address().port)
    const { id } = await submit(true)
    await until('relay cutoff', () => interrupted)
    const part = join(storage, String(id), 'artifact.bin')
    const marker = join(storage, '.uploads', String(id))
    const partial = await size(part)
    assert.ok(partial > 0 && partial < bytes, 'Expected a partial artifact, got ' + partial)
    assert.equal(await size(marker), 0)
    const replacement = await until('replacement', async () =>
      (await rows()).find((row) => row.retry_of === id),
    )
    assert.equal(replacement.status, 'QUEUED')
    assert.equal(replacement.revision, revision)
    assert.equal((await rows()).find((r) => r.run_id === id).status, 'INTERRUPTED')
    await request('builds/' + id + '/artifact', 404)
    await stop()
    const ids = [replacement.run_id]
    for (let i = 0; i < 7; i++) ids.push((await submit(false)).id)
    startPool()
    await until('two workers building concurrently', async () => {
      const running = (await rows()).filter((r) => ids.includes(r.run_id) && r.status === 'RUNNING')
      return new Set(running.map((r) => r.worker_name)).size === 2
    })
    await until(
      'queued transfer builds',
      async () => {
        const history = await rows()
        for (const next of ids) {
          const row = history.find((r) => r.run_id === next)
          if (!row || ['QUEUED', 'RUNNING'].includes(row.status)) return false
          assert.equal(row.status, 'SUCCEEDED')
          assert.ok(['satellite', 'wing'].includes(row.worker_name))
          assert.equal(row.sha256, digest)
        }
        assert.equal(history.filter((row) => row.retry_of === id).length, 1)
        return true
      },
      120000,
    )
    const completed = (await rows()).filter((row) => ids.includes(row.run_id))
    const split = ['satellite', 'wing'].map(
      (name) => completed.filter((row) => row.worker_name === name).length,
    )
    assert.ok(split.every((count) => count > 0))
    console.log('Verified concurrent authorized pool workers, completed builds per worker:', split)
    for (const next of ids) {
      const response = await request('builds/' + next + '/artifact')
      const hash = createHash('sha256')
      for await (const block of response.body) hash.update(block)
      assert.equal(hash.digest('hex'), digest)
    }
    await until(
      'partial artifact and upload marker cleanup',
      async () => (await size(marker)) === null && (await size(part)) === null,
    )
    console.log(
      'Verified interrupted upload at',
      partial,
      'bytes, one retry and',
      ids.length,
      'verified 16 MiB downloads.',
    )
  } finally {
    for (const close of connections) close()
    relay.close()
  }
}
