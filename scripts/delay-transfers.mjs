import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { connect, createServer } from 'node:net'
import { Transform } from 'node:stream'
import { compare } from './compare-transfers.mjs'
import { runTransfers } from './run-transfers.mjs'

const ms = 3

// Delay each read in sequence. Transform backpressure bounds queued bytes on slow links.
export async function relay(port) {
  const active = new Set()
  let upstreamBytes = 0
  const server = createServer((client) => {
    const upstream = connect(port, '127.0.0.1')
    function delayed(upload) {
      return new Transform({
        transform(chunk, _, done) {
          if (upload) upstreamBytes += chunk.length
          setTimeout(done, ms, null, chunk)
        },
      })
    }
    const send = delayed(true)
    const receive = delayed(false)
    const close = () => {
      if (!active.delete(close)) return
      for (const stream of [client, upstream, send, receive]) stream.destroy()
    }
    active.add(close)
    for (const socket of [client, upstream]) {
      socket.on('error', close)
      socket.on('close', close)
    }
    client.pipe(send).pipe(upstream)
    upstream.pipe(receive).pipe(client)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    port: server.address().port,
    sent: () => upstreamBytes,
    async close() {
      const closed = once(server, 'close')
      server.close()
      for (const close of active) close()
      await closed
    },
  }
}

function storageBytes(directory) {
  const output = execFileSync('du', ['-sb', '--', directory], { encoding: 'utf8' })
  return Number(output.split(/\s/)[0])
}

function rss(pid) {
  const status = readFileSync('/proc/' + pid + '/status', 'utf8')
  return Number(status.match(/^VmRSS:\s+(\d+) kB/m)[1])
}

async function measure(label, options, processes, directory) {
  const before = storageBytes(directory)
  const start = performance.now()
  const samples = []
  const sample = () => {
    samples.push(processes.map((child) => rss(child.pid)))
  }
  sample()
  let error
  const timer = setInterval(() => {
    try {
      sample()
    } catch (failure) {
      error = failure
      clearInterval(timer)
    }
  }, 1000)
  try {
    const report = await runTransfers(options)
    if (error) throw error
    sample()
    const usage = {
      elapsedMs: Math.round(performance.now() - start),
      storageGrowthBytes: storageBytes(directory) - before,
      samples: samples.length,
      startKiB: samples[0],
      peakKiB: processes.map((_, i) => Math.max(...samples.map((s) => s[i]))),
      endKiB: samples.at(-1),
    }
    console.log('TRANSFER_' + label, JSON.stringify({ ...report, usage }))
    return report
  } finally {
    clearInterval(timer)
  }
}

export async function verifyLatency({ options, directory, processes, ports, start, stop }) {
  const before = await measure('BASELINE', options, processes(), directory)
  await stop()
  const links = []
  try {
    for (const port of ports) links.push(await relay(port))
    start(...links.map((link) => link.port))
    const after = await measure('DELAYED', options, processes(), directory)
    const upstreamBytes = links.map((link) => link.sent())
    for (const bytes of upstreamBytes) assert.ok(bytes >= after.bytes, 'Inactive relay')
    console.log(
      'TRANSFER_COMPARISON',
      JSON.stringify({ ms, upstreamBytes, ...compare(before, after) }),
    )
  } finally {
    try {
      await stop()
    } finally {
      await Promise.all(links.map((link) => link.close()))
    }
  }
}

// Alternate worker revisions on one controller. Restart both workers for every phase.
export async function benchmarkUploads({
  options,
  directory,
  processes,
  ports,
  start,
  stop,
  previous,
}) {
  await stop()
  const phases = { DIRECT: {}, DELAYED: {} }
  for (const mode of Object.keys(phases)) {
    const links = []
    try {
      if (mode === 'DELAYED') {
        for (const port of ports) links.push(await relay(port))
      }
      const targets = links.length ? links.map((link) => link.port) : ports
      for (const variant of ['OLD', 'NEW', 'NEW', 'OLD']) {
        const sent = links.map((link) => link.sent())
        try {
          start(...targets, variant === 'OLD' ? previous : undefined)
          const report = await measure(
            mode + '_' + variant,
            { ...options, rounds: 2 },
            processes(),
            directory,
          )
          links.forEach((link, i) => assert.ok(link.sent() - sent[i] >= report.bytes))
          const combined = phases[mode][variant]
          if (combined) {
            compare(combined, report)
            combined.batches.push(...report.batches)
          } else phases[mode][variant] = report
        } finally {
          await stop()
        }
      }
      console.log('UPLOAD_' + mode, JSON.stringify(compare(phases[mode].OLD, phases[mode].NEW)))
    } finally {
      await Promise.all(links.map((link) => link.close()))
    }
  }
}
