import { useEffect, useState } from 'react'
import { KEYWORD_MAX, parseKeywords, setNotifSettings, useNotifSettings } from '../../notifications/settings'

// ---- emoji ---- Settings -> Notifications -> "Keyword alerts". Stored in the notification settings (per browser).
export function KeywordAlerts() {
  const { keywords } = useNotifSettings()
  const stored = keywords.join(', ')
  const [draft, setDraft] = useState(stored)
  useEffect(() => setDraft(stored), [stored])

  const commit = () => {
    setNotifSettings({ keywords: parseKeywords(draft) })
    setDraft(parseKeywords(draft).join(', '))
  }
  const count = parseKeywords(draft).length

  return (
    <div className="settings-block">
      <h4 className="settings-h2">Keyword alerts</h4>
      <label className="field">
        <span className="label">Words to alert me about (comma separated)</span>
        <input
          type="text"
          className="input"
          data-testid="settings-keywords"
          value={draft}
          placeholder="deploy, lunch, oncall"
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit()
          }}
        />
      </label>
      <span className="field-hint">
        A message containing one of these words (whole word, any capitalisation) notifies you like a mention, even in
        chats set to mentions only. Muted chats stay silent. {count}/{KEYWORD_MAX} words.
      </span>
    </div>
  )
}
