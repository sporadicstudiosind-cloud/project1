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

export function PrivacyLink({ children = 'Privacy policy', testId = 'privacy-link' }: { children?: string; testId?: string }) {
  return <a href="#privacy" className="privacy-link" data-testid={testId}>{children}</a>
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

        <h2>The basics</h2>
        <ul>
          <li><strong>{app} is for people 13 and older.</strong> Accounts found to belong to someone under 13 are removed.</li>
          <li><strong>We don't sell your data.</strong> There are no ads, and we don't share your info with advertisers.</li>
          <li>Using {app} also means following the <a href="#terms" className="privacy-link" data-testid="pp-terms-link">Terms of Service</a>.</li>
        </ul>

        <h2>What we store</h2>
        <ul>
          <li><strong>Your account:</strong> username, display name, bio, avatar, settings, and a scrambled (hashed) password. We can't read your password.</li>
          <li><strong>What you post:</strong> messages, edits, reactions, polls, files and images you upload, and scheduled messages until they send.</li>
          <li><strong>Activity:</strong> online status and last seen, read receipts (you can turn these off), and simple counts used to unlock themes.</li>
          <li><strong>Invites:</strong> if you join from someone's invite link, we save who invited you. They can see that you joined and whether you've become active. The people with the most invites are shown on a list to other members. Someone who has your link can see your display name and picture.</li>
          <li><strong>One sign-in cookie</strong> keeps you logged in. Display preferences (theme, text size) are saved in your browser only.</li>
        </ul>
        <p>Your IP address is used briefly to limit repeated sign-in attempts. It isn't saved with your account.</p>

        <h2>The device cookie</h2>
        <ul>
          <li>Your browser gets a cookie called <code>sc_dev</code> with a random ID. It doesn't contain your name or anything about you.</li>
          <li>A copy of the same ID is also kept in your browser's storage, in case the cookie gets cleared.</li>
          <li>We only save a scrambled (hashed) version of it, linked to the accounts that sign in on this device.</li>
          <li>Its main job: if an account on this device is banned or suspended, new sign-ups from this device are paused until that ends. Signing in to existing accounts still works.</li>
          <li>If someone keeps getting around a ban, the owner can block the device entirely (no sign-ups, sign-ins or use), for a set time or for good, and see which accounts were used on it.</li>
          <li>It lasts about 400 days. Clearing this site's data in your browser removes it.</li>
          <li>No fingerprinting. We don't try to identify your device any other way.</li>
        </ul>

        <h2>Who can see it</h2>
        <ul>
          <li><strong>People in your chats</strong> see what you send there.</li>
          <li><strong>Site staff</strong> (owner, admins and moderators) review reported and flagged messages. Staff with permission can read any conversation, including DMs and groups they're not in, and can watch one live as messages arrive. Members aren't told when this happens. Every view is logged.</li>
          <li>Staff can see moderation history and staff notes only for people ranked below them (regular members, or lower staff). The owner can see all of it.</li>
          <li>Staff actions (like bans, deleting files, opening or watching a chat, or viewing a deleted message) are written to an <strong>audit log</strong> that the owner and permitted staff can check.</li>
          <li>The <strong>owner</strong> can see activity statistics for accounts and conversations (counts, charts and moderation history, not message contents) for safety review. Flagged messages show a short excerpt saved when they were flagged.</li>
          <li>Chats are not end-to-end encrypted. The owner can technically access stored data.</li>
        </ul>

        <h2>The interaction map</h2>
        <ul>
          <li>The owner, and staff the owner gives permission to, can see a map of who interacts with whom.</li>
          <li>It's built from: groups you share, whether you have a DM with someone (and how many messages, not what they say), replies, mentions, reactions, and what times of day people are usually active.</li>
          <li>It only uses counts. It never shows message contents, including DMs.</li>
          <li>Every time someone opens the map, it's logged.</li>
        </ul>

        <h2>Safety checks</h2>
        <ul>
          <li>Every message is checked by a built-in word filter on our server before it's sent.</li>
          <li>
            Text messages are then checked by an automated AI. To do that, the message text (not files, not your profile) is
            sent to {providers.length ? 'one of these AI services: ' : 'an AI service chosen by the owner.'}
            {providers.length > 0 && <strong>{providers.join(', ')}</strong>}
            {providers.length > 0 && '.'} Free AI services may keep or use what they receive under their own policies.
          </li>
          <li>Only about the first 2,000 characters of a message are checked.</li>
          <li>The AI looks for things like bullying, hate, threats, sexual content, self-harm, scams, sharing private info, illegal stuff, and <strong>cheating on tests</strong> (like sharing answers to a test that's happening now or coming up). Studying together and homework help are fine.</li>
          <li>Minor, low-level results are cleared automatically and don't count against you.</li>
          <li>Real people on the staff review flagged messages. Flagged messages can be hidden and count against your account.</li>
        </ul>

        <h2>Spam and speed limits</h2>
        <ul>
          <li>If you send messages or reactions too fast, you'll be asked to slow down for a moment.</li>
          <li>If you send almost the same message again within a couple of minutes, it may be blocked (&ldquo;Looks like you're repeating yourself&rdquo;). Staff can switch this off.</li>
          <li>Group chats can have slow mode, which makes everyone wait a bit between messages.</li>
        </ul>

        <h2>Files and uploads</h2>
        <ul>
          <li>Photos, voice messages and other files you upload are stored so others in the chat can see them.</li>
          <li>Admins can delete any uploaded file, and can clear out old files or files nothing uses anymore. When that happens, the file disappears from the message.</li>
          <li>Voice calls are not recorded. The sound passes through Cloudflare's relay, so people in a call cannot see each other's IP address. We keep only a note in the chat that a call started.</li>
          <li>The owner can set voice messages to delete themselves automatically after a while.</li>
        </ul>

        <h2>Profiles and custom roles</h2>
        <ul>
          <li>The owner can create custom roles (a name, symbol and colour) and give them to people. They show on your profile and next to your name.</li>
          <li>Some roles also show stats on your profile, like when you joined, messages sent, reactions received, themes unlocked, or days active.</li>
        </ul>

        <h2>Other services</h2>
        <ul>
          <li><strong>Hosting:</strong> {app} runs on Cloudflare, which stores the database and files.</li>
          <li><strong>GIFs:</strong> GIF searches go to KLIPY through our server, with an anonymous ID instead of your account. GIF images load from KLIPY's servers (or through our server, if your network blocks KLIPY).</li>
          <li><strong>Push notifications</strong> (only if you turn them on) travel through your browser's push service (for example Google, Apple or Mozilla). You can hide message text in them in Settings → Notifications.</li>
        </ul>

        <h2>Your choices</h2>
        <ul>
          <li>Edit or delete your messages. When you delete a message, it disappears for everyone in the chat.</li>
          <li>For safety, staff with permission can still view a deleted message (its text and attachment) for up to 30 days after it was deleted. Every view is logged. After that it is permanently erased, along with its file. The owner can shorten this period or turn it off, but not make it longer. The same applies when staff delete a message.</li>
          <li>Hide your profile from Discover and turn off read receipts in Settings → Privacy.</li>
          <li>Clear this site's data in your browser to remove the device cookie and its stored copy.</li>
        </ul>

        <h2>Deleting your account</h2>
        <ul>
          <li>You can delete your account in Settings → Account (you'll need your password).</li>
          <li>This removes your profile, settings and avatar, every message you sent (in DMs and groups), reactions, poll votes, stars, saved messages, group memberships, scheduled messages, push sign-ups, custom roles, moderation flags and staff notes about you, and your device links.</li>
          <li>Photos, voice messages and other files you uploaded are deleted from storage too, within minutes. A copy someone else forwarded stays with their message.</li>
          <li>If someone replied to one of your messages, their reply stays and its quote shows the message as deleted.</li>
          <li>Messages you deleted earlier that staff could still view are erased immediately too.</li>
          <li>Groups you made are handed to another member (the longest-standing one) and keep everyone else's messages. Chats with nobody left are deleted, and so are DMs where the other person never wrote anything.</li>
          <li>Device bans stay in place, and if your account was banned or suspended, sign-ups from its devices stay paused as they would have.</li>
          <li>The audit log of staff actions is kept.</li>
          <li>The site owner has to hand over ownership before deleting their own account.</li>
        </ul>

        <h2>Changes and contact</h2>
        <p>If this policy changes, the updated version will be posted here. Questions? Contact the site owner.</p>
        <p className="pp-foot">Last updated {new Date(2026, 11, 22).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })}.</p>
      </article>
    </div>
  )
}
