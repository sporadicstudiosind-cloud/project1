import { useEffect, useState } from 'react'
import { useServerMeta } from './shell/meta'
import '../privacy.css'

/** Opens on #privacy from anywhere (signed in or not). Close returns to where you were. */
export function usePrivacyRoute(): [boolean, () => void] {
  const [open, setOpen] = useState(() => location.hash === '#privacy')
  useEffect(() => {
    const on = () => setOpen(location.hash === '#privacy')
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  const close = () => {
    if (history.length > 1 && location.hash === '#privacy') history.back()
    else { history.replaceState(null, '', location.pathname + location.search); setOpen(false) }
  }
  return [open, close]
}

export function PrivacyLink({ children = 'Privacy policy' }: { children?: string }) {
  return <a href="#privacy" className="privacy-link" data-testid="privacy-link">{children}</a>
}

export function PrivacyPolicy({ onClose }: { onClose: () => void }) {
  const meta = useServerMeta() as ReturnType<typeof useServerMeta> & { aiProviders?: string[] }
  const app = meta.appName || 'SillyChat'
  const providers = meta.aiProviders ?? []

  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    document.addEventListener('keydown', k)
    return () => document.removeEventListener('keydown', k)
  }, [onClose])

  return (
    <div className="pp-backdrop" role="dialog" aria-modal="true" aria-labelledby="pp-title" data-testid="privacy-policy">
      <article className="pp-sheet">
        <header className="pp-head">
          <h1 id="pp-title">Privacy policy</h1>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>✕</button>
        </header>
        <p className="pp-lede">
          {app} is a small chat app run by its owner. This page says what we keep, who else sees it, and what you can do
          about it. Short version: we keep what you post so the chat works, we check messages for abuse, and we never sell
          anything.
        </p>

        <h2>What we store</h2>
        <ul>
          <li><strong>Your account:</strong> username, display name, bio, avatar, settings, and a scrambled (hashed) password. We can't read your password.</li>
          <li><strong>What you post:</strong> messages, edits, reactions, polls, files and images you upload, and scheduled messages until they send.</li>
          <li><strong>Activity:</strong> online status and last seen, read receipts (you can turn these off), and simple counts used to unlock themes.</li>
          <li><strong>One sign-in cookie</strong> keeps you logged in. Display preferences (theme, text size) are saved in your browser only.</li>
          <li><strong>A device cookie</strong> holds a random ID (also kept in your browser's storage); we store only a scrambled (hashed) copy, linked to the accounts used on this device, and use it for one thing: stopping new accounts from a device while an account on it is banned or suspended. No fingerprinting.</li>
        </ul>
        <p>Your IP address is used briefly to limit repeated sign-in attempts. It isn't saved with your account.</p>

        <h2>Who can see it</h2>
        <ul>
          <li><strong>People in your chats</strong> see what you send there.</li>
          <li><strong>Site staff</strong> (owner, admins and moderators) can review reported and flagged messages. Staff with permission can open a conversation to investigate abuse; every view is logged.</li>
          <li>The <strong>owner</strong> can see activity statistics for accounts and conversations (counts, charts and moderation history, not message contents) for safety review. Flagged messages show a short excerpt saved when they were flagged.</li>
          <li>Staff with permission can see a map of who interacts with whom (shared groups, DMs, replies, mentions and reactions, as counts only, never message contents); every view is logged.</li>
          <li>Chats are not end-to-end encrypted. The owner can technically access stored data.</li>
        </ul>

        <h2>Safety checks</h2>
        <p>
          Every message is checked before it's sent by a built-in word filter that runs on our server. Text messages are
          then checked by automated AI moderation. To do that, the message text (not files, not your profile) is sent to
          {providers.length ? ' one of these AI services: ' : ' an AI service chosen by the owner.'}
          {providers.length > 0 && <strong>{providers.join(', ')}</strong>}
          {providers.length > 0 && '.'} Free AI services may keep or use what they receive under their own policies.
          Flagged messages can be hidden and count against your account.
        </p>

        <h2>Other services</h2>
        <ul>
          <li><strong>Hosting:</strong> {app} runs on Cloudflare, which stores the database and files.</li>
          <li><strong>GIFs:</strong> GIF searches go to KLIPY with an anonymous ID instead of your account, and GIF images load from KLIPY's servers (or through our server, if your network blocks KLIPY).</li>
          <li><strong>Push notifications</strong> (only if you turn them on) travel through your browser's push service (for example Google, Apple or Mozilla). You can hide message text in them in Settings → Notifications.</li>
        </ul>

        <h2>Your choices</h2>
        <ul>
          <li>Edit or delete your messages. Deleting removes the text and attachment.</li>
          <li>Hide your profile from Discover and turn off read receipts in Settings → Privacy.</li>
          <li>Delete your account in Settings → Account. This removes your profile and account.</li>
        </ul>

        <h2>Changes and contact</h2>
        <p>If this policy changes, the updated version will be posted here. Questions? Contact the site owner.</p>
        <p className="pp-foot">Last updated {new Date(2026, 10, 25).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })}.</p>
      </article>
    </div>
  )
}
