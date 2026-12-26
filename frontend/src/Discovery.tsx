import { useState } from 'react'
import { zipSync, strToU8 } from 'fflate'
import { Download, ScanSearch } from 'lucide-react'
import { apiFetch } from './api'
import './discovery.css'

import { DraftEditor } from './DraftEditor'
import { buildDraft, type Draft, type Changes } from './workflowDraft'

export interface Report {
  revision: string
  drafts: Draft[]
  existing: string[]
}

export async function analyzeRepository(form: HTMLFormElement) {
  const data = new FormData(form)
  const res = await apiFetch('/api/admin/sources/analyze', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      origin: data.get('origin'),
      branch: data.get('branch'),
      module: data.get('module'),
      username: data.get('gitUser'),
      token: data.get('gitToken'),
    }),
  })
  const messages: Record<number, string> = {
    400: 'Check the HTTPS URL, branch, build directory and credentials.',
    403: 'Use a Git host allowed by the server.',
    413: 'Too many project directories or too much metadata. Narrow the build directory or configure manually.',
    429: 'Both analysis slots are busy. Try again shortly.',
    503: 'Could not read the branch. Check the URL, read access and certificate.',
  }
  if (!res.ok) throw Error(messages[res.status] ?? 'Could not analyze the repository.')
  return (await res.json()) as Report
}

export function Discovery({
  report,
  disabled,
  analyze,
}: {
  report?: Report
  disabled: boolean
  analyze: (form: HTMLFormElement) => void
}) {
  const [index, select] = useState(0)
  const [applied, apply] = useState(false)
  const [edits, setEdits] = useState<Record<number, Changes | undefined>>({})
  const draft = report?.drafts[index]
  const preview = draft && buildDraft(draft, edits[index])
  function update(next?: Changes) {
    setEdits({ ...edits, [index]: next })
    apply(false)
  }
  function download(form: HTMLFormElement) {
    if (!draft || !preview || preview.issue) return
    const link = document.createElement('a')
    // Browsers may drop the leading dot from a standalone download.
    const path = (draft.module === '.' ? '' : draft.module + '/') + '.flowkernel.yml'
    const archive = zipSync({ [path]: strToU8(preview.yaml) })
    link.href = URL.createObjectURL(
      new Blob([new Uint8Array(archive)], { type: 'application/zip' }),
    )
    link.download = 'flowkernel-workflow.zip'
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(link.href), 30000)
    form.querySelector<HTMLInputElement>('[name=module]')!.value = draft.module
    form.querySelector<HTMLInputElement>('[name=image]')!.value = preview.image
    apply(true)
  }
  return (
    <div className="discovery">
      <div className="scanHead">
        <button type="button" disabled={disabled} onClick={(e) => analyze(e.currentTarget.form!)}>
          <ScanSearch size={17} />
          Analyze repository
        </button>
        <small>
          Only the URL and branch are needed for a public repository. Analysis does not run code or
          register the project.
        </small>
      </div>
      {report && (
        <>
          <p role="status">
            {report.drafts.length} workflow {report.drafts.length === 1 ? 'draft' : 'drafts'} ·
            Commit <code title={report.revision}>{report.revision.slice(0, 12)}</code>
          </p>
          {report.existing.length > 0 && (
            <p>
              Existing workflows kept in{' '}
              {report.existing.map((dir) => (dir === '.' ? 'the root' : dir)).join(', ')}. Review
              their image before registering.
            </p>
          )}
          {!report.existing.length && !draft && (
            <p>
              No supported build files found. Check the branch and directory or configure manually.
            </p>
          )}
          {draft && preview && (
            <>
              <label>
                Detected project
                <select
                  disabled={disabled}
                  value={index}
                  onChange={(e) => {
                    select(Number(e.target.value))
                    apply(false)
                  }}
                >
                  {report.drafts.map((item, i) => (
                    <option value={i} key={i}>
                      {item.stack} · {item.module === '.' ? 'Root' : item.module} / {item.marker}
                    </option>
                  ))}
                </select>
              </label>
              <DraftEditor
                key={index}
                value={edits[index] ?? draft}
                modified={!!edits[index]}
                update={update}
              />
              <div className="scanPreview">
                <div>
                  <strong>.flowkernel.yml</strong>
                  {preview.issue ? <p role="alert">{preview.issue}</p> : <pre>{preview.yaml}</pre>}
                </div>
                <div>
                  <strong>Why {draft.stack}?</strong>
                  <ul className="draftEvidence">
                    {draft.inputs.map((path) => (
                      <li key={path}>
                        <code>{path}</code>
                      </li>
                    ))}
                  </ul>
                  <strong>Before building</strong>
                  <p>{draft.note}</p>
                  <p>Docker steps run offline. Preload the image on a trusted worker.</p>
                </div>
              </div>
              <button
                type="button"
                disabled={disabled || !!preview.issue}
                onClick={(e) => download(e.currentTarget.form!)}
              >
                <Download size={16} /> Download ZIP &amp; fill settings
              </button>
              <p role="status">
                {applied ? 'Settings filled. ' : ''}Extract at the repository root. Review and
                commit <code>{draft.module === '.' ? '' : draft.module + '/'}.flowkernel.yml</code>{' '}
                on the selected branch. Keep the image identical in both places. Register separately
                when ready.
              </p>
            </>
          )}
        </>
      )}
    </div>
  )
}
