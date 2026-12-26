import { dependencyCommand } from './dependencyChecks'
import { useState } from 'react'
import { FileSearch } from 'lucide-react'
import { checkManifest } from './buildApi'
import { localReadiness, environmentSummary } from './readiness'
import type { Worker } from './useDashboard'

type Props = {
  targets: { name: string; platform: string }[]
  latest?: { run_id: number; status: string }
  branch: string
  moduleDir: string
  source: string
  revision: string
  image: string
  worker: string
  workers: Worker[]
  demo: boolean
  disabled: boolean
}

export function BuildChecks({
  source,
  latest,
  targets,
  branch,
  moduleDir,
  revision,
  image,
  worker,
  workers,
  demo,
  disabled,
}: Props) {
  const command = dependencyCommand(source, branch, moduleDir, image)
  const [checking, setChecking] = useState(false)
  const [result, setResult] = useState<string>()
  async function check() {
    setChecking(true)
    setResult(undefined)
    try {
      await checkManifest(source, revision)
      setResult('')
    } catch (error) {
      setResult(error instanceof Error ? error.message : 'Could not check the commit.')
    } finally {
      setChecking(false)
    }
  }
  const { accepting } = localReadiness(workers)
  const env = environmentSummary(workers, targets, worker, !!image)
  const localDemo = demo && !worker && image
  const named = workers.find((w) => w.name === worker)
  return (
    <section className="buildChecks" aria-label="Build setup">
      <button type="button" disabled={disabled || checking || !revision} onClick={check}>
        <FileSearch size={16} />
        {checking ? 'Checking files…' : 'Check setup'}
      </button>
      <div aria-live="polite">
        <ol className="firstBuildPath" aria-label="Build progress">
          <li>Repository connected</li>
          <li>
            {!revision
              ? 'Awaiting commit'
              : result === undefined
                ? 'Files unchecked'
                : result
                  ? 'Check files'
                  : 'Files found'}
          </li>
          <li>
            {env.count
              ? env.engine +
                ' confirmed on ' +
                env.confirmed +
                '/' +
                env.count +
                ' available workers'
              : 'No accepting worker'}
          </li>
          <li>
            {latest ? '#' + latest.run_id + ' ' + latest.status : 'No recent build at this commit'}
          </li>
        </ol>
        {env.notices.map((note) => (
          <span key={note} className="setupIssue">
            {note}
          </span>
        ))}
        {result === undefined ? (
          <span>Check tracked files at this commit without running code.</span>
        ) : result ? (
          <strong className="setupIssue">{result}</strong>
        ) : (
          <strong>
            Found {image ? '.flowkernel.yml' : 'go.mod'} at {revision.slice(0, 10)}.
          </strong>
        )}
        {localDemo ? (
          <span className="setupIssue">
            The demo workers have no Docker access. Connect a trusted Docker worker and select it
            before building.
          </span>
        ) : !worker && !accepting.length ? (
          <span className="setupIssue">
            No built-in worker is accepting jobs. Check Operations or select a connected worker.
          </span>
        ) : worker && !worker.includes('/') && !named?.online ? (
          <span className="setupIssue">
            The selected worker is offline. A queued build will wait for it.
          </span>
        ) : null}
        {image && (
          <details className="dependencyGuide">
            <summary>Check offline dependencies on the worker</summary>
            <p>
              Preload <code>{image}</code> on every eligible worker. The controller checks tracked
              files only.
            </p>
            {command && (
              <>
                <p>
                  For a workflow with <code>cache</code>, extract the reviewed module at{' '}
                  <code>{revision.slice(0, 10)}</code> into <code>./snapshot</code>. Run this as the
                  worker account.
                </p>
                <code className="dependencyCommand">{command}</code>
                <p>
                  A missing entry needs <code>worker prepare deps</code>. Add <code>--verify</code>{' '}
                  to the doctor command to resolve dependencies offline for a trusted snapshot.
                </p>
              </>
            )}
          </details>
        )}
      </div>
    </section>
  )
}
