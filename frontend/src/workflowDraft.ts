export interface Draft {
  module: string
  stack: string
  marker: string
  image: string
  yaml: string
  note: string
  commands: string[]
  cache: string
  inputs: string[]
}

export type Changes = Pick<Draft, 'image' | 'commands' | 'cache'>

const utf8 = new TextEncoder()
const bytes = (text: string) => utf8.encode(text).length
const imagePattern = /^[a-z0-9][a-z0-9._/:-]*(@sha256:[a-f0-9]{64})?$/
export const profiles = ['npm', 'pip', 'go', 'maven', 'gradle', 'cargo']

// JSON string scalars keep comments, colons and newlines inside a single
// YAML value. Always use a short generated name, never the entered script.
export function buildDraft(draft: Draft, edit?: Changes) {
  if (!edit) return { yaml: draft.yaml, image: draft.image, issue: '' }
  const { image, commands, cache } = edit
  function invalid(issue: string) {
    return { yaml: '', image, issue }
  }
  if (!imagePattern.test(image) || image.length > 255 || /[\r\n]/.test(image))
    return invalid('Enter a lowercase Docker image reference of up to 255 characters.')
  if (cache && !profiles.includes(cache)) return invalid('Select a supported cache profile.')
  if (commands.length < 1 || commands.length > 24) return invalid('Use 1 to 24 steps.')
  const lines = ['version: 1', 'image: ' + JSON.stringify(image)]
  if (cache) lines.push('cache: ' + cache)
  lines.push('steps:')
  let total = 0
  for (const [i, script] of commands.entries()) {
    const label = 'Step ' + (i + 1)
    if (!script.trim() || script.includes('\0')) return invalid(label + ' needs a valid command.')
    total += bytes(script) + bytes(label)
    lines.push('  - name: ' + label, '    run: ' + JSON.stringify(script))
  }
  if (total > 12000) return invalid('Step names and commands exceed 12,000 UTF-8 bytes.')
  const yaml = lines.join('\n') + '\n'
  if (bytes(yaml) > 16384) return invalid('The exported workflow exceeds 16 KiB.')
  return { yaml, image, issue: '' }
}
