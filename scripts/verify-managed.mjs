// Loopback-only smart HTTP fixture with a private CA and disposable credentials.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFile, cp, writeFile, mkdir } from 'node:fs/promises'
import { createServer } from 'node:https'
import { join } from 'node:path'

export async function fixture(root, temp, git, { port = 0, password } = {}) {
  const windows = process.platform === 'win32'
  const openssl = windows ? join(process.env.ProgramFiles, 'Git/usr/bin/openssl.exe') : 'openssl'
  const ca = join(temp, 'ca.crt'),
    key = join(temp, 'git.key')
  execFileSync(
    openssl,
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=127.0.0.1',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
      '-keyout',
      key,
      '-out',
      ca,
    ],
    { stdio: 'ignore' },
  )
  const work = { origin: join(temp, 'project') }
  await cp(join(root, 'examples/ci/python'), work.origin, { recursive: true })
  await writeFile(
    join(work.origin, '.flowkernel.yml'),
    [
      'version: 1',
      'image: python:3.13-slim',
      'steps:',
      '  - name: Verify checkout',
      '    run: |',
      '      test -z "$GIT_CONFIG_VALUE_0$FLOWKERNEL_MASTER_KEY"',
      '      python -m unittest -v',
      '',
    ].join('\n'),
  )
  await mkdir(join(work.origin, 'web'))
  await mkdir(join(work.origin, 'lib'))
  await mkdir(join(work.origin, 'py'))
  await writeFile(join(work.origin, 'py', 'requirements.txt'), '# No external dependencies\n')
  await writeFile(
    join(work.origin, 'py', 'test_demo.py'),
    'import unittest\nclass Demo(unittest.TestCase):\n    def test_ok(self): self.assertEqual(2 + 2, 4)\n',
  )
  await writeFile(join(work.origin, 'lib', 'go.mod'), 'module example.org/demo\n\ngo 1.25.0\n')
  await writeFile(
    join(work.origin, 'web', 'package.json'),
    JSON.stringify({ scripts: { test: 'node -e "console.log(42)"' } }),
  )
  await writeFile(
    join(work.origin, 'web', 'package-lock.json'),
    JSON.stringify({ name: 'demo', lockfileVersion: 3, packages: { '': { name: 'demo' } } }),
  )
  await writeFile(join(work.origin, 'web', '.nvmrc'), 'v22.15.0')
  git(work, 'init', '-q', '-b', 'main')
  git(work, 'add', '.')
  git(work, 'commit', '-qm', 'private build')
  git(work, 'clone', '--bare', '--quiet', '.', join(temp, 'project.git'))
  const token = password ?? randomBytes(32).toString('hex')
  const next = randomBytes(32).toString('hex')
  const basic = (value) => 'Basic ' + Buffer.from('reader:' + value).toString('base64')
  let valid = token,
    redirected = false
  const server = createServer(
    { cert: await readFile(ca), key: await readFile(key) },
    async (req, res) => {
      try {
        const url = new URL(req.url, 'https://127.0.0.1')
        if (url.pathname.startsWith('/redirect.git/')) {
          res.writeHead(302, { Location: '/forbidden.git/info/refs' }).end()
          return
        }
        if (url.pathname.startsWith('/forbidden.git/')) redirected = true
        const isPublic = url.pathname.startsWith('/public.git/')
        if (!isPublic && req.headers.authorization !== basic(valid)) {
          res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="fixture"' }).end()
          return
        }
        if (isPublic && req.headers.authorization) throw Error('unexpected authorization')
        const path = url.pathname.replace('/public.git/', '/project.git/')
        if (!['/project.git/info/refs', '/project.git/git-upload-pack'].includes(path)) {
          res.writeHead(404).end()
          return
        }
        const chunks = []
        for await (const chunk of req) chunks.push(chunk)
        const input = Buffer.concat(chunks)
        const response = execFileSync('git', ['http-backend'], {
          input,
          timeout: 10000,
          env: {
            ...process.env,
            GIT_PROJECT_ROOT: temp,
            GIT_HTTP_EXPORT_ALL: '1',
            PATH_INFO: path,
            REQUEST_METHOD: req.method,
            QUERY_STRING: url.search.slice(1),
            CONTENT_TYPE: req.headers['content-type'] ?? '',
            CONTENT_LENGTH: String(input.length),
            HTTP_GIT_PROTOCOL: req.headers['git-protocol'] ?? '',
            REMOTE_USER: 'reader',
            REMOTE_ADDR: '127.0.0.1',
          },
        })
        const split = response.indexOf('\r\n\r\n')
        assert(split >= 0)
        for (const line of response.subarray(0, split).toString().split('\r\n')) {
          const index = line.indexOf(':')
          if (line.startsWith('Status:'))
            res.statusCode = Number(
              line
                .slice(index + 1)
                .trim()
                .split(' ')[0],
            )
          else res.setHeader(line.slice(0, index), line.slice(index + 1).trim())
        }
        res.end(response.subarray(split + 4))
      } catch {
        res.writeHead(500).end()
      }
    },
  )
  await new Promise((resolve, reject) =>
    server.once('error', reject).listen(port, '127.0.0.1', resolve),
  )
  const host = '127.0.0.1:' + server.address().port
  const source = {
    id: 'private',
    origin: 'https://' + host + '/project.git',
    branch: 'main',
    module: '.',
    image: 'python:3.13-slim',
  }
  const revision = git(work, 'rev-parse', 'HEAD')
  return {
    env: { FLOWKERNEL_GIT_HOSTS: host, FLOWKERNEL_GIT_CA_FILE: ca },
    close: () => server.close(),
    async verify(request, json, docker, restart, github) {
      const api = 'admin/sources'
      const body = { source, username: 'reader', token }
      for (const [origin, status] of [
        ['file:///invalid', 400],
        ['https://not-allowed.invalid/project.git', 403],
        ['https://user@' + host + '/project.git', 400],
        [source.origin + '?token=invalid', 400],
      ]) {
        await request(api, status, { ...body, source: { ...source, origin } })
      }
      await request(api, 503, {
        ...body,
        source: { ...source, origin: 'https://' + host + '/redirect.git' },
      })
      assert(!redirected)
      await request(api, 400, { ...body, source: { ...source, image: '' } })
      await request(api, 400, { ...body, source: { ...source, module: '../wrong' } })
      await request(api, 409, { ...body, source: { ...source, id: 'ledger' } })
      await request(api, 503, { source })
      await request(api, 503, { ...body, token: next })
      assert.equal((await json(api)).items.length, 0)
      const inspect = api + '/analyze'
      const scan = { origin: source.origin, branch: 'main', module: '.', username: 'reader', token }
      await request(inspect, 400, { ...scan, module: '../escape' })
      await request(inspect, 403, { ...scan, origin: 'https://not-allowed.invalid/project.git' })
      await request(inspect, 503, { ...scan, token: next })
      const report = await json(inspect, 200, scan)
      assert.equal(report.revision, revision)
      assert.deepEqual(report.existing, ['.'])
      assert.equal(report.drafts.length, 3)
      const draft = report.drafts.find((d) => d.module === 'web')
      assert.equal(draft.image, 'node:22-bookworm-slim')
      assert(draft.yaml.includes('npm run test'))
      assert(draft.yaml.includes('npm ci --offline'))
      assert(draft.yaml.includes('cache: npm\n'))
      assert.equal(report.drafts.find((d) => d.module === 'lib').image, 'golang:1.25-bookworm')
      assert(!JSON.stringify(report).includes(token))
      const scoped = await json(inspect, 200, { ...scan, module: 'web' })
      assert.deepEqual(scoped.drafts, [draft])
      assert.deepEqual(scoped.existing, [])
      assert.equal((await json(api)).items.length, 0)
      console.log('Verified private project discovery and existing workflow preservation.')
      const added = await json(api, 201, body)
      assert.equal(added.revision, revision)
      await request(api, 409, body)
      const action = api + '/private/'
      const details = await json(api)
      assert.equal(details.items[0].authenticated, true)
      assert.equal(details.items[0].generation, 1)
      assert.equal((await json('builds/source?source=private')).revision, revision)
      await request(action + 'rotate', 503, { generation: 1, username: 'reader', token: next })
      assert.equal((await json(action + 'check', 200, { generation: 1 })).revision, revision)
      valid = next
      await request(action + 'rotate', 200, { generation: 1, username: 'reader', token: next })
      await restart()
      assert.equal((await json('builds/source?source=private')).revision, revision)
      console.log('Verified encrypted Git credentials after server restart.')
      await request(action + 'pause', 409, { generation: 1 })
      await request(action + 'pause', 200, { generation: 2 })
      await request('builds/source?source=private', 423)
      await request('builds/preflight', 423, { source: 'private', revision })
      await request('builds', 423, { source: 'private', revision })
      await request(action + 'resume', 200, { generation: 3 })
      const { id } = await json('builds', 202, { source: 'private', revision })
      const events = await (await request('builds/' + id + '/events')).text()
      const log = await readFile(join(temp, 'builds', String(id), 'build.log'), 'utf8')
      if (docker) assert.match(events, /^data: ?SUCCEEDED$/m)
      assert(log.includes('[docker]') && log.includes(revision))
      const metadata = await json('builds/sources')
      assert(metadata.every((row) => !('origin' in row)))
      const cache = join(temp, 'builds', '.git-cache', 'repo-private.git')
      const output = JSON.stringify([
        details,
        await json(api),
        await json('admin/audit'),
        await json('builds?source=private'),
        log,
        await readFile(join(cache, 'config'), 'utf8'),
        await readFile(join(cache, 'FETCH_HEAD'), 'utf8'),
      ])
      for (const value of [token, next, basic(token), basic(next)])
        assert(!output.includes(value), 'credential exposed')
      if (docker) {
        await writeFile(join(work.origin, 'web', '.flowkernel.yml'), draft.yaml)
        const python = report.drafts.find((d) => d.module === 'py')
        await writeFile(join(work.origin, 'py', '.flowkernel.yml'), python.yaml)
        git(work, 'add', 'web/.flowkernel.yml', 'py/.flowkernel.yml')
        git(work, 'commit', '-qm', 'Review generated workflow')
        git(work, 'push', '-q', join(temp, 'project.git'), 'HEAD:refs/heads/generated')
        const project = {
          ...source,
          id: 'generated',
          origin: 'https://' + host + '/public.git',
          branch: 'generated',
          module: draft.module,
          image: draft.image,
        }
        const added = await json(api, 201, { source: project })
        for (const outcome of ['miss', 'hit']) {
          const run = await json('builds', 202, { source: project.id, revision: added.revision })
          const results = await (await request('builds/' + run.id + '/events')).text()
          assert.match(results, /^data: ?SUCCEEDED$/m)
          const [row] = await json('builds?source=generated')
          assert.equal(row.output, 'Docker workflow passed · cache ' + outcome)
          console.log('Generated Node.js workflow', outcome, row.elapsed_ms, 'ms')
        }
        const wheels = { ...project, id: 'wheels', module: python.module, image: python.image }
        const registered = await json(api, 201, { source: wheels })
        const pyRun = await json('builds', 202, {
          source: wheels.id,
          revision: registered.revision,
        })
        assert.match(
          await (await request('builds/' + pyRun.id + '/events')).text(),
          /^data: ?SUCCEEDED$/m,
        )
        console.log('Verified generated Python requirements workflow in an offline container.')
      }
      await github.pr(work, git, docker, request)
      await request(action + 'forget', 200, { generation: 4 })
      await request(action + 'resume', 503, { generation: 5 })
      assert.equal((await json(api)).items[0].authenticated, false)
      await request(api, 201, {
        source: { ...source, id: 'public', origin: 'https://' + host + '/public.git' },
      })
      console.log(
        'Verified private HTTPS checkout, host restrictions, rotation, pause, removal and public checkout.',
      )
    },
  }
}
