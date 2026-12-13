/// <reference types="vite/client" />
import { useState } from 'react'
import { Download, PackageOpen } from 'lucide-react'
import { strToU8, zipSync } from 'fflate'
import './starters.css'

// Only ship reviewed source files. Never glob a whole developer checkout.
const files = import.meta.glob<string>(
  [
    '../../examples/ci/{c,cpp,java,node,python,dag}/.flowkernel.yml',
    '../../examples/ci/c/main.c',
    '../../examples/ci/cpp/main.cpp',
    '../../examples/ci/java/Main.java',
    '../../examples/ci/node/{build,page,page.test}.mjs',
    '../../examples/ci/python/test_example.py',
    '../../examples/ci/dag/check.py',
  ],
  { query: '?raw', import: 'default', eager: true },
)
const choices = [
  ['c', 'C17'],
  ['cpp', 'C++20'],
  ['java', 'Java'],
  ['node', 'Node.js'],
  ['python', 'Python'],
  ['dag', 'Parallel checks'],
]

export function Starters({ back }: { back: () => void }) {
  const [id, setId] = useState('node')
  const prefix = '../../examples/ci/' + id + '/'
  const workflow = files[prefix + '.flowkernel.yml']
  const contents = Object.entries(files).filter(([name]) => name.startsWith(prefix))
  const image = workflow.match(/^image: (.+)$/m)?.[1]
  const artifact = workflow.match(/^artifact: (.+)$/m)?.[1]
  function download() {
    const entries = contents.map(([name, text]) => [name.slice(prefix.length), strToU8(text)])
    const bytes = zipSync(Object.fromEntries(entries))
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'application/zip' }))
    link.download = 'flowkernel-' + id + '.zip'
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(link.href), 30000)
  }
  return (
    <section className="starters" aria-label="Starter projects">
      <div className="firstTop">
        <small>STARTER PROJECTS</small>
        <button onClick={back}>Back to guide</button>
      </div>
      <h1>Start with a workflow</h1>
      <p>
        Download a complete example for your own Git repository. Each ZIP includes the source and a{' '}
        <code>.flowkernel.yml</code> file.
      </p>
      <div className="starterChoices">
        {choices.map(([key, label]) => (
          <button key={key} aria-pressed={key === id} onClick={() => setId(key)}>
            {label}
          </button>
        ))}
      </div>
      <div className="starterGrid">
        <div className="starterCode">
          <strong>.flowkernel.yml</strong>
          <pre>{workflow}</pre>
        </div>
        <div className="starterDetails">
          <h2>
            <PackageOpen size={19} /> Project files
          </h2>
          {contents.map(([file]) => (
            <code key={file}>{file.slice(prefix.length)}</code>
          ))}
          <p>
            Result · <strong>{artifact || 'Logs only'}</strong>
          </p>
          <button className="primary" onClick={download}>
            <Download size={16} /> Download ZIP
          </button>
        </div>
      </div>
      <h2>Run on a Docker worker</h2>
      <p>
        Extract into an empty repository and commit all files, including the hidden workflow.
        Preload <code>{image}</code> on a trusted Docker worker. Register the repository with that
        exact image and module <code>.</code> in FlowKernel. The demo workers cannot run Docker
        workflows.
      </p>
    </section>
  )
}
