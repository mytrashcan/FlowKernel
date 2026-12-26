import { profiles, type Changes } from './workflowDraft'

type Props = {
  value: Changes
  update: (next?: Changes) => void
  modified: boolean
}

export function DraftEditor({ value, update, modified }: Props) {
  const { image, cache, commands } = value
  function setCommands(next: string[]) {
    update({ image, cache, commands: next })
  }
  return (
    <details className="draftEditor">
      <summary>Edit suggested workflow{modified ? ' · Modified' : ''}</summary>
      <p>
        Edits stay in this tab. Download before changing repository settings or running analysis
        again. Never paste credentials into a command.
      </p>
      <label>
        Workflow image
        <input
          value={image}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.preventDefault()
          }}
          onChange={(event) => update({ image: event.target.value, cache, commands })}
        />
      </label>
      <label>
        Dependency cache
        <select
          value={cache}
          onChange={(event) => update({ image, cache: event.target.value, commands })}
        >
          <option value="">Disabled</option>
          {profiles.map((item) => (
            <option key={item} value={item}>
              {item}
            </option>
          ))}
        </select>
      </label>
      {commands.map((script, index) => (
        <div key={index} className="draftStep">
          <label>
            Command {index + 1}
            <textarea
              rows={3}
              spellCheck={false}
              value={script}
              onChange={(e) =>
                setCommands(commands.map((c, i) => (i === index ? e.target.value : c)))
              }
            />
          </label>
          <button
            type="button"
            aria-label={'Remove command ' + (index + 1)}
            disabled={commands.length === 1}
            onClick={() => setCommands(commands.filter((_, i) => i !== index))}
          >
            Remove
          </button>
        </div>
      ))}
      <div className="draftButtons">
        <button
          type="button"
          disabled={commands.length >= 24}
          onClick={() => setCommands([...commands, ''])}
        >
          Add command
        </button>
        <button type="button" disabled={!modified} onClick={() => update()}>
          Reset draft
        </button>
      </div>
    </details>
  )
}
