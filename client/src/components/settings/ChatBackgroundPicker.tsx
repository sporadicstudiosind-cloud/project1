import { CHAT_BGS, setChatBg, useChatBg } from '../../chatbg'

/** Settings → Appearance: pick a background pattern for the message area (saved on this device). */
export function ChatBackgroundPicker() {
  const current = useChatBg()
  return (
    <div className="stack-tight" data-testid="chat-bg-picker">
      <h4 className="settings-h2">Chat background</h4>
      <p className="field-hint">Patterns take their colours from your theme. Saved on this device.</p>
      <ul className="chatbg-grid" role="radiogroup" aria-label="Chat background">
        {CHAT_BGS.map((b) => (
          <li key={b.id}>
            <button
              type="button"
              role="radio"
              aria-checked={current === b.id}
              data-testid={`chat-bg-${b.id}`}
              className={`chatbg-opt${current === b.id ? ' is-on' : ''}`}
              onClick={() => setChatBg(b.id)}
            >
              <span className="chatbg-swatch" data-bg={b.id} aria-hidden="true" />
              {b.name}
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}
