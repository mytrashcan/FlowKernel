// Disposable HTTPS origin in the controller's network namespace. No published ports.
import { execFileSync } from 'node:child_process'
import { copyFile, mkdtemp } from 'node:fs/promises'
import { fixture } from './verify-managed.mjs'

const temp = await mkdtemp('/tmp/migration-')
const timestamp = '2025-01-01T00:00:00Z'
function git(work, ...args) {
  return execFileSync(
    'git',
    ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', ...args],
    {
      cwd: work.origin,
      encoding: 'utf8',
      env: { ...process.env, GIT_AUTHOR_DATE: timestamp, GIT_COMMITTER_DATE: timestamp },
    },
  ).trim()
}

await fixture('/fixture', temp, git, { port: 8443, password: 'migration-test-only' })
await copyFile(temp + '/ca.crt', '/trust/ca.crt')
