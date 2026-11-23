import { Fragment, type ReactNode } from 'react'

// Order matters: code spans win over emphasis, URLs are matched last.
const TOKEN = /`([^`\n]+)`|\*\*(?!\s)([^*\n]+?)\*\*|\*(?!\s)([^*\n]+?)\*|(https?:\/\/[^\s<>"'`]+)/g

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

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const out: ReactNode[] = []
  let last = 0
  let i = 0
  for (const match of text.matchAll(TOKEN)) {
    const start = match.index ?? 0
    if (start > last) out.push(text.slice(last, start))
    const key = `${keyPrefix}-${i++}`
    const [full, code, bold, italic, url] = match
    let end = start + full.length
    if (code !== undefined) {
      out.push(<code key={key}>{code}</code>)
    } else if (bold !== undefined) {
      out.push(<strong key={key}>{renderInline(bold, key)}</strong>)
    } else if (italic !== undefined) {
      out.push(<em key={key}>{renderInline(italic, key)}</em>)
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
export function renderMarkdown(text: string): ReactNode[] {
  return renderInline(text, 'md').map((node, idx) => <Fragment key={idx}>{node}</Fragment>)
}
