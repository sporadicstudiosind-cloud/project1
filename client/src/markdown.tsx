import { Fragment, type ReactNode } from 'react'

// Order matters: code spans win over emphasis, URLs are matched last.
// The @mention alternative is last so URLs containing "@name" are still matched as links.
const TOKEN = /`([^`\n]+)`|\*\*(?!\s)([^*\n]+?)\*\*|\*(?!\s)([^*\n]+?)\*|(https?:\/\/[^\s<>"'`]+)|(?<![A-Za-z0-9_@])@([A-Za-z0-9_]{3,24})(?![A-Za-z0-9_])/g

/** Strips trailing punctuation from an auto-detected URL, keeping balanced parentheses. */
function trimUrl(url: string): string {
  let href = url.replace(/[.,!?;:]+$/, '')
  while (href.endsWith(')')) {
    const opens = href.split('(').length - 1
    const closes = href.split(')').length - 1
    if (closes <= opens) break
    href = href.slice(0, -1).replace(/[.,!?;:]+$/, '')
  }
  return href
}

function renderInline(text: string, keyPrefix: string, myUsername?: string): ReactNode[] {
  const out: ReactNode[] = []
  let last = 0
  let i = 0
  for (const match of text.matchAll(TOKEN)) {
    const start = match.index ?? 0
    if (start > last) out.push(text.slice(last, start))
    const key = `${keyPrefix}-${i++}`
    const [full, code, bold, italic, url, mention] = match
    let end = start + full.length
    if (code !== undefined) {
      out.push(<code key={key}>{code}</code>)
    } else if (bold !== undefined) {
      out.push(<strong key={key}>{renderInline(bold, key, myUsername)}</strong>)
    } else if (italic !== undefined) {
      out.push(<em key={key}>{renderInline(italic, key, myUsername)}</em>)
    } else if (mention !== undefined) {
      const lower = mention.toLowerCase()
      const forMe = lower === myUsername?.toLowerCase() || lower === 'everyone' || lower === 'all'
      out.push(
        <span key={key} className={forMe ? 'mention mention-me' : 'mention'}>
          {full}
        </span>,
      )
    } else if (url !== undefined) {
      const href = trimUrl(url)
      end = start + href.length
      out.push(
        <a key={key} href={href} target="_blank" rel="noopener noreferrer">
          {href}
        </a>,
      )
    }
    last = end
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

/**
 * Markdown-lite as React nodes. Never builds HTML strings: every piece of user text
 * is rendered as a text child, so React escapes it.
 */
export function renderMarkdown(text: string, myUsername?: string): ReactNode[] {
  return renderInline(text, 'md', myUsername).map((node, idx) => <Fragment key={idx}>{node}</Fragment>)
}
