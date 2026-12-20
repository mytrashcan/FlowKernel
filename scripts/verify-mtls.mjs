// Exercise the actual gRPC listener with a disposable CA. No external connections.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import { connect } from 'node:http2'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'

export async function transportFixture(temp, env, platform, workerToken, secondToken) {
  const root = join(temp, 'transport')
  await mkdir(root)
  const executable =
    process.platform === 'win32'
      ? join(process.env.ProgramFiles, 'Git/usr/bin/openssl.exe')
      : 'openssl'
  const ssl = (...args) => execFileSync(executable, args, { cwd: root, stdio: 'pipe' })
  const cert = (...args) =>
    execFileSync(env.FLOWKERNEL_WORKER, ['cert', ...args], {
      cwd: root,
      encoding: 'utf8',
      stdio: 'pipe',
    }).trim()
  const key = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes']
  for (const ca of ['ca', 'stranger']) {
    ssl(
      'req',
      '-x509',
      ...key,
      '-days',
      '30',
      '-subj',
      '/CN=' + ca,
      '-addext',
      'basicConstraints=critical,CA:TRUE',
      '-addext',
      'keyUsage=critical,keyCertSign,cRLSign',
      '-keyout',
      ca + '.key',
      '-out',
      ca + '.pem',
    )
  }
  await copyFile(join(root, 'ca.pem'), join(root, 'clients.pem'))
  ssl(
    'req',
    '-new',
    ...key,
    '-subj',
    '/CN=localhost',
    '-keyout',
    'server.key',
    '-out',
    'server.csr',
  )
  await writeFile(join(root, 'ext'), 'subjectAltName=IP:127.0.0.1\nextendedKeyUsage=serverAuth\n')
  const sign = (csr, file, ca, days) =>
    ssl(
      'x509',
      '-req',
      '-in',
      csr,
      '-CA',
      ca + '.pem',
      '-CAkey',
      ca + '.key',
      '-CAcreateserial',
      '-days',
      days,
      '-extfile',
      'ext',
      '-out',
      file,
    )
  sign('server.csr', 'server.pem', 'ca', '7')
  const issue = (dir) => {
    cert('request', 'satellite', dir)
    return cert(
      'issue',
      'satellite',
      env.FLOWKERNEL_REMOTE_WORKERS,
      dir + '/worker.csr',
      '.',
      dir + '/worker.pem',
    )
  }
  const first = issue('first'),
    renewed = issue('renewed')
  const pins = join(root, 'pins')
  await writeFile(pins, first + '\n')
  const worker = join(root, 'renewed')
  await copyFile(join(root, 'ca.pem'), join(worker, 'controllers.pem'))
  const probe = createServer()
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const port = probe.address().port
  await new Promise((resolve) => probe.close(resolve))
  await writeFile(join(root, 'listen'), '127.0.0.1 ' + port)
  env.FLOWKERNEL_MTLS_DIR = root
  const read = (file) => readFile(join(root, file))
  await writeFile(
    join(root, 'ext'),
    'subjectAltName=critical,URI:urn:flowkernel:worker:satellite\nextendedKeyUsage=clientAuth\n',
  )
  await writeFile(join(root, 'index.txt'), '')
  await writeFile(join(root, 'serial'), '0100\n')
  await writeFile(
    join(root, 'issuer.cnf'),
    [
      '[ca]',
      'default_ca=issuer',
      '[issuer]',
      'database=index.txt',
      'serial=serial',
      'new_certs_dir=.',
      'certificate=ca.pem',
      'private_key=ca.key',
      'default_md=sha256',
      'policy=policy',
      '[policy]',
      'commonName=optional',
      '',
    ].join('\n'),
  )
  ssl(
    'ca',
    '-batch',
    '-config',
    'issuer.cnf',
    '-in',
    'first/worker.csr',
    '-out',
    'expired.pem',
    '-notext',
    '-startdate',
    '200101000000Z',
    '-enddate',
    '200102000000Z',
    '-extfile',
    'ext',
  )
  sign('first/worker.csr', 'untrusted.pem', 'stranger', '7')
  await writeFile(
    join(root, 'ext'),
    'subjectAltName=critical,URI:urn:flowkernel:worker:wing\nextendedKeyUsage=clientAuth\n',
  )
  sign('first/worker.csr', 'wrong.pem', 'ca', '1')
  const ca = await read('ca.pem')
  const initial = { key: await read('first/worker.key'), cert: await read('first/worker.pem') }
  const rotated = { key: await read('renewed/worker.key'), cert: await read('renewed/worker.pem') }
  // Encode Node.name and Node.platform (both short ASCII fields) in one unary Poll.
  const node = Buffer.concat([
    Buffer.from([10, 9]),
    Buffer.from('satellite'),
    Buffer.from([18, platform.length]),
    Buffer.from(platform),
  ])
  const message = Buffer.concat([Buffer.from([0, 0, 0, 0, node.length]), node])
  async function withSession(options, check, plainPort) {
    const session = plainPort
      ? connect('http://127.0.0.1:' + plainPort)
      : connect('https://127.0.0.1:' + port, { ca, ...options })
    try {
      await new Promise((resolve, reject) => {
        session.on('error', reject)
        session.setTimeout(6000, () => reject(Error('TLS probe timed out')))
        const poll = (token = workerToken) =>
          new Promise((done, fail) => {
            const stream = session.request({
              ':method': 'POST',
              ':path': '/flowkernel.v1.ControlPlane/Poll',
              'content-type': 'application/grpc',
              te: 'trailers',
              authorization: 'Bearer ' + token,
            })
            let status
            const capture = (h) => {
              status = h['grpc-status'] ?? status
            }
            stream.on('response', capture).on('trailers', capture).on('error', fail)
            stream.on('end', () => done(status)).resume()
            stream.end(message)
          })
        check(poll).then(resolve, reject)
      })
    } finally {
      session.destroy()
    }
  }
  return {
    port,
    worker,
    async verify(plainPort) {
      await withSession(initial, async (poll) => {
        assert.equal(await poll(), '0')
        for (const token of [env.FLOWKERNEL_TOKEN, secondToken])
          assert.equal(await poll(token), '16')
        await withSession({}, async (plain) => assert.equal(await plain(), '16'), plainPort)
        await withSession(rotated, async (next) => {
          assert.equal(await next(), '16')
          await writeFile(pins, first + '\n' + renewed + '\n')
          assert.equal(await next(), '0')
          assert.equal(await poll(), '0')
          await writeFile(pins, 'invalid')
          assert.equal(await poll(), '16')
          await writeFile(pins, renewed + '\n')
          assert.equal(await poll(), '16')
          assert.equal(await next(), '0')
        })
      })
      for (const file of [null, 'expired.pem', 'untrusted.pem']) {
        const options = file ? { ...initial, cert: await read(file) } : {}
        await assert.rejects(
          withSession(options, async (poll) => {
            await poll()
          }),
          (err) =>
            /SSL|TLS|socket|ECONNRESET|HTTP2|connection/i.test(err.code + ' ' + err.message) &&
            !err.message.includes('timed out'),
        )
      }
      const wrong = new X509Certificate(await read('wrong.pem'))
      const badPin = [
        'satellite',
        BigInt('0x' + wrong.serialNumber).toString(16),
        wrong.fingerprint256.replaceAll(':', '').toLowerCase(),
      ].join(' ')
      await writeFile(pins, badPin + '\n')
      await withSession({ ...initial, cert: await read('wrong.pem') }, async (poll) =>
        assert.equal(await poll(), '16'),
      )
      await writeFile(pins, renewed + '\n')
      console.log(
        'Verified mTLS identity binding, local token denial, invalid peers, live renewal and revocation.',
      )
    },
  }
}
