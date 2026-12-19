import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'

export async function githubFixture(temp, base, json, platform, disconnect, reconnect) {
  const secrets = {
    reports: randomBytes(24).toString('hex'),
    private: randomBytes(24).toString('hex'),
  }
  const statusToken = randomBytes(32).toString('hex')
  const posts = []
  let retry = true
  const api = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.headers.authorization !== 'Bearer ' + statusToken) {
      res.writeHead(401).end()
      return
    }
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    if (retry) {
      retry = false
      res.writeHead(503).end()
      return
    }
    posts.push({ path: req.url, ...JSON.parse(Buffer.concat(chunks).toString()) })
    res.writeHead(201).end('{}')
  })
  await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve))
  const config = join(temp, 'github.json')
  await writeFile(
    config,
    JSON.stringify(
      Object.entries(secrets).map(([source, secret]) => ({
        source,
        secret,
        repository: 'team/' + source,
        statusToken,
        api: 'http://127.0.0.1:' + api.address().port,
        push: ['release/*'],
        pullRequestBases: ['main'],
        trustedHeads: ['feature/*'],
        cancelPrevious: true,
        platform,
        retryLostLease: true,
      })),
    ),
  )
  async function send(
    source,
    event,
    payload,
    status = 202,
    id = randomUUID(),
    key = secrets[source],
  ) {
    const body = JSON.stringify(payload)
    const signature = 'sha256=' + createHmac('sha256', key).update(body).digest('hex')
    const res = await fetch(base() + 'github/' + source, {
      method: 'POST',
      body,
      signal: AbortSignal.timeout(8000),
      headers: {
        'Content-Type': 'application/json',
        'X-GitHub-Event': event,
        'X-GitHub-Delivery': id,
        'X-Hub-Signature-256': signature,
      },
    })
    assert.equal(res.status, status, event + ' response ' + res.status)
    if (status === 202) return (await res.json()).id
  }
  async function until(read) {
    for (let i = 0; i < 200; i++) {
      const row = await read()
      if (row) return row
      await delay(200)
    }
    throw Error('Timed out waiting for GitHub integration')
  }
  const events = (source) => json('builds/github/events?source=' + source)
  const wait = (source, id, state) =>
    until(async () => (await events(source)).find((row) => row.id === id && row.state === state))
  return {
    config,
    close: () => api.close(),
    async push(source, git) {
      const path = join(source.origin, source.module, 'main_test.go')
      const repo = { full_name: 'team/reports' }
      const message = () => ({
        repository: repo,
        ref: 'refs/heads/' + source.branch,
        after: git(source, 'rev-parse', 'HEAD'),
      })
      await send('reports', 'ping', {}, 204)
      await send('reports', 'push', message(), 401, randomUUID(), secrets.private)
      await send(
        'reports',
        'push',
        { ...message(), repository: { full_name: 'team/mismatch' } },
        403,
      )
      await send('reports', 'push', { ...message(), ref: 'refs/heads/main' }, 204)
      await send('reports', 'push', { ...message(), deleted: true }, 204)
      assert.equal((await events('reports')).length, 0)
      const slow =
        'package main\nimport ("testing";"time")\nfunc TestBuild(t *testing.T){time.Sleep(25*time.Second)}\n'
      await writeFile(path, slow)
      git(source, 'commit', '-qam', 'slow check')
      const old = message(),
        uuid = randomUUID()
      const [id, duplicate] = await Promise.all([
        send('reports', 'push', old, 202, uuid),
        send('reports', 'push', old, 202, uuid),
      ])
      assert.equal(duplicate, id)
      assert.equal(await send('reports', 'push', old), id)
      await send('reports', 'push', { ...old, after: 'a'.repeat(40) }, 409, uuid)
      const first = await until(async () =>
        (await json('builds?source=reports')).find(
          (b) =>
            b.revision === old.after && b.status === 'RUNNING' && b.github_status === 'pending',
        ),
      )
      assert.ok(posts.some((p) => p.state === 'pending' && p.context === 'FlowKernel/reports'))
      assert.equal(first.worker_name, 'satellite')
      assert.equal(first.target_platform, platform)
      assert.equal(first.retry_on_disconnect, true)
      await disconnect()
      const retry = await until(async () =>
        (await json('builds?source=reports')).find((b) => b.retry_of === first.run_id),
      )
      assert.equal(retry.status, 'QUEUED')
      assert.equal(retry.github_event, 'push')
      assert.equal(retry.revision, old.after)
      assert.equal((await events('reports')).find((e) => e.id === id).run_id, retry.run_id)
      reconnect()
      await until(async () =>
        (await json('builds?source=reports')).find(
          (b) => b.run_id === retry.run_id && b.status === 'RUNNING',
        ),
      )
      git(source, 'restore', '--source=HEAD~1', '--', path)
      git(source, 'commit', '-qam', 'short check')
      const latest = message()
      const newId = await send('reports', 'push', latest)
      const success = await wait('reports', newId, 'REPORTED')
      assert.equal(success.reported, 'success')
      assert.equal((await wait('reports', id, 'REPORTED')).reported, 'error')
      const late = await send('reports', 'push', { ...old, late: true })
      await wait('reports', late, 'STALE')
      const builds = await json('builds?source=reports')
      assert.equal(builds.filter((b) => b.webhook).length, 3)
      assert.equal(builds.find((b) => b.run_id === first.run_id).status, 'INTERRUPTED')
      assert.equal(builds.find((b) => b.run_id === retry.run_id).status, 'CANCELLED')
      assert.equal(builds[0].status, 'SUCCEEDED')
      assert.ok(
        posts.some(
          (p) => p.path === '/repos/team/reports/statuses/' + latest.after && p.state === 'success',
        ),
      )
      console.log(
        'Verified remote GitHub push, lost lease replacement, filters, concurrent duplicates, running cancellation, stale delivery and status retry.',
      )
    },
    async pr(work, git, docker, request) {
      const workflow = join(work.origin, '.flowkernel.yml')
      await writeFile(
        workflow,
        (await readFile(workflow, 'utf8')) +
          '      echo tested > marker.txt\nartifact: marker.txt\n',
      )
      git(work, 'commit', '-qam', 'pull request')
      git(work, 'push', '--quiet', join(temp, 'project.git'), 'HEAD:refs/heads/feature/check')
      const repository = { full_name: 'team/private' }
      const head = { repo: repository, ref: 'feature/check', sha: git(work, 'rev-parse', 'HEAD') }
      const pr = { head, base: { ref: 'main' }, draft: false }
      const body = { repository, number: 7, action: 'synchronize', pull_request: pr }
      for (const change of [
        { draft: true },
        { base: { ref: 'other' } },
        { head: { ...head, repo: { full_name: 'another/fork' } } },
        { head: { ...head, ref: 'other' } },
      ])
        await send('private', 'pull_request', { ...body, pull_request: { ...pr, ...change } }, 204)
      await send('private', 'pull_request', { ...body, action: 'closed' }, 204)
      const id = await send('private', 'pull_request', body)
      const result = await wait('private', id, 'REPORTED')
      assert.equal(result.reported, docker ? 'success' : 'failure')
      assert.equal(result.pr_number, 7)
      const [row] = await json('builds?source=private')
      assert.equal(row.revision, head.sha)
      assert.equal(row.branch, head.ref)
      assert.equal(row.worker_name, 'satellite')
      assert.equal(row.target_platform, platform)
      assert.equal(row.github_event, 'pull_request')
      if (docker) {
        assert.ok(row.sha256)
        await request('deployments', 409, {
          run: row.run_id,
          sha256: row.sha256,
          environment: 'development',
        })
        await request('admin/secrets/private/FK_PR', 204, {
          value: randomBytes(32).toString('hex'),
        })
        await writeFile(
          workflow,
          'version: 2\nimage: python:3.13-slim\nsteps:\n  - id: check\n    secrets: [FK_PR]\n    run: echo test\n',
        )
        git(work, 'commit', '-qam', 'PR requests project secret')
        git(work, 'push', '--quiet', join(temp, 'project.git'), 'HEAD:refs/heads/feature/check')
        const changed = { ...head, sha: git(work, 'rev-parse', 'HEAD') }
        const denied = await send('private', 'pull_request', {
          ...body,
          pull_request: { ...pr, head: changed },
        })
        const outcome = await wait('private', denied, 'REPORTED')
        assert.equal(outcome.reported, 'failure')
        const [failed] = await json('builds?source=private')
        assert.ok(failed.output.includes('requested project secret unavailable'))
        console.log('Verified PR deployment and project secret denial.')
      }
      assert.ok(
        posts.some(
          (p) =>
            p.path === '/repos/team/private/statuses/' + head.sha && p.state === result.reported,
        ),
      )
      assert(
        !JSON.stringify([await events('private'), await json('admin/audit')]).includes(statusToken),
      )
      console.log(
        'Verified signed private pull request, head SHA, fork and draft filtering, and commit status.',
      )
    },
  }
}
