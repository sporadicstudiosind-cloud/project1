import { useEffect, useState } from 'react'
import { useServerMeta } from './shell/meta'
import { PrivacyLink } from './PrivacyPolicy'
import '../privacy.css'

/** Opens on #terms from anywhere (signed in or not). Close returns to where you were. */
export function useTermsRoute(): [boolean, () => void] {
  const [open, setOpen] = useState(() => location.hash === '#terms')
  useEffect(() => {
    const on = () => setOpen(location.hash === '#terms')
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  const close = () => {
    if (history.length > 1 && location.hash === '#terms') history.back()
    else { history.replaceState(null, '', location.pathname + location.search); setOpen(false) }
  }
  return [open, close]
}

export function TermsLink({ children = 'Terms of Service', testId = 'terms-link' }: { children?: string; testId?: string }) {
  return <a href="#terms" className="privacy-link" data-testid={testId}>{children}</a>
}

export function TermsOfService({ onClose }: { onClose: () => void }) {
  const meta = useServerMeta()
  const app = meta.appName || 'SillyChat'

  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    document.addEventListener('keydown', k)
    return () => document.removeEventListener('keydown', k)
  }, [onClose])

  return (
    <div className="pp-backdrop" role="dialog" aria-modal="true" aria-labelledby="tos-title" data-testid="terms-of-service">
      <article className="pp-sheet">
        <header className="pp-head">
          <h1 id="tos-title">Terms of Service</h1>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>✕</button>
        </header>
        <p className="pp-lede">
          These are the rules for using {app}. By making an account, you agree to them. Short version: you have to be 13
          or older, be kind, don't break things, and staff can step in when someone breaks the rules.
        </p>

        <h2>Who can use {app}</h2>
        <ul>
          <li>{app} is for people <strong>13 and older</strong>. If you're under 13, please don't make an account.</li>
          <li>If we find out an account belongs to someone under 13, we'll remove it.</li>
        </ul>

        <h2>Your account</h2>
        <ul>
          <li>One account is for one person. Don't share it.</li>
          <li>Keep your password safe and don't give it to anyone, not even friends.</li>
          <li>You're responsible for what happens on your account. If you think someone else got in, change your password in Settings → Account.</li>
        </ul>

        <h2>Community rules</h2>
        <p>When you use {app}, don't:</p>
        <ul>
          <li>Be mean on purpose. Be respectful, even when you disagree.</li>
          <li>Harass, bully or threaten anyone, or post hate about who someone is.</li>
          <li>Post sexual content.</li>
          <li>Share someone else's private info (like their address, phone number, or photos of them without asking).</li>
          <li>Spam or flood chats with lots of messages, repeated messages, or junk.</li>
          <li><strong>Cheat on tests or schoolwork</strong> through the chat, like sharing answers to a test that's happening now or coming up. Studying together and homework help are fine.</li>
          <li>Make a new account to get around a ban or suspension.</li>
          <li>Pretend to be someone else, including staff.</li>
          <li>Use a username or display name that breaks these rules. Names are checked too: an account with a rule-breaking name is hidden until it picks a new one, and staff can reset or lock a name.</li>
          <li>Post anything illegal.</li>
          <li>Try to break or hack the site, or get around the filters and safety checks.</li>
        </ul>
        <p>See something that breaks these rules? Use <strong>Report</strong> on the message so staff can take a look.</p>

        <h2>What you post</h2>
        <ul>
          <li>What you post is yours. You own your messages, images and files.</li>
          <li>By posting, you give {app} permission to store it and show it to the people in that chat. We need that just to make the app work.</li>
          <li>Staff can hide or remove content that breaks the rules.</li>
        </ul>

        <h2>Moderation</h2>
        <ul>
          <li>Messages are checked by a word filter and an automated AI, and real people on the staff (the owner, admins and moderators) review what gets flagged or reported. Staff with permission can also read or watch any chat, and can view deleted messages for up to 30 days after they were deleted. Every view is logged (see the Privacy Policy).</li>
          <li>If you break the rules, staff may give you a <strong>warning</strong>, hide or delete messages, or add <strong>strikes</strong> to your account.</li>
          <li>Enough strikes can lead to an automatic <strong>suspension</strong> (a time-out) or a <strong>ban</strong>. Staff can also suspend or ban accounts directly, or delete them.</li>
          <li>While an account on a device is suspended or banned, new sign-ups from that device are paused. Signing in to other existing accounts still works.</li>
          <li>If you keep coming back to get around a ban, the owner can block your device from SillyChat entirely.</li>
          <li>Staff make the final call on what breaks the rules.</li>
          <li>Think a decision was wrong? You can ask for it to be looked at again by contacting the site owner.</li>
        </ul>

        <h2>Privacy</h2>
        <ul>
          <li>Our <PrivacyLink testId="tos-privacy-link">Privacy policy</PrivacyLink> explains what we keep and who can see it.</li>
          <li><strong>We don't sell your data.</strong></li>
          <li>There are no ads on {app}.</li>
        </ul>

        <h2>The service</h2>
        <ul>
          <li>{app} is free to use.</li>
          <li>It's provided &ldquo;as is&rdquo;. We try to keep it running well, but we can't promise it will always work, be bug-free, or never lose anything.</li>
          <li>The site may change or go down sometimes, for example for maintenance.</li>
          <li>Features can be added, changed or removed at any time.</li>
        </ul>

        <h2>Ending things</h2>
        <ul>
          <li>You can delete your account any time in Settings → Account (you'll need your password).</li>
          <li>We can suspend or ban accounts that break these rules.</li>
        </ul>

        <h2>Changes to these terms</h2>
        <p>
          If these terms change, the new version will be posted here with a new date. If you keep using {app} after that,
          it means you're OK with the new terms. Questions? Contact the site owner.
        </p>
        <p className="pp-foot">Last updated: November 30, 2026.</p>
      </article>
    </div>
  )
}
