import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { adminApi, type AdminSettingsPatch } from '../../adminApi'
import { setAnnouncement } from '../../modstate'
import type { AdminSettings, ModerationProvider, TestResult } from '../../types'
import { Notice, useLoader, useNotice } from './shared'

const MAX_ANNOUNCEMENT = 500
const DEFAULT_OPENROUTER_MODEL = 'google/gemma-4-26b-a4b-it:free'
const DEFAULT_GEMINI_MODEL = 'gemma-4-26b-a4b-it'
const DEFAULT_WORKERS_AI_MODEL = '@cf/google/gemma-4-26b-a4b-it'
const PROVIDER_NAMES: Record<ModerationProvider, string> = {
  workers_ai: 'Cloudflare Workers AI (free daily allocation)',
  openrouter: 'OpenRouter (free models)',
  gemini: 'Google AI Studio (Gemini API free tier)',
}

interface Draft {
  moderation_enabled: boolean
  moderation_provider: ModerationProvider
  moderation_fallback: boolean
  moderation_model: string
  openrouter_daily_limit: string
  openrouter_zero_retention: boolean
  gemini_model: string
  gemini_daily_limit: string
  workers_ai_model: string
  workers_ai_daily_limit: string
  moderation_batch_size: string
  moderation_batch_wait_seconds: string
  moderation_mode: 'async' | 'block'
  hide_flagged: boolean
  strike_threshold: string
  suspension_hours: string
  ban_threshold: string
  registration_open: boolean
}

type TestKey = 'primary' | ModerationProvider

function toDraft(s: AdminSettings): Draft {
  return {
    moderation_enabled: s.moderation_enabled,
    moderation_provider: s.moderation_provider,
    moderation_fallback: s.moderation_fallback,
    moderation_model: s.moderation_model,
    openrouter_daily_limit: String(s.openrouter_daily_limit),
    openrouter_zero_retention: s.openrouter_zero_retention,
    gemini_model: s.gemini_model,
    gemini_daily_limit: String(s.gemini_daily_limit),
    workers_ai_model: s.workers_ai_model ?? DEFAULT_WORKERS_AI_MODEL,
    workers_ai_daily_limit: String(s.workers_ai_daily_limit ?? 0),
    moderation_batch_size: String(s.moderation_batch_size),
    moderation_batch_wait_seconds: String(s.moderation_batch_wait_seconds),
    moderation_mode: s.moderation_mode,
    hide_flagged: s.hide_flagged,
    strike_threshold: String(s.strike_threshold),
    suspension_hours: String(s.suspension_hours),
    ban_threshold: String(s.ban_threshold),
    registration_open: s.registration_open,
  }
}

function toInt(value: string, label: string, min: number, max = Number.MAX_SAFE_INTEGER): number {
  const n = Number(value)
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(max === Number.MAX_SAFE_INTEGER ? `${label} must be a whole number of at least ${min}` : `${label} must be a whole number from ${min} to ${max}`)
  }
  return n
}

export function SettingsTab() {
  const settings = useLoader(() => adminApi.settings(), [])
  const [draft, setDraft] = useState<Draft | null>(null)
  const [openrouterKey, setOpenrouterKey] = useState('')
  const [geminiKey, setGeminiKey] = useState('')
  const [announcement, setAnnouncementText] = useState('')
  const [saving, setSaving] = useState(false)
  const [tests, setTests] = useState<Partial<Record<TestKey, TestResult>>>({})
  const [testing, setTesting] = useState<TestKey | null>(null)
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

  const resetAfterSave = () => {
    setOpenrouterKey('')
    setGeminiKey('')
    setTests({})
  }

  const save = async (e: FormEvent) => {
    e.preventDefault()
    setSaving(true)
    setNotice(null)
    try {
      const patch: AdminSettingsPatch = {
        moderation_enabled: draft.moderation_enabled,
        moderation_provider: draft.moderation_provider,
        moderation_fallback: draft.moderation_fallback,
        moderation_model: draft.moderation_model.trim() || DEFAULT_OPENROUTER_MODEL,
        openrouter_daily_limit: toInt(draft.openrouter_daily_limit, 'OpenRouter daily budget', 0),
        openrouter_zero_retention: draft.openrouter_zero_retention,
        gemini_model: draft.gemini_model.trim() || DEFAULT_GEMINI_MODEL,
        gemini_daily_limit: toInt(draft.gemini_daily_limit, 'Google AI Studio daily budget', 0),
        moderation_batch_size: toInt(draft.moderation_batch_size, 'Batch size', 1, 25),
        moderation_batch_wait_seconds: toInt(draft.moderation_batch_wait_seconds, 'Max batch wait', 0, 300),
        moderation_mode: draft.moderation_mode,
        hide_flagged: draft.hide_flagged,
        strike_threshold: toInt(draft.strike_threshold, 'Strike threshold', 0),
        suspension_hours: toInt(draft.suspension_hours, 'Suspension hours', 1),
        ban_threshold: toInt(draft.ban_threshold, 'Ban threshold', 0),
        registration_open: draft.registration_open,
      }
      // Only the Cloudflare backend knows these keys (the Node server rejects unknown settings).
      if (current.workers_ai_available) {
        Object.assign(patch, {
          workers_ai_model: draft.workers_ai_model.trim() || DEFAULT_WORKERS_AI_MODEL,
          workers_ai_daily_limit: toInt(draft.workers_ai_daily_limit, 'Workers AI daily budget', 0),
        })
      }
      if (openrouterKey.trim()) patch.openrouter_api_key = openrouterKey.trim()
      if (geminiKey.trim()) patch.gemini_api_key = geminiKey.trim()
      await adminApi.saveSettings(patch)
      resetAfterSave()
      ok('Settings saved')
      settings.reload()
    } catch (err) {
      fail(err)
    } finally {
      setSaving(false)
    }
  }

  const clearKey = async (provider: ModerationProvider) => {
    setNotice(null)
    try {
      await adminApi.saveSettings(provider === 'openrouter' ? { openrouter_api_key: '' } : { gemini_api_key: '' })
      if (provider === 'openrouter') setOpenrouterKey('')
      else setGeminiKey('')
      setTests({})
      ok(`${(PROVIDER_NAMES[provider] ?? provider).split(' (')[0]} API key cleared`)
      settings.reload()
    } catch (err) {
      fail(err)
    }
  }

  const runTest = async (key: TestKey) => {
    setTesting(key)
    setTests((t) => ({ ...t, [key]: undefined }))
    try {
      const result = await adminApi.testConnection(key === 'primary' ? undefined : key)
      setTests((t) => ({ ...t, [key]: result }))
    } catch (err) {
      setTests((t) => ({
        ...t,
        [key]: { ok: false, error: err instanceof Error ? err.message : 'Test failed', latencyMs: 0 },
      }))
    } finally {
      setTesting(null)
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

  const providerLabel = (p: ModerationProvider) => (PROVIDER_NAMES[p] ?? String(p)).split(' (')[0]
  const primaryName = providerLabel(draft.moderation_provider)
  const hasWorkersAi = !!current.workers_ai_available || draft.moderation_provider === 'workers_ai'
  const fallbackNames = ((hasWorkersAi ? ['workers_ai', 'openrouter', 'gemini'] : ['openrouter', 'gemini']) as ModerationProvider[])
    .filter((p) => p !== draft.moderation_provider).map(providerLabel).join(', then ')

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

        <div className="field-grid">
          <label className="field">
            <span className="label">Primary provider</span>
            <select
              className="input"
              data-testid="admin-provider-select"
              value={draft.moderation_provider}
              onChange={(e) => set('moderation_provider', e.target.value as ModerationProvider)}
            >
              {hasWorkersAi && <option value="workers_ai">Cloudflare Workers AI (built in, no key)</option>}
              <option value="openrouter">OpenRouter (free models)</option>
              <option value="gemini">Google AI Studio (Gemini API free tier)</option>
            </select>
            <span className="help-text">Used first for every batch. Both providers cost nothing with the free models below.</span>
          </label>
          <div className="field">
            <span className="label">Primary connection</span>
            <div className="btn-row">
              <button
                type="button"
                className="btn"
                data-testid="admin-test-connection"
                disabled={testing !== null}
                onClick={() => void runTest('primary')}
              >
                {testing === 'primary' ? 'Testing...' : `Test primary (${primaryName})`}
              </button>
            </div>
            <TestOutcome result={tests.primary} testid="admin-test-result" />
          </div>
        </div>

        <Toggle
          label="Fall back to other providers when the primary is rate-limited or out of quota"
          help={`If ${primaryName} is unavailable, batches go to ${fallbackNames} (any that are configured).`}
          checked={draft.moderation_fallback}
          onChange={(v) => set('moderation_fallback', v)}
        />

        <div className="provider-grid">
          {hasWorkersAi && (
            <ProviderCard
              title="Cloudflare Workers AI"
              badge={draft.moderation_provider === 'workers_ai' ? 'Primary' : undefined}
              footer={
                <TestRow
                  testid="admin-test-workers_ai"
                  label="Test Workers AI"
                  busy={testing === 'workers_ai'}
                  onTest={() => void runTest('workers_ai')}
                  result={tests.workers_ai}
                  resultTestid="admin-test-result-workers_ai"
                />
              }
            >
              <p className="help-text">
                Built into this Cloudflare deployment: no API key needed, and messages stay inside Cloudflare. Uses the free daily
                Workers AI allocation (resets 00:00 UTC); when it runs out, batches fall back to the providers below.
              </p>
              <label className="field">
                <span className="label">Model</span>
                <input
                  className="input"
                  data-testid="admin-workers-ai-model"
                  value={draft.workers_ai_model}
                  onChange={(e) => set('workers_ai_model', e.target.value)}
                />
                <span className="help-text">A Workers AI model ID, e.g. <code>{DEFAULT_WORKERS_AI_MODEL}</code>.</span>
              </label>
              <label className="field">
                <span className="label">Daily request budget</span>
                <input
                  className="input"
                  type="number"
                  min={0}
                  data-testid="admin-workers-ai-budget"
                  value={draft.workers_ai_daily_limit}
                  onChange={(e) => set('workers_ai_daily_limit', e.target.value)}
                />
                <span className="help-text">0 = no local limit (Cloudflare's free allocation still applies).</span>
              </label>
            </ProviderCard>
          )}
          <ProviderCard
            title="OpenRouter"
            badge={draft.moderation_provider === 'openrouter' ? 'Primary' : undefined}
            footer={
              <TestRow
                testid="admin-test-openrouter"
                label="Test OpenRouter"
                busy={testing === 'openrouter'}
                onTest={() => void runTest('openrouter')}
                result={tests.openrouter}
                resultTestid="admin-test-result-openrouter"
              />
            }
          >
            <label className="field">
              <span className="label">API key</span>
              <div className="key-row">
                <input
                  className="input"
                  type="password"
                  data-testid="admin-key-input"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={current.openrouter_key_set ? 'Enter a new key to replace it' : 'sk-or-...'}
                  value={openrouterKey}
                  onChange={(e) => setOpenrouterKey(e.target.value)}
                />
                {current.openrouter_key_set && (
                  <button type="button" className="btn small danger" data-testid="admin-key-clear" onClick={() => void clearKey('openrouter')}>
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
                  'No key set.'
                )}{' '}
                Write-only: never shown in full.
              </span>
            </label>

            <label className="field">
              <span className="label">Model</span>
              <input
                className="input"
                data-testid="admin-model-input"
                value={draft.moderation_model}
                onChange={(e) => set('moderation_model', e.target.value)}
              />
              <span className="help-text">
                Any OpenRouter model ID. IDs ending in <code>:free</code> cost nothing; free accounts get ~20 requests/min and ~50/day.
              </span>
            </label>

            <label className="field">
              <span className="label">Daily request budget</span>
              <input
                className="input"
                type="number"
                min={0}
                data-testid="admin-openrouter-budget"
                value={draft.openrouter_daily_limit}
                onChange={(e) => set('openrouter_daily_limit', e.target.value)}
              />
              <span className="help-text">Requests per UTC day the server will send. Free accounts: 50. 0 = no local limit.</span>
            </label>

            <Toggle
              label="Zero data retention only"
              help="Only route to providers that don't store prompts. Most free endpoints don't qualify, so turning this on can stop free models from working."
              checked={draft.openrouter_zero_retention}
              onChange={(v) => set('openrouter_zero_retention', v)}
            />
          </ProviderCard>

          <ProviderCard
            title="Google AI Studio"
            badge={draft.moderation_provider === 'gemini' ? 'Primary' : undefined}
            footer={
              <TestRow
                testid="admin-test-gemini"
                label="Test Google AI Studio"
                busy={testing === 'gemini'}
                onTest={() => void runTest('gemini')}
                result={tests.gemini}
                resultTestid="admin-test-result-gemini"
              />
            }
          >
            <label className="field">
              <span className="label">API key</span>
              <div className="key-row">
                <input
                  className="input"
                  type="password"
                  data-testid="admin-gemini-key-input"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={current.gemini_key_set ? 'Enter a new key to replace it' : 'AIza...'}
                  value={geminiKey}
                  onChange={(e) => setGeminiKey(e.target.value)}
                />
                {current.gemini_key_set && (
                  <button type="button" className="btn small danger" data-testid="admin-gemini-key-clear" onClick={() => void clearKey('gemini')}>
                    Clear
                  </button>
                )}
              </div>
              <span className="help-text">
                {current.gemini_key_set ? (
                  <>
                    Key set: <code>{current.gemini_key_hint}</code>.{' '}
                  </>
                ) : (
                  'No key set. '
                )}
                <a href="https://aistudio.google.com/app/apikey" target="_blank" rel="noopener noreferrer">
                  Get a free key at aistudio.google.com — no billing needed
                </a>
              </span>
            </label>

            <label className="field">
              <span className="label">Model</span>
              <input
                className="input"
                data-testid="admin-gemini-model-input"
                value={draft.gemini_model}
                onChange={(e) => set('gemini_model', e.target.value)}
              />
              <span className="help-text">Gemini API model ID. Default: <code>{DEFAULT_GEMINI_MODEL}</code>.</span>
            </label>

            <label className="field">
              <span className="label">Daily request budget</span>
              <input
                className="input"
                type="number"
                min={0}
                data-testid="admin-gemini-budget"
                value={draft.gemini_daily_limit}
                onChange={(e) => set('gemini_daily_limit', e.target.value)}
              />
              <span className="help-text">0 = rely on Google's limits (see your limits in AI Studio). Set a number to cap requests locally.</span>
            </label>
          </ProviderCard>
        </div>

        <div className="subsection">
          <h4 className="subhead">Batching</h4>
          <p className="help-text">
            Several messages are classified in one request, so a 50-request daily quota covers ~500 messages. Flagged messages are
            hidden after the batch is scanned (a few seconds' delay).
          </p>
          <div className="field-grid">
            <label className="field">
              <span className="label">Batch size</span>
              <input
                className="input"
                type="number"
                min={1}
                max={25}
                data-testid="admin-batch-size"
                value={draft.moderation_batch_size}
                onChange={(e) => set('moderation_batch_size', e.target.value)}
              />
              <span className="help-text">Messages per request, 1–25.</span>
            </label>
            <label className="field">
              <span className="label">Max wait (seconds)</span>
              <input
                className="input"
                type="number"
                min={0}
                max={300}
                data-testid="admin-batch-wait"
                value={draft.moderation_batch_wait_seconds}
                onChange={(e) => set('moderation_batch_wait_seconds', e.target.value)}
              />
              <span className="help-text">Longest a message waits for others to fill its batch. 0 = send right away.</span>
            </label>
          </div>
        </div>

        <div className="privacy-note" role="note" data-testid="admin-privacy-note">
          <strong>Privacy.</strong> Free tiers may log or train on what you send. Google's free tier may use prompts to improve its
          products (and isn't permitted for serving users in the EEA, UK or Switzerland). Tell your users, and avoid sending sensitive
          data.
        </div>

        <div className="subsection">
          <h4 className="subhead">Enforcement</h4>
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

function ProviderCard({ title, badge, children, footer }: { title: string; badge?: string; children: ReactNode; footer: ReactNode }) {
  return (
    <div className="provider-card">
      <div className="panel-head">
        <h4 className="subhead">{title}</h4>
        {badge && <span className="status-chip ok">{badge}</span>}
      </div>
      {children}
      {footer}
    </div>
  )
}

function TestRow({
  testid,
  label,
  busy,
  onTest,
  result,
  resultTestid,
}: {
  testid: string
  label: string
  busy: boolean
  onTest: () => void
  result: TestResult | undefined
  resultTestid: string
}) {
  return (
    <div className="test-row">
      <button type="button" className="btn small" data-testid={testid} disabled={busy} onClick={onTest}>
        {busy ? 'Testing...' : label}
      </button>
      <TestOutcome result={result} testid={resultTestid} />
    </div>
  )
}

function TestOutcome({ result, testid }: { result: TestResult | undefined; testid: string }) {
  if (!result) return null
  const text = result.ok
    ? `OK · ${result.model ?? ''} · ${result.latencyMs} ms`
    : `Failed${result.error ? `: ${result.error}` : ''}${result.latencyMs ? ` · ${result.latencyMs} ms` : ''}`
  return (
    <span className={result.ok ? 'test-result ok' : 'test-result fail'} data-testid={testid} data-ok={result.ok}>
      {text}
    </span>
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
