import { useEffect, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react'
import { NameAiCheckToggle } from './NameHolds' // ---- name holds ----
import { adminApi, type AdminSettingsPatch } from '../../adminApi'
import { setAnnouncement, useAnnouncement } from '../../modstate'
import { confirmDialog } from '../../ui'
import type { AdminSettings, Me, ModerationProvider, TestResult } from '../../types'
// ---- v4:CLIENT-ADMIN imports ----
import { can, isOwner } from './access'
// ---- end v4:CLIENT-ADMIN imports ----
import { Notice, StatusChip, useLoader, useNotice } from './shared'
import { KlipyKeyField } from './KlipyKeyField'
import { CustomEmojiAdmin } from './CustomEmojiAdmin'
import { ThemeAdmin } from './ThemeAdmin'
import { VoiceRetentionAdmin } from './VoiceRetentionAdmin' // ---- media ----
import { ImageScanAdmin } from './ImageScanAdmin' // ---- image scan ----
import { EditHistoryAdmin } from './EditHistoryAdmin' // ---- chatfx ----
import '../../themegallery.css'

const MAX_ANNOUNCEMENT = 500
const MAX_MAINTENANCE = 300
const MAX_WELCOME = 500
const MAX_APP_NAME = 40
const DEFAULT_APP_NAME = 'SillyChat'
const DEFAULT_ACCENT = '#6d5efc'
const DEFAULT_OPENROUTER_MODEL = 'google/gemma-4-26b-a4b-it:free'
const DEFAULT_GEMINI_MODEL = 'gemma-4-26b-a4b-it'
const DEFAULT_WORKERS_AI_MODEL = '@cf/google/gemma-4-26b-a4b-it'
const PROVIDER_NAMES: Record<ModerationProvider, string> = {
  workers_ai: 'Cloudflare Workers AI (free daily allocation)',
  openrouter: 'OpenRouter (free models)',
  gemini: 'Google AI Studio (Gemini API free tier)',
  groq: 'Groq (free tier)',
  cerebras: 'Cerebras (free tier)',
  mistral: 'Mistral (free tier)',
  github: 'GitHub Models (free tier)',
  custom: 'Custom OpenAI-compatible',
}

/** The three OpenAI-compatible free providers share one card layout. */
type CompatProvider = 'groq' | 'cerebras' | 'mistral' | 'github' | 'custom'
const COMPAT: { id: CompatProvider; title: string; defaultModel: string; placeholder: string; keyUrl: string; keyHost: string; hint: string }[] = [
  { id: 'groq', title: 'Groq', defaultModel: 'llama-3.3-70b-versatile', placeholder: 'gsk_...', keyUrl: 'https://console.groq.com/keys', keyHost: 'console.groq.com', hint: 'Free tier allows roughly 1,000 requests/day on this model; the default budget of 900 stays under it.' },
  { id: 'cerebras', title: 'Cerebras', defaultModel: 'llama3.1-8b', placeholder: 'csk-...', keyUrl: 'https://cloud.cerebras.ai', keyHost: 'cloud.cerebras.ai', hint: '0 = rely on Cerebras\' rate limits (429 responses pause the provider).' },
  { id: 'mistral', title: 'Mistral', defaultModel: 'mistral-small-latest', placeholder: 'Mistral API key', keyUrl: 'https://console.mistral.ai/api-keys', keyHost: 'console.mistral.ai', hint: '0 = rely on Mistral\'s rate limits (429 responses pause the provider).' },
  { id: 'github', title: 'GitHub Models', defaultModel: 'openai/gpt-4.1-mini', placeholder: 'github_pat_... (needs models:read)', keyUrl: 'https://github.com/settings/personal-access-tokens', keyHost: 'github.com', hint: '0 = rely on GitHub\'s rate limits. Free limits are small; good as an extra fallback.' },
  { id: 'custom', title: 'Custom (OpenAI-compatible)', defaultModel: '', placeholder: 'API key', keyUrl: 'https://github.com/cheahjs/free-llm-api-resources', keyHost: 'a list of free providers', hint: 'Any https endpoint that speaks /chat/completions: SambaNova, NVIDIA, Hugging Face router, Together, etc.' },
]
const COMPAT_IDS: CompatProvider[] = ['groq', 'cerebras', 'mistral', 'github', 'custom']
/** Only the Cloudflare backend has these. */
const CF_ONLY: CompatProvider[] = ['github', 'custom']

type RegistrationMode = 'open' | 'invite' | 'closed'

/**
 * Settings added in v3. The server reports the keys it knows in GET settings: a key that is missing there is
 * neither shown nor sent, so an older server never receives a value it would reject.
 */
interface V3Settings {
  registration_mode?: RegistrationMode
  maintenance_mode?: boolean
  maintenance_message?: string
  app_name?: string
  accent_color?: string
  welcome_message?: string
  announcement_starts_at?: number | null
  announcement_ends_at?: number | null
}
// ---- v4:CLIENT-ADMIN ----
/** Settings added in v4 (safety switches and the username rule). Missing keys mean an older server: hidden, not sent. */
interface V4Settings {
  safety_require_reason?: boolean
  safety_destructive_per_hour?: number
  deleted_retention_days?: number
  safety_owner_only_delete?: boolean
  safety_transcript_reason?: boolean
  safety_notify_owner?: boolean
  allow_username_change?: boolean
  spectating_enabled?: boolean // ---- spectate ----
}
type ServerSettings = AdminSettings & V3Settings & V4Settings
// ---- end v4:CLIENT-ADMIN ----

/** Form values as text and booleans. The server copy is converted with toDraft, so the two compare directly. */
interface Draft {
  moderation_enabled: boolean
  moderation_provider: ModerationProvider
  moderation_fallback: boolean
  moderation_model: string
  openrouter_daily_limit: string
  openrouter_zero_retention: boolean
  gemini_model: string
  gemini_daily_limit: string
  groq_model: string
  groq_daily_limit: string
  cerebras_model: string
  cerebras_daily_limit: string
  mistral_model: string
  mistral_daily_limit: string
  github_model: string
  github_daily_limit: string
  custom_model: string
  custom_daily_limit: string
  custom_base_url: string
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
  registration_mode: RegistrationMode
  maintenance_mode: boolean
  maintenance_message: string
  app_name: string
  accent_color: string
  welcome_message: string
  announcement: string
  /** datetime-local values ("YYYY-MM-DDTHH:mm", local time) or '' for no limit. */
  announcement_starts: string
  announcement_ends: string
  // ---- v4:CLIENT-ADMIN ----
  safety_require_reason: boolean
  safety_destructive_per_hour: string
  deleted_retention_days: string
  safety_owner_only_delete: boolean
  safety_transcript_reason: boolean
  safety_notify_owner: boolean
  allow_username_change: boolean
  spectating_enabled: boolean // ---- spectate ----
  // ---- end v4:CLIENT-ADMIN ----
}

/**
 * `server` is the last copy from the API. `base` is the same copy in draft form: a field is dirty when `draft`
 * differs from `base`. Reloads and saves replace `base` and `server`, never `draft` (except untouched fields).
 */
interface Snapshot {
  server: ServerSettings
  base: Draft
  draft: Draft
}

type TestKey = 'primary' | ModerationProvider

const SECTIONS = [
  { id: 'ai', label: 'AI moderation' },
  { id: 'registration', label: 'Registration' },
  { id: 'maintenance', label: 'Maintenance' },
  { id: 'branding', label: 'Branding' },
  { id: 'announcement', label: 'Announcement' },
  { id: 'content', label: 'Content filter' },
  // ---- v4:CLIENT-ADMIN ----
  { id: 'safety', label: 'Safety' },
  // ---- end v4:CLIENT-ADMIN ----
] as const

const REGISTRATION_OPTIONS: { value: RegistrationMode; label: string; help: string }[] = [
  { value: 'open', label: 'Open', help: 'Anyone can create an account.' },
  { value: 'invite', label: 'Invite only', help: 'New accounts need an invite code. The first account never does.' },
  { value: 'closed', label: 'Closed', help: 'No new accounts. Existing users are not affected.' },
]

const providerLabel = (p: ModerationProvider) => (PROVIDER_NAMES[p] ?? String(p)).split(' (')[0]

function toLocalInput(ms: number | null | undefined): string {
  if (!ms) return ''
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function fromLocalInput(value: string): number | null {
  if (!value) return null
  const ms = new Date(value).getTime()
  return Number.isNaN(ms) ? null : ms
}

function toDraft(s: ServerSettings): Draft {
  return {
    moderation_enabled: s.moderation_enabled,
    moderation_provider: s.moderation_provider,
    moderation_fallback: s.moderation_fallback,
    moderation_model: s.moderation_model,
    openrouter_daily_limit: String(s.openrouter_daily_limit),
    openrouter_zero_retention: s.openrouter_zero_retention,
    gemini_model: s.gemini_model,
    gemini_daily_limit: String(s.gemini_daily_limit),
    groq_model: s.groq_model ?? 'llama-3.3-70b-versatile',
    groq_daily_limit: String(s.groq_daily_limit ?? 900),
    cerebras_model: s.cerebras_model ?? 'llama3.1-8b',
    cerebras_daily_limit: String(s.cerebras_daily_limit ?? 0),
    mistral_model: s.mistral_model ?? 'mistral-small-latest',
    mistral_daily_limit: String(s.mistral_daily_limit ?? 0),
    github_model: s.github_model ?? 'openai/gpt-4.1-mini',
    github_daily_limit: String(s.github_daily_limit ?? 0),
    custom_model: s.custom_model ?? '',
    custom_daily_limit: String(s.custom_daily_limit ?? 0),
    custom_base_url: s.custom_base_url ?? '',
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
    registration_mode: s.registration_mode ?? (s.registration_open ? 'open' : 'closed'),
    maintenance_mode: s.maintenance_mode ?? false,
    maintenance_message: s.maintenance_message ?? '',
    app_name: s.app_name ?? '',
    accent_color: s.accent_color ?? '',
    welcome_message: s.welcome_message ?? '',
    announcement: s.announcement ?? '',
    announcement_starts: toLocalInput(s.announcement_starts_at),
    announcement_ends: toLocalInput(s.announcement_ends_at),
    // ---- v4:CLIENT-ADMIN ----
    safety_require_reason: s.safety_require_reason ?? true,
    safety_destructive_per_hour: String(s.safety_destructive_per_hour ?? 20),
    deleted_retention_days: String(s.deleted_retention_days ?? 30),
    safety_owner_only_delete: s.safety_owner_only_delete ?? true,
    safety_transcript_reason: s.safety_transcript_reason ?? false,
    safety_notify_owner: s.safety_notify_owner ?? true,
    allow_username_change: s.allow_username_change ?? true,
    spectating_enabled: s.spectating_enabled ?? true, // ---- spectate ----
    // ---- end v4:CLIENT-ADMIN ----
  }
}

/** Fields whose draft value differs from the baseline. */
function changedKeys(draft: Draft, base: Draft): Set<keyof Draft> {
  const out = new Set<keyof Draft>()
  for (const k of Object.keys(draft) as (keyof Draft)[]) if (draft[k] !== base[k]) out.add(k)
  return out
}

/**
 * Carries a fresh server copy into the draft. A field the user has not changed (draft still equals the previous
 * baseline) takes the new server value; a field the user edited keeps the edit.
 */
function rebase(prev: Draft, next: Draft, draft: Draft): Draft {
  const out: Draft = { ...draft }
  const fields = out as unknown as Record<string, unknown>
  for (const k of Object.keys(draft) as (keyof Draft)[]) {
    if (draft[k] === prev[k]) fields[k] = next[k]
  }
  return out
}

function toInt(value: string, label: string, min: number, max = Number.MAX_SAFE_INTEGER): number {
  const n = Number(value)
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(max === Number.MAX_SAFE_INTEGER ? `${label} must be a whole number of at least ${min}` : `${label} must be a whole number from ${min} to ${max}`)
  }
  return n
}

function limitedText(value: string, label: string, max: number): string {
  const text = value.trim()
  if (text.length > max) throw new Error(`${label} must be ${max} characters or fewer`)
  return text
}

const HEX_COLOUR = /^#[0-9a-fA-F]{6}$/
const isHex = (value: string) => HEX_COLOUR.test(value)

/** WCAG contrast ratio of white text on a #rrggbb colour. */
function whiteContrast(hex: string): number {
  const channel = (i: number) => {
    const c = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  const luminance = 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2)
  return 1.05 / (luminance + 0.05)
}

const prefersReducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

/** Builds the PATCH body from the changed fields only. Throws a readable Error for an invalid value. */
function buildPatch(d: Draft, changed: Set<keyof Draft>, server: ServerSettings): Record<string, unknown> {
  const p: Record<string, unknown> = {}
  const on = (k: keyof Draft) => changed.has(k)
  const has = (k: keyof V3Settings | keyof V4Settings) => k in server

  if (on('moderation_enabled')) p.moderation_enabled = d.moderation_enabled
  if (on('moderation_provider')) p.moderation_provider = d.moderation_provider
  if (on('moderation_fallback')) p.moderation_fallback = d.moderation_fallback
  if (on('moderation_model')) p.moderation_model = d.moderation_model.trim() || DEFAULT_OPENROUTER_MODEL
  if (on('openrouter_daily_limit')) p.openrouter_daily_limit = toInt(d.openrouter_daily_limit, 'OpenRouter daily budget', 0)
  if (on('openrouter_zero_retention')) p.openrouter_zero_retention = d.openrouter_zero_retention
  if (on('gemini_model')) p.gemini_model = d.gemini_model.trim() || DEFAULT_GEMINI_MODEL
  if (on('gemini_daily_limit')) p.gemini_daily_limit = toInt(d.gemini_daily_limit, 'Google AI Studio daily budget', 0)
  if (on('custom_base_url') && 'custom_base_url' in server) p.custom_base_url = d.custom_base_url.trim()
  for (const c of COMPAT) {
    if (CF_ONLY.includes(c.id) && !(`${c.id}_model` in server)) continue
    if (on(`${c.id}_model`)) p[`${c.id}_model`] = d[`${c.id}_model`].trim() || c.defaultModel
    if (on(`${c.id}_daily_limit`)) p[`${c.id}_daily_limit`] = toInt(d[`${c.id}_daily_limit`], `${c.title} daily budget`, 0)
  }
  // Only the Cloudflare backend knows these keys (the Node server rejects unknown settings).
  if (server.workers_ai_available) {
    if (on('workers_ai_model')) p.workers_ai_model = d.workers_ai_model.trim() || DEFAULT_WORKERS_AI_MODEL
    if (on('workers_ai_daily_limit')) p.workers_ai_daily_limit = toInt(d.workers_ai_daily_limit, 'Workers AI daily budget', 0)
  }
  if (on('moderation_batch_size')) p.moderation_batch_size = toInt(d.moderation_batch_size, 'Batch size', 1, 25)
  if (on('moderation_batch_wait_seconds')) p.moderation_batch_wait_seconds = toInt(d.moderation_batch_wait_seconds, 'Max batch wait', 0, 300)
  if (on('moderation_mode')) p.moderation_mode = d.moderation_mode
  if (on('hide_flagged')) p.hide_flagged = d.hide_flagged
  if (on('strike_threshold')) p.strike_threshold = toInt(d.strike_threshold, 'Strike threshold', 0)
  if (on('suspension_hours')) p.suspension_hours = toInt(d.suspension_hours, 'Suspension hours', 1)
  if (on('ban_threshold')) p.ban_threshold = toInt(d.ban_threshold, 'Ban threshold', 0)

  if (has('registration_mode')) {
    if (on('registration_mode')) p.registration_mode = d.registration_mode
  } else if (on('registration_open')) {
    p.registration_open = d.registration_open
  }

  if (has('maintenance_mode') && on('maintenance_mode')) p.maintenance_mode = d.maintenance_mode
  if (has('maintenance_message') && on('maintenance_message')) {
    p.maintenance_message = limitedText(d.maintenance_message, 'Maintenance message', MAX_MAINTENANCE)
  }

  if (has('app_name') && on('app_name')) {
    const name = limitedText(d.app_name, 'App name', MAX_APP_NAME)
    if (!name) throw new Error('App name cannot be empty')
    p.app_name = name
  }
  if (has('accent_color') && on('accent_color')) {
    const colour = d.accent_color.trim()
    if (colour && !isHex(colour)) throw new Error('Accent colour must be a 6-digit hex value such as #6d5efc')
    p.accent_color = colour
  }
  if (has('welcome_message') && on('welcome_message')) {
    p.welcome_message = limitedText(d.welcome_message, 'Welcome message', MAX_WELCOME)
  }

  // ---- v4:CLIENT-ADMIN ---- safety switches (owner only; the server refuses other callers)
  if (has('safety_require_reason') && on('safety_require_reason')) p.safety_require_reason = d.safety_require_reason
  if (has('deleted_retention_days') && on('deleted_retention_days')) {
    p.deleted_retention_days = toInt(d.deleted_retention_days, 'Keep deleted messages for staff (days)', 0, 30)
  }
  if (has('safety_destructive_per_hour') && on('safety_destructive_per_hour')) {
    p.safety_destructive_per_hour = toInt(d.safety_destructive_per_hour, 'Destructive actions per hour', 0, 1000)
  }
  if (has('safety_owner_only_delete') && on('safety_owner_only_delete')) p.safety_owner_only_delete = d.safety_owner_only_delete
  if (has('safety_transcript_reason') && on('safety_transcript_reason')) p.safety_transcript_reason = d.safety_transcript_reason
  if (has('safety_notify_owner') && on('safety_notify_owner')) p.safety_notify_owner = d.safety_notify_owner
  if (has('allow_username_change') && on('allow_username_change')) p.allow_username_change = d.allow_username_change
  if (has('spectating_enabled') && on('spectating_enabled')) p.spectating_enabled = d.spectating_enabled // ---- spectate ----
  // ---- end v4:CLIENT-ADMIN ----

  if (on('announcement')) p.announcement = limitedText(d.announcement, 'Announcement', MAX_ANNOUNCEMENT)
  if (has('announcement_starts_at') && (on('announcement_starts') || on('announcement_ends'))) {
    const starts = fromLocalInput(d.announcement_starts)
    const ends = fromLocalInput(d.announcement_ends)
    if (starts !== null && ends !== null && ends <= starts) throw new Error('The announcement must end after it starts')
    p.announcement_starts_at = starts
    p.announcement_ends_at = ends
  }
  return p
}

export interface SettingsTabProps {
  /** v4: the signed-in account. Sections the account may not change are shown read-only with the reason. */
  me: Me
  /** Reports unsaved edits, so the console can ask before leaving the tab or closing. */
  onDirtyChange?: (dirty: boolean) => void
  /** Opens another console section by key, e.g. 'blocklist' or 'invites'. */
  openTab?: (key: string) => void
  /** Whether a section key is registered in the console. Links to missing sections are hidden. */
  hasTab?: (key: string) => boolean
  /** Show only one group of sections (the console splits settings into focused pages). */
  page?: 'ai' | 'rules' | 'signups' | 'announce' | 'look' | 'media' | string
}

export function SettingsTab({ me, onDirtyChange, openTab, hasTab, page }: SettingsTabProps) {
  const settings = useLoader(() => adminApi.settings(), [])
  const live = useAnnouncement()
  const [snap, setSnap] = useState<Snapshot | null>(null)
  const [openrouterKey, setOpenrouterKey] = useState('')
  const [geminiKey, setGeminiKey] = useState('')
  const [compatKeys, setCompatKeys] = useState<Record<CompatProvider, string>>({ groq: '', cerebras: '', mistral: '', github: '', custom: '' })
  const compatTyped = COMPAT_IDS.filter((id) => compatKeys[id].trim() !== '')
  const [saving, setSaving] = useState(false)
  const [tests, setTests] = useState<Partial<Record<TestKey, TestResult>>>({})
  const [testing, setTesting] = useState<TestKey | null>(null)
  const [activeSection, setActiveSection] = useState<string>(SECTIONS[0].id)
  const { notice, setNotice, ok, fail } = useNotice()

  // First load sets both copies. A later reload merges: untouched fields follow the server, edited fields keep the user's value.
  useEffect(() => {
    if (!settings.data) return
    const server = settings.data as ServerSettings
    const next = toDraft(server)
    setSnap((prev) => (prev ? { server, base: next, draft: rebase(prev.base, next, prev.draft) } : { server, base: next, draft: next }))
  }, [settings.data])

  const dirty = snap !== null && (changedKeys(snap.draft, snap.base).size > 0 || openrouterKey.trim() !== '' || geminiKey.trim() !== '' || compatTyped.length > 0)

  useEffect(() => {
    onDirtyChange?.(dirty)
  }, [dirty, onDirtyChange])
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange])

  if (settings.error && !snap) return <div className="form-error">{settings.error}</div>
  if (!snap) return <div className="muted-text">Loading settings...</div>

  const { server: current, base, draft } = snap
  const changed = changedKeys(draft, base)
  const has = (k: keyof V3Settings | keyof V4Settings) => k in current
  const canOpen = (key: string) => !!openTab && !!hasTab?.(key)
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setSnap((s) => (s ? { ...s, draft: { ...s.draft, [key]: value } } : s))

  /** Replaces the server copy after a write. Fields the user is editing keep their edits. */
  const applyServer = (saved: ServerSettings, sent?: Draft) =>
    setSnap((s) => {
      const next = toDraft(saved)
      if (!s) return { server: saved, base: next, draft: next }
      return { server: saved, base: next, draft: rebase(sent ?? s.base, next, s.draft) }
    })

  const save = async (e: FormEvent) => {
    e.preventDefault()
    if (!dirty || saving) return
    setSaving(true)
    setNotice(null)
    try {
      const patch = buildPatch(draft, changed, current)
      const orKey = openrouterKey.trim()
      const gmKey = geminiKey.trim()
      if (orKey) patch.openrouter_api_key = orKey
      if (gmKey) patch.gemini_api_key = gmKey
      const sentCompat = { ...compatKeys }
      for (const id of COMPAT_IDS) if (sentCompat[id].trim()) patch[`${id}_api_key`] = sentCompat[id].trim()
      const saved = (await adminApi.saveSettings(patch as AdminSettingsPatch)) as ServerSettings
      // Clear a typed key only if the user has not changed it since it was sent.
      setOpenrouterKey((k) => (k.trim() === orKey ? '' : k))
      setGeminiKey((k) => (k.trim() === gmKey ? '' : k))
      setCompatKeys((cur) => {
        const next = { ...cur }
        for (const id of COMPAT_IDS) if (cur[id].trim() === sentCompat[id].trim()) next[id] = ''
        return next
      })
      applyServer(saved, draft)
      setTests({})
      ok('Settings saved')
    } catch (err) {
      fail(err)
    } finally {
      setSaving(false)
    }
  }

  const discard = () => {
    setSnap((s) => (s ? { ...s, draft: s.base } : s))
    setOpenrouterKey('')
    setGeminiKey('')
    setCompatKeys({ groq: '', cerebras: '', mistral: '', github: '', custom: '' })
    setNotice(null)
  }

  const clearKey = async (provider: ModerationProvider) => {
    const name = providerLabel(provider)
    const typed = provider === 'openrouter' ? openrouterKey : provider === 'gemini' ? geminiKey : provider === 'workers_ai' ? '' : compatKeys[provider]
    const confirmed = await confirmDialog({
      title: `Clear the ${name} API key?`,
      body: `Moderation through ${name} stops until a new key is saved.${typed.trim() ? ' The new key you typed will be discarded too.' : ''}`,
      confirmLabel: 'Clear key',
      danger: true,
    })
    if (!confirmed) return
    setNotice(null)
    try {
      // Clears only the stored key. Other unsaved edits stay in the draft.
      const saved = (await adminApi.saveSettings(
        { [`${provider}_api_key`]: '' } as AdminSettingsPatch,
      )) as ServerSettings
      if (provider === 'openrouter') setOpenrouterKey('')
      else if (provider === 'gemini') setGeminiKey('')
      else if (provider !== 'workers_ai') setCompatKeys((cur) => ({ ...cur, [provider]: '' }))
      applyServer(saved)
      setTests({})
      ok(`${name} API key cleared`)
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

  /** Pushes the typed text to everyone now. The server copy and baseline follow; the draft keeps newer typing. */
  const broadcast = async () => {
    const text = draft.announcement.trim()
    if (!text) return
    setNotice(null)
    try {
      await adminApi.broadcast(text)
      setAnnouncement(text)
      setSnap((s) =>
        s
          ? {
              ...s,
              server: { ...s.server, announcement: text },
              base: { ...s.base, announcement: text },
              draft: { ...s.draft, announcement: s.draft.announcement.trim() === text ? text : s.draft.announcement },
            }
          : s,
      )
      ok('Announcement broadcast to everyone')
    } catch (err) {
      fail(err)
    }
  }

  const clearAnnouncement = async () => {
    setNotice(null)
    try {
      const saved = (await adminApi.saveSettings({ announcement: '' })) as ServerSettings
      setAnnouncement('')
      applyServer(saved)
      set('announcement', '')
      ok('Announcement cleared')
    } catch (err) {
      fail(err)
    }
  }

  const jump = (id: string) => {
    setActiveSection(id)
    document.getElementById(`settings-${id}`)?.scrollIntoView({ block: 'start', behavior: prefersReducedMotion() ? 'auto' : 'smooth' })
  }

  const hasWorkersAi = !!current.workers_ai_available || draft.moderation_provider === 'workers_ai'
  const primaryName = providerLabel(draft.moderation_provider)
  const fallbackNames = ((hasWorkersAi ? ['workers_ai', 'gemini', 'groq', 'cerebras', 'mistral', 'github', 'custom', 'openrouter'] : ['gemini', 'groq', 'cerebras', 'mistral', 'openrouter']) as ModerationProvider[])
    .filter((p) => p !== draft.moderation_provider)
    .map(providerLabel)
    .join(', then ')

  const editCount = changed.size + (openrouterKey.trim() ? 1 : 0) + (geminiKey.trim() ? 1 : 0) + compatTyped.length
  const hasRegistrationMode = has('registration_mode')
  const hasBranding = has('app_name') || has('accent_color') || has('welcome_message')
  const accentValid = draft.accent_color === '' || isHex(draft.accent_color)
  const accentLowContrast = isHex(draft.accent_color) && whiteContrast(draft.accent_color) < 4.5
  const previewName = draft.app_name.trim() || DEFAULT_APP_NAME
  const previewAccent = isHex(draft.accent_color) ? draft.accent_color : DEFAULT_ACCENT
  // ---- v4:CLIENT-ADMIN ----
  // Owner rule: a section renders only for an account holding the permission the server checks for its keys
  // (permissions.permissionForSetting); nothing read-only, greyed out or "needs permission" is shown.
  const show = {
    ai: can(me, 'manage_ai'),
    enforcement: can(me, 'manage_settings'),
    registration: can(me, 'manage_invites'),
    maintenance: can(me, 'manage_settings'),
    branding: can(me, 'manage_settings'),
    announcement: can(me, 'broadcast'),
    content: can(me, 'manage_blocklist'),
    themes: can(me, 'manage_settings'),
    voice: can(me, 'delete_messages'),
    emoji: can(me, 'manage_settings'),
    safety: isOwner(me),
    // allow_username_change is not a safety_* key: the server lets manage_settings change it.
    username: can(me, 'manage_settings'),
  }
  // ---- end v4:CLIENT-ADMIN ----

  return (
    <form className="admin-settings" onSubmit={save} data-testid="admin-settings" data-page={page} aria-busy={saving || undefined}>
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Settings sections">
          {SECTIONS.filter((s) => show[s.id]).map((s) => (
            <button
              key={s.id}
              type="button"
              className="settings-nav-link"
              aria-current={activeSection === s.id ? 'true' : undefined}
              onClick={() => jump(s.id)}
            >
              {s.label}
            </button>
          ))}
        </nav>

        <div className="settings-sections">
          {show.ai && (
          <section id="settings-ai" className="admin-panel settings-section" aria-labelledby="settings-ai-title">
            <h3 id="settings-ai-title">AI moderation</h3>
            <div className="klipy-in-ai"><KlipyKeyField /></div>
            <fieldset className="perm-fieldset">
            <Toggle
              label="Moderation enabled"
              help="Scan new and edited messages with the AI classifier."
              checked={draft.moderation_enabled}
              onChange={(v) => set('moderation_enabled', v)}
            />
            <NameAiCheckToggle me={me} /> {/* ---- name holds ---- */}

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
                  <option value="groq">Groq (free tier)</option>
                  <option value="cerebras">Cerebras (free tier)</option>
                  <option value="mistral">Mistral (free tier)</option>
                  {'github_model' in current && <option value="github">GitHub Models (free tier)</option>}
                  {'custom_model' in current && <option value="custom">Custom OpenAI-compatible</option>}
                </select>
                <span className="help-text">Used first for every batch. Every provider here has a free tier; providers without a key are skipped.</span>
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
                    <span className="help-text">
                      A Workers AI model ID, e.g. <code>{DEFAULT_WORKERS_AI_MODEL}</code>.
                    </span>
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
                  <span className="help-text">Requests per UTC day the server will send. Free accounts: about 50. 0 = no local limit.</span>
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
                      <button
                        type="button"
                        className="btn small danger"
                        data-testid="admin-gemini-key-clear"
                        onClick={() => void clearKey('gemini')}
                      >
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
                  <span className="help-text">
                    Gemini API model ID. Default: <code>{DEFAULT_GEMINI_MODEL}</code>.
                  </span>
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

              {COMPAT.filter((c) => !CF_ONLY.includes(c.id) || `${c.id}_model` in current).map((c) => {
                const keySet = current[`${c.id}_key_set`] === true
                return (
                  <ProviderCard
                    key={c.id}
                    title={c.title}
                    badge={draft.moderation_provider === c.id ? 'Primary' : undefined}
                    footer={
                      <TestRow
                        testid={`admin-test-${c.id}`}
                        label={`Test ${c.title}`}
                        busy={testing === c.id}
                        onTest={() => void runTest(c.id)}
                        result={tests[c.id]}
                        resultTestid={`admin-test-result-${c.id}`}
                      />
                    }
                  >
                    <label className="field">
                      <span className="label">API key</span>
                      <div className="key-row">
                        <input
                          className="input"
                          type="password"
                          data-testid={`admin-${c.id}-key-input`}
                          autoComplete="off"
                          spellCheck={false}
                          placeholder={keySet ? 'New key(s) replace the saved ones' : `${c.placeholder} (several: comma-separated)`}
                          value={compatKeys[c.id]}
                          onChange={(e) => setCompatKeys((cur) => ({ ...cur, [c.id]: e.target.value }))}
                        />
                        {keySet && (
                          <button type="button" className="btn small danger" data-testid={`admin-${c.id}-key-clear`} onClick={() => void clearKey(c.id)}>
                            Clear
                          </button>
                        )}
                      </div>
                      <span className="help-text">
                        {keySet ? (
                          <>
                            Key set: <code>{current[`${c.id}_key_hint`]}</code>.{' '}
                          </>
                        ) : (
                          'No key set. '
                        )}
                        <a href={c.keyUrl} target="_blank" rel="noopener noreferrer">
                          Get a free key at {c.keyHost}
                        </a>
                      </span>
                    </label>
                    {c.id === 'custom' && (
                      <label className="field">
                        <span className="label">Base URL</span>
                        <input
                          className="input"
                          data-testid="admin-custom-base-input"
                          placeholder="https://api.example.com/v1"
                          value={draft.custom_base_url}
                          onChange={(e) => set('custom_base_url', e.target.value)}
                        />
                        <span className="help-text">The part before /chat/completions. Must be https.</span>
                      </label>
                    )}
                    <label className="field">
                      <span className="label">Model</span>
                      <input
                        className="input"
                        data-testid={`admin-${c.id}-model-input`}
                        value={draft[`${c.id}_model`]}
                        onChange={(e) => set(`${c.id}_model`, e.target.value)}
                      />
                      <span className="help-text">
                        Default: <code>{c.defaultModel}</code>.
                      </span>
                    </label>
                    <label className="field">
                      <span className="label">Daily request budget</span>
                      <input
                        className="input"
                        type="number"
                        min={0}
                        data-testid={`admin-${c.id}-budget`}
                        value={draft[`${c.id}_daily_limit`]}
                        onChange={(e) => set(`${c.id}_daily_limit`, e.target.value)}
                      />
                      <span className="help-text">{c.hint}</span>
                    </label>
                  </ProviderCard>
                )
              })}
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
              <h4 className="subhead">When messages are scanned</h4>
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

            </div>
          </fieldset>
          <ImageScanAdmin /> {/* ---- image scan ---- */}
          </section>
          )}

          {/* strikes and automatic penalties (manage_settings), moved out of AI moderation onto the Filters & strikes page */}
          {show.enforcement && (
          <section id="settings-enforcement" className="admin-panel settings-section" aria-labelledby="settings-enforcement-title" data-testid="admin-enforcement">
            <h3 id="settings-enforcement-title">Strikes and automatic penalties</h3>
            <p className="help-text">What happens to flagged messages and to people who collect strikes (AI, word-filter and upheld report flags).</p>
            <fieldset className="perm-fieldset">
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
            </fieldset>
          </section>
          )}

          {show.registration && (
          <section id="settings-registration" className="admin-panel settings-section" aria-labelledby="settings-registration-title">
            <h3 id="settings-registration-title">Registration</h3>
            <fieldset className="perm-fieldset">
            {hasRegistrationMode ? (
              <>
                <fieldset className="choice-group">
                  <legend className="label">Who can create accounts</legend>
                  {REGISTRATION_OPTIONS.map((o) => (
                    <label key={o.value} className="choice-row">
                      <input
                        type="radio"
                        name="registration_mode"
                        value={o.value}
                        checked={draft.registration_mode === o.value}
                        onChange={() => set('registration_mode', o.value)}
                        data-testid={`admin-registration-${o.value}`}
                      />
                      <span className="toggle-text">
                        <span className="label">{o.label}</span>
                        <span className="help-text">{o.help}</span>
                      </span>
                    </label>
                  ))}
                </fieldset>
                {draft.registration_mode === 'invite' && (
                  <div className="btn-row">
                    <span className="help-text">Invite codes are created and revoked in the Invites tab.</span>
                    {canOpen('invites') && (
                      <button type="button" className="btn small" onClick={() => openTab?.('invites')}>
                        Manage invites →
                      </button>
                    )}
                  </div>
                )}
              </>
            ) : (
              <Toggle
                label="Registration open"
                help="When off, only the first account can be created."
                checked={draft.registration_open}
                onChange={(v) => set('registration_open', v)}
              />
            )}
          </fieldset>
          </section>
          )}

          {show.maintenance && (
          <section id="settings-maintenance" className="admin-panel settings-section" aria-labelledby="settings-maintenance-title">
            <h3 id="settings-maintenance-title">Maintenance</h3>
            <fieldset className="perm-fieldset">
            {has('maintenance_mode') ? (
              <>
                {current.maintenance_mode && (
                  <div className="admin-warning" role="status" data-testid="admin-maintenance-live">
                    Maintenance is on now. Non-admins see the maintenance screen.
                  </div>
                )}
                <Toggle
                  label="Maintenance mode"
                  help="Non-admins are kept out of the app and see the message below. Admins keep full access."
                  checked={draft.maintenance_mode}
                  onChange={(v) => set('maintenance_mode', v)}
                />
                <label className="field">
                  <span className="label">Message</span>
                  <textarea
                    className="input"
                    rows={2}
                    maxLength={MAX_MAINTENANCE}
                    data-testid="admin-maintenance-message"
                    placeholder="We are upgrading SillyChat and will be back shortly."
                    value={draft.maintenance_message}
                    onChange={(e) => set('maintenance_message', e.target.value)}
                  />
                  <span className="help-text">
                    {draft.maintenance_message.length}/{MAX_MAINTENANCE} · Shown on the maintenance screen.
                  </span>
                </label>
              </>
            ) : (
              <p className="help-text">Maintenance mode needs a newer server version.</p>
            )}
          </fieldset>
          </section>
          )}

          {show.branding && (
          <section id="settings-branding" className="admin-panel settings-section" aria-labelledby="settings-branding-title">
            <h3 id="settings-branding-title">Branding</h3>
            <fieldset className="perm-fieldset">
            {hasBranding ? (
              <>
                {has('app_name') && (
                  <label className="field">
                    <span className="label">App name</span>
                    <input
                      className="input"
                      maxLength={MAX_APP_NAME}
                      data-testid="admin-app-name"
                      placeholder={DEFAULT_APP_NAME}
                      value={draft.app_name}
                      onChange={(e) => set('app_name', e.target.value)}
                    />
                    <span className="help-text">Shown in the header, the page title and the sign-in screen. Up to {MAX_APP_NAME} characters.</span>
                  </label>
                )}
                {has('accent_color') && (
                  <div className="field">
                    <span className="label" id="settings-accent-label">
                      Accent colour
                    </span>
                    <div className="accent-row">
                      <input
                        type="color"
                        className="accent-swatch"
                        aria-labelledby="settings-accent-label"
                        data-testid="admin-accent-picker"
                        value={isHex(draft.accent_color) ? draft.accent_color : DEFAULT_ACCENT}
                        onChange={(e) => set('accent_color', e.target.value)}
                      />
                      <input
                        className="input accent-hex"
                        aria-label="Accent colour as hex"
                        aria-invalid={!accentValid || undefined}
                        data-testid="admin-accent-hex"
                        placeholder="Default"
                        maxLength={7}
                        spellCheck={false}
                        value={draft.accent_color}
                        onChange={(e) => set('accent_color', e.target.value.trim())}
                      />
                      <button
                        type="button"
                        className="btn small ghost"
                        disabled={!draft.accent_color}
                        onClick={() => set('accent_color', '')}
                      >
                        Use default
                      </button>
                    </div>
                    {accentValid ? (
                      <span className="help-text">Leave empty to use the app's default colour.</span>
                    ) : (
                      <span className="form-error">Use a 6-digit hex colour such as #6d5efc.</span>
                    )}
                    {accentLowContrast && (
                      <span className="help-text admin-caution">
                        White text on this colour is below the 4.5:1 contrast guideline. Buttons may be hard to read.
                      </span>
                    )}
                  </div>
                )}
                {has('welcome_message') && (
                  <label className="field">
                    <span className="label">Welcome message</span>
                    <textarea
                      className="input"
                      rows={3}
                      maxLength={MAX_WELCOME}
                      data-testid="admin-welcome-message"
                      placeholder="Say hello, and point new members to the rules."
                      value={draft.welcome_message}
                      onChange={(e) => set('welcome_message', e.target.value)}
                    />
                    <span className="help-text">
                      {draft.welcome_message.length}/{MAX_WELCOME} · Shown to new members after they sign up.
                    </span>
                  </label>
                )}
                <div className="brand-preview" style={{ '--preview-accent': previewAccent } as CSSProperties} aria-label="Preview of the branding" data-testid="admin-brand-preview">
                  <div className="brand-preview-head">
                    <span className="brand-preview-mark" aria-hidden="true">
                      {previewName.charAt(0).toUpperCase()}
                    </span>
                    <strong>{previewName}</strong>
                  </div>
                  {draft.welcome_message.trim() && <p className="brand-preview-welcome">{draft.welcome_message.trim()}</p>}
                  <div className="brand-preview-chat">
                    <span className="brand-preview-bubble">Hello!</span>
                    <span className="brand-preview-btn">Send</span>
                  </div>
                </div>
              </>
            ) : (
              <p className="help-text">Branding needs a newer server version.</p>
            )}
          </fieldset>
          </section>
          )}

          {show.announcement && (
          <section id="settings-announcement" className="admin-panel settings-section" aria-labelledby="settings-announcement-title">
            <h3 id="settings-announcement-title">Announcement</h3>
            <fieldset className="perm-fieldset">
            <p className="help-text">Shown as a banner to every signed-in user. Each person can dismiss it.</p>
            <div className="live-note" data-testid="admin-announcement-live">
              <span className="eyebrow">Live now</span>
              {live ? <span className="live-text">{live}</span> : <span className="muted-text">No announcement is showing.</span>}
            </div>
            <textarea
              className="input"
              data-testid="admin-announcement"
              rows={3}
              maxLength={MAX_ANNOUNCEMENT}
              placeholder="Scheduled maintenance tonight at 22:00 UTC"
              value={draft.announcement}
              onChange={(e) => set('announcement', e.target.value)}
            />
            <div className="row-between">
              <span className="muted-text">
                {draft.announcement.length}/{MAX_ANNOUNCEMENT}
              </span>
              <div className="btn-row">
                <button
                  type="button"
                  className="btn"
                  data-testid="admin-announcement-clear"
                  onClick={() => void clearAnnouncement()}
                  disabled={!current.announcement && !draft.announcement}
                >
                  Clear
                </button>
                <button
                  type="button"
                  className="btn primary"
                  data-testid="admin-broadcast"
                  onClick={() => void broadcast()}
                  disabled={!draft.announcement.trim()}
                >
                  Broadcast now
                </button>
              </div>
            </div>
            {has('announcement_starts_at') && (
              <div className="field-grid">
                <label className="field">
                  <span className="label">Show from (optional)</span>
                  <input
                    type="datetime-local"
                    className="input"
                    data-testid="admin-announcement-start"
                    value={draft.announcement_starts}
                    onChange={(e) => set('announcement_starts', e.target.value)}
                  />
                  <span className="help-text">Your local time. Empty = right away.</span>
                </label>
                <label className="field">
                  <span className="label">Show until (optional)</span>
                  <input
                    type="datetime-local"
                    className="input"
                    data-testid="admin-announcement-end"
                    value={draft.announcement_ends}
                    onChange={(e) => set('announcement_ends', e.target.value)}
                  />
                  <span className="help-text">Your local time. Empty = until cleared.</span>
                </label>
              </div>
            )}
            <p className="help-text">
              Save settings publishes the text and schedule. Broadcast now sends the text to everyone online straight away.
            </p>
          </fieldset>
          </section>
          )}

          {show.themes && <ThemeAdmin />}
          {show.voice && <VoiceRetentionAdmin />} {/* ---- media ---- */}
          {show.emoji && <CustomEmojiAdmin me={me} />}

          {show.content && (
          <section id="settings-content" className="admin-panel settings-section" aria-labelledby="settings-content-title">
            <h3 id="settings-content-title">Content filter</h3>
            <p className="help-text">
              Blocked words and phrases are managed in the Blocklist. Matches are either blocked before they are sent or flagged for review.
            </p>
            {canOpen('blocklist') && (
              <div className="btn-row">
                <button type="button" className="btn" data-testid="admin-manage-blocklist" onClick={() => openTab?.('blocklist')}>
                  Manage blocklist →
                </button>
              </div>
            )}
          </section>
          )}
          {/* ---- v4:CLIENT-ADMIN ---- */}
          {show.safety && (
          <section id="settings-safety" className="admin-panel settings-section" aria-labelledby="settings-safety-title" data-testid="admin-safety">
            <h3 id="settings-safety-title">Safety</h3>
            <p className="help-text">
              Guardrails on what staff can do quickly. Each change is written to the audit log. Each control says what risk it limits.
            </p>
            {has('safety_require_reason') ? (
              <>
                <fieldset className="perm-fieldset">
                  {show.safety && (<>
                  <Toggle
                    testid="safety-require-reason"
                    label="Require a reason for bans, suspensions and deletions"
                    help="Staff must say why before they ban, suspend or delete an account, including in bulk. The reason is kept in the audit log. Risk controlled: punishing people with no record of why."
                    checked={draft.safety_require_reason}
                    onChange={(v) => set('safety_require_reason', v)}
                  />

                  <label className="field">
                    <span className="label">Destructive actions per hour</span>
                    <input
                      className="input safety-number"
                      type="number"
                      min={0}
                      max={1000}
                      data-testid="safety-destructive-per-hour"
                      value={draft.safety_destructive_per_hour}
                      onChange={(e) => set('safety_destructive_per_hour', e.target.value)}
                    />
                    <span className="help-text">
                      Bans, suspensions, account deletions and message deletions an admin or mod may do in a rolling hour. Past the limit they
                      see a message and must wait or ask the owner. 0 = no limit. The owner is never limited. Risk controlled: a compromised or
                      runaway account doing damage fast.
                    </span>
                  </label>

                  {has('deleted_retention_days') && (
                    <label className="field">
                      <span className="label">Keep deleted messages for staff (days)</span>
                      <input
                        className="input safety-number"
                        type="number"
                        min={0}
                        max={30}
                        data-testid="safety-deleted-retention-days"
                        value={draft.deleted_retention_days}
                        onChange={(e) => set('deleted_retention_days', e.target.value)}
                      />
                      <span className="help-text">0 = don't keep</span>
                    </label>
                  )}

                  <Toggle
                    testid="safety-owner-only-delete"
                    label="Only the owner can delete accounts"
                    help="Staff with the Delete users permission still cannot delete accounts while this is on. Deletion is permanent. Risk controlled: irreversible loss of an account and its data."
                    checked={draft.safety_owner_only_delete}
                    onChange={(v) => set('safety_owner_only_delete', v)}
                  />

                  <Toggle
                    testid="safety-transcript-reason"
                    label="Ask for a reason before reading private conversations"
                    help="Opening a transcript asks the admin to state why. The reason is recorded with each read. Risk controlled: curiosity-driven access to members’ private messages."
                    checked={draft.safety_transcript_reason}
                    onChange={(v) => set('safety_transcript_reason', v)}
                  />

                  {/* ---- spectate ---- */}
                  {has('spectating_enabled') && (
                    <Toggle
                      testid="safety-spectating-enabled"
                      label="Allow staff to spectate conversations live"
                      help="Staff with the Spectate conversations live permission can watch any chat in real time, read-only, without members seeing them. Every session is recorded in the audit log. When off, only you can. Risk controlled: quiet, ongoing surveillance of members’ private chats."
                      checked={draft.spectating_enabled}
                      onChange={(v) => set('spectating_enabled', v)}
                    />
                  )}

                  <Toggle
                    testid="safety-notify-owner"
                    label="Tell the owner about staff actions"
                    help="The owner gets a notice for each ban, suspension, deletion and role change made by someone else. Risk controlled: staff acting without anyone senior knowing."
                    checked={draft.safety_notify_owner}
                    onChange={(v) => set('safety_notify_owner', v)}
                  />
                  </>)}

                </fieldset>
                {show.safety && <EditHistoryAdmin me={me} />} {/* ---- chatfx ---- */}
              </>
            ) : (
              <p className="help-text">Safety settings need a newer server version.</p>
            )}
          </section>
          )}
          {show.username && (
          <section id="settings-names" className="admin-panel settings-section" aria-labelledby="settings-names-title" data-testid="admin-names">
            <h3 id="settings-names-title">Names and @handles</h3>
            <p className="help-text">Whether members can rename their @handle. Held and locked names are handled from the queue and each person's profile.</p>
            <fieldset className="perm-fieldset">
                  <Toggle
                    testid="safety-allow-username-change"
                    label="Let members change their @handle"
                    help="When off, members keep their @handle, and only admins can change it from a user’s profile. Risk controlled: people renaming to impersonate others or to dodge a reputation."
                    checked={draft.allow_username_change}
                    onChange={(v) => set('allow_username_change', v)}
                  />
            </fieldset>
          </section>
          )}
          {/* ---- end v4:CLIENT-ADMIN ---- */}
        </div>
      </div>

      <Notice notice={notice} />
      {dirty && (
        <div className="settings-save-bar" role="region" aria-label="Unsaved changes" data-testid="admin-save-bar">
          <span className="save-bar-status">
            <span className="dirty-dot" aria-hidden="true" />
            Unsaved changes
            <StatusChip tone="accent">{editCount} edited</StatusChip>
          </span>
          <div className="btn-row">
            <button type="button" className="btn" data-testid="admin-settings-discard" onClick={discard} disabled={saving}>
              Discard
            </button>
            <button type="submit" className="btn primary" data-testid="admin-settings-save" disabled={saving}>
              {saving ? 'Saving...' : 'Save settings'}
            </button>
          </div>
        </div>
      )}
    </form>
  )
}

function ProviderCard({ title, badge, children, footer }: { title: string; badge?: string; children: ReactNode; footer: ReactNode }) {
  return (
    <div className="provider-card">
      <div className="panel-head">
        <h4 className="subhead">{title}</h4>
        {badge && <StatusChip tone="success">{badge}</StatusChip>}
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

function Toggle({ label, help, checked, onChange, testid }: { label: string; help?: string; checked: boolean; onChange: (v: boolean) => void; testid?: string }) {
  return (
    <label className="toggle-row">
      <span className="toggle-text">
        <span className="label">{label}</span>
        {help && <span className="help-text">{help}</span>}
      </span>
      <input type="checkbox" className="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} data-testid={testid} />
    </label>
  )
}
