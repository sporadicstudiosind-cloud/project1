import { useEffect, useState, type FormEvent } from 'react'
import { adminApi, type AdminSettingsPatch } from '../../adminApi'
import { setAnnouncement } from '../../modstate'
import type { AdminSettings, TestResult } from '../../types'
import { Notice, useLoader, useNotice } from './shared'

const MAX_ANNOUNCEMENT = 500

interface Draft {
  moderation_enabled: boolean
  moderation_model: string
  moderation_mode: 'async' | 'block'
  hide_flagged: boolean
  strike_threshold: string
  suspension_hours: string
  ban_threshold: string
  registration_open: boolean
}

function toDraft(s: AdminSettings): Draft {
  return {
    moderation_enabled: s.moderation_enabled,
    moderation_model: s.moderation_model,
    moderation_mode: s.moderation_mode,
    hide_flagged: s.hide_flagged,
    strike_threshold: String(s.strike_threshold),
    suspension_hours: String(s.suspension_hours),
    ban_threshold: String(s.ban_threshold),
    registration_open: s.registration_open,
  }
}

function toInt(value: string, label: string, min: number): number {
  const n = Number(value)
  if (!Number.isInteger(n) || n < min) throw new Error(`${label} must be a whole number of at least ${min}`)
  return n
}

export function SettingsTab() {
  const settings = useLoader(() => adminApi.settings(), [])
  const [draft, setDraft] = useState<Draft | null>(null)
  const [apiKey, setApiKey] = useState('')
  const [announcement, setAnnouncementText] = useState('')
  const [saving, setSaving] = useState(false)
  const [test, setTest] = useState<TestResult | null>(null)
  const [testing, setTesting] = useState(false)
  const { notice, setNotice, ok, fail } = useNotice()

  useEffect(() => {
    if (!settings.data) return
    setDraft(toDraft(settings.data))
    setAnnouncementText(settings.data.announcement)
  }, [settings.data])

  if (settings.error) return <div className="form-error">{settings.error}</div>
  if (!settings.data || !draft) return <div className="muted-text">Loading settings...</div>
  const current = settings.data

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => (d ? { ...d, [key]: value } : d))

  const save = async (e: FormEvent) => {
    e.preventDefault()
    setSaving(true)
    setNotice(null)
    try {
      const patch: AdminSettingsPatch = {
        moderation_enabled: draft.moderation_enabled,
        moderation_model: draft.moderation_model.trim() || 'openai/gpt-oss-safeguard-20b',
        moderation_mode: draft.moderation_mode,
        hide_flagged: draft.hide_flagged,
        strike_threshold: toInt(draft.strike_threshold, 'Strike threshold', 0),
        suspension_hours: toInt(draft.suspension_hours, 'Suspension hours', 1),
        ban_threshold: toInt(draft.ban_threshold, 'Ban threshold', 0),
        registration_open: draft.registration_open,
      }
      if (apiKey.trim()) patch.openrouter_api_key = apiKey.trim()
      await adminApi.saveSettings(patch)
      setApiKey('')
      setTest(null)
      ok('Settings saved')
      settings.reload()
    } catch (err) {
      fail(err)
    } finally {
      setSaving(false)
    }
  }

  const clearKey = async () => {
    setNotice(null)
    try {
      await adminApi.saveSettings({ openrouter_api_key: '' })
      setApiKey('')
      setTest(null)
      ok('API key cleared')
      settings.reload()
    } catch (err) {
      fail(err)
    }
  }

  const runTest = async () => {
    setTesting(true)
    setTest(null)
    try {
      setTest(await adminApi.testSettings())
    } catch (err) {
      setTest({ ok: false, error: err instanceof Error ? err.message : 'Test failed', latencyMs: 0 })
    } finally {
      setTesting(false)
    }
  }

  const broadcast = async () => {
    const text = announcement.trim()
    if (!text) return
    setNotice(null)
    try {
      await adminApi.broadcast(text)
      setAnnouncement(text)
      ok('Announcement broadcast to everyone')
      settings.reload()
    } catch (err) {
      fail(err)
    }
  }

  const clearAnnouncement = async () => {
    setNotice(null)
    try {
      await adminApi.saveSettings({ announcement: '' })
      setAnnouncementText('')
      setAnnouncement('')
      ok('Announcement cleared')
      settings.reload()
    } catch (err) {
      fail(err)
    }
  }

  return (
    <form className="admin-settings" onSubmit={save}>
      <section className="admin-panel">
        <h3>AI moderation</h3>
        <Toggle
          label="Moderation enabled"
          help="Scan new and edited messages with the AI classifier."
          checked={draft.moderation_enabled}
          onChange={(v) => set('moderation_enabled', v)}
        />

        <div className="field">
          <span className="label">OpenRouter API key</span>
          <div className="key-row">
            <input
              className="input"
              type="password"
              data-testid="admin-key-input"
              autoComplete="off"
              spellCheck={false}
              placeholder={current.openrouter_key_set ? 'Enter a new key to replace it' : 'sk-or-...'}
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
            />
            {current.openrouter_key_set && (
              <button type="button" className="btn small danger" data-testid="admin-key-clear" onClick={() => void clearKey()}>
                Clear
              </button>
            )}
          </div>
          <span className="help-text">
            {current.openrouter_key_set ? (
              <>
                Key set: <code>{current.openrouter_key_hint}</code>
              </>
            ) : (
              'No key set. Moderation is inactive until one is added.'
            )}{' '}
            The key is write-only and never shown in full.
          </span>
        </div>

        <label className="field">
          <span className="label">Model</span>
          <input
            className="input"
            data-testid="admin-model-input"
            value={draft.moderation_model}
            onChange={(e) => set('moderation_model', e.target.value)}
          />
          <span className="help-text">
            Any OpenRouter model that supports structured JSON output. Default is <code>openai/gpt-oss-safeguard-20b</code>, a
            safety-classifier model. Changes apply to the next scanned message.
          </span>
        </label>

        <label className="field">
          <span className="label">Mode</span>
          <select
            className="input"
            data-testid="admin-mode-select"
            value={draft.moderation_mode}
            onChange={(e) => set('moderation_mode', e.target.value as 'async' | 'block')}
          >
            <option value="async">Async: deliver, then scan</option>
            <option value="block">Block: scan before delivery</option>
          </select>
          <span className="help-text">
            {draft.moderation_mode === 'block'
              ? 'Messages wait for the scan. Flagged messages are stored but hidden, and the sender sees they were blocked.'
              : 'Messages are delivered immediately and scanned right after. Flagged ones are hidden shortly after.'}
          </span>
        </label>

        <Toggle
          label="Hide flagged messages from everyone else"
          help="When off, flagged messages stay visible while a moderator reviews them."
          checked={draft.hide_flagged}
          onChange={(v) => set('hide_flagged', v)}
        />

        <div className="field-grid">
          <label className="field">
            <span className="label">Strike threshold</span>
            <input className="input" type="number" min={0} value={draft.strike_threshold} onChange={(e) => set('strike_threshold', e.target.value)} />
            <span className="help-text">Auto-suspend at this many strikes. 0 disables.</span>
          </label>
          <label className="field">
            <span className="label">Suspension (hours)</span>
            <input className="input" type="number" min={1} value={draft.suspension_hours} onChange={(e) => set('suspension_hours', e.target.value)} />
            <span className="help-text">How long an automatic suspension lasts.</span>
          </label>
          <label className="field">
            <span className="label">Ban threshold</span>
            <input className="input" type="number" min={0} value={draft.ban_threshold} onChange={(e) => set('ban_threshold', e.target.value)} />
            <span className="help-text">Auto-ban at this many strikes. 0 disables.</span>
          </label>
        </div>
      </section>

      <section className="admin-panel">
        <h3>Access</h3>
        <Toggle
          label="Registration open"
          help="When off, only the first account can be created."
          checked={draft.registration_open}
          onChange={(v) => set('registration_open', v)}
        />
      </section>

      <section className="admin-panel">
        <h3>Connection test</h3>
        <p className="help-text">Tests the saved key and model. Save changes first.</p>
        <div className="row-between">
          <button type="button" className="btn" data-testid="admin-test-connection" disabled={testing} onClick={() => void runTest()}>
            {testing ? 'Testing...' : 'Test connection'}
          </button>
          {test && (
            <span className={test.ok ? 'test-result ok' : 'test-result fail'} data-testid="admin-test-result" data-ok={test.ok}>
              {test.ok
                ? `OK · ${test.model ?? draft.moderation_model} · ${test.latencyMs} ms`
                : `Failed${test.error ? `: ${test.error}` : ''}${test.latencyMs ? ` · ${test.latencyMs} ms` : ''}`}
            </span>
          )}
        </div>
      </section>

      <section className="admin-panel">
        <h3>Announcement</h3>
        <p className="help-text">Shown as a banner to every signed-in user. Each person can dismiss it.</p>
        <textarea
          className="input"
          data-testid="admin-announcement"
          rows={3}
          maxLength={MAX_ANNOUNCEMENT}
          placeholder="Scheduled maintenance tonight at 22:00 UTC"
          value={announcement}
          onChange={(e) => setAnnouncementText(e.target.value)}
        />
        <div className="row-between">
          <span className="muted-text">
            {announcement.length}/{MAX_ANNOUNCEMENT}
          </span>
          <div className="btn-row">
            <button type="button" className="btn" data-testid="admin-announcement-clear" onClick={() => void clearAnnouncement()} disabled={!current.announcement && !announcement}>
              Clear
            </button>
            <button type="button" className="btn primary" data-testid="admin-broadcast" onClick={() => void broadcast()} disabled={!announcement.trim()}>
              Broadcast
            </button>
          </div>
        </div>
      </section>

      <Notice notice={notice} />
      <div className="settings-save-bar">
        <button type="submit" className="btn primary" data-testid="admin-settings-save" disabled={saving}>
          {saving ? 'Saving...' : 'Save settings'}
        </button>
      </div>
    </form>
  )
}

function Toggle({ label, help, checked, onChange }: { label: string; help?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="toggle-row">
      <span className="toggle-text">
        <span className="label">{label}</span>
        {help && <span className="help-text">{help}</span>}
      </span>
      <input type="checkbox" className="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  )
}
