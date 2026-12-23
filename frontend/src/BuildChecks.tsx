import { useState } from 'react'
import { FileSearch } from 'lucide-react'
import { checkManifest } from './buildApi'
import { localReadiness } from './readiness'
import type { Worker } from './useDashboard'

type Props = {
  source: string
  revision: string
  image: string
  worker: string
  workers: Worker[]
  demo: boolean
  disabled: boolean
}

export function BuildChecks({ source, revision, image, worker, workers, demo, disabled }: Props) {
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
  const localDemo = demo && !worker && image
  const named = workers.find((w) => w.name === worker)
  return (
    <section className="buildChecks" aria-label="Build setup">
      <button type="button" disabled={disabled || checking || !revision} onClick={check}>
        <FileSearch size={16} />
        {checking ? 'Checking files…' : 'Check setup'}
      </button>
      <div aria-live="polite">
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
          <span>
            Review the YAML, preload <code>{image}</code> and prepare dependencies offline. This
            check cannot inspect the worker’s images.
          </span>
        )}
      </div>
    </section>
  )
}
