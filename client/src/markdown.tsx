import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import { CustomEmojiImg } from './customEmoji'
import { UserLink, userIdByUsername } from './components/UserLink'

/** Set when rendering a chat message: @mentions of known people become profile links. */
interface MentionCtx {
  conversationId: number
}

// Inline tokens. Order matters: code spans win over emphasis, URLs are matched after emphasis
// (so "*see https://x*" becomes italics around a link), and the @mention alternative is last so
// URLs containing "@name" are still matched as links.
const TOKEN =
  /`([^`\n]+)`|~~(?!\s)([^~\n]+?)~~|\*\*(?!\s)([^*\n]+?)\*\*|\*(?!\s)([^*\n]+?)\*|(https?:\/\/[^\s<>"'`]+)|(?<![A-Za-z0-9_@])@([A-Za-z0-9_]{3,24})(?![A-Za-z0-9_])|(?<![A-Za-z0-9_]):([a-z0-9_]{2,32}):(?![A-Za-z0-9_])/g

const FENCE_OPEN = /^\s*```([^`\s]*)\s*$/
const FENCE_CLOSE = /^\s*```\s*$/
const QUOTE_LINE = /^>\s?(.*)$/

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

function renderInline(text: string, keyPrefix: string, myUsername?: string, mentionCtx?: MentionCtx): ReactNode[] {
  const out: ReactNode[] = []
  let last = 0
  let i = 0
  for (const match of text.matchAll(TOKEN)) {
    const start = match.index ?? 0
    if (start > last) out.push(text.slice(last, start))
    const key = `${keyPrefix}-${i++}`
    const [full, code, strike, bold, italic, url, mention, shortcode] = match
    let end = start + full.length
    if (shortcode !== undefined) {
      // ---- emoji ---- known custom shortcodes become images (CustomEmojiImg); unknown ones stay as typed text.
      out.push(<CustomEmojiImg key={key} shortcode={shortcode} />)
    } else if (code !== undefined) {
      out.push(<code key={key}>{code}</code>)
    } else if (strike !== undefined) {
      out.push(<del key={key}>{renderInline(strike, key, myUsername, mentionCtx)}</del>)
    } else if (bold !== undefined) {
      out.push(<strong key={key}>{renderInline(bold, key, myUsername, mentionCtx)}</strong>)
    } else if (italic !== undefined) {
      out.push(<em key={key}>{renderInline(italic, key, myUsername, mentionCtx)}</em>)
    } else if (url !== undefined) {
      const href = trimUrl(url)
      end = start + href.length
      out.push(
        <a key={key} href={href} target="_blank" rel="noopener noreferrer">
          {href}
        </a>,
      )
    } else if (mention !== undefined) {
      const lower = mention.toLowerCase()
      const forMe = lower === myUsername?.toLowerCase() || lower === 'everyone' || lower === 'all'
      // In a chat, a mention of someone you know is a chip that opens their profile card.
      const userId = mentionCtx && lower !== 'everyone' && lower !== 'all' ? userIdByUsername(mention, mentionCtx.conversationId) : undefined
      out.push(
        userId !== undefined ? (
          <UserLink key={key} userId={userId} name={`@${mention}`} className={forMe ? 'mention mention-me' : 'mention'} testid="mention-link">
            {full}
          </UserLink>
        ) : (
          <span key={key} className={forMe ? 'mention mention-me' : 'mention'}>
            {full}
          </span>
        ),
      )
    }
    last = end
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

type Block =
  | { kind: 'text'; text: string }
  | { kind: 'code'; code: string; lang: string }
  | { kind: 'quote'; text: string }

/** Splits a message body into text, fenced code and quote blocks. Unclosed fences run to the end. */
function parseBlocks(source: string): Block[] {
  const lines = source.split('\n')
  const blocks: Block[] = []
  let text: string[] = []
  let quote: string[] = []

  const flushText = () => {
    if (text.length) blocks.push({ kind: 'text', text: text.join('\n') })
    text = []
  }
  const flushQuote = () => {
    if (quote.length) blocks.push({ kind: 'quote', text: quote.join('\n') })
    quote = []
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const open = FENCE_OPEN.exec(line)
    if (open) {
      flushQuote()
      flushText()
      const body: string[] = []
      i++
      while (i < lines.length && !FENCE_CLOSE.test(lines[i])) body.push(lines[i++])
      blocks.push({ kind: 'code', code: body.join('\n'), lang: open[1] })
      continue
    }
    const q = QUOTE_LINE.exec(line)
    if (q) {
      flushText()
      quote.push(q[1])
      continue
    }
    flushQuote()
    text.push(line)
  }
  flushQuote()
  flushText()
  return blocks
}

function CodeBlock({ code, lang }: { code: string; lang: string }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<number | undefined>(undefined)

  useEffect(() => () => window.clearTimeout(timer.current), [])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => setCopied(false), 1500)
    } catch {
      // Clipboard can be blocked (insecure context, permissions); the code stays selectable.
    }
  }

  return (
    <div className="md-code" data-testid="code-block">
      <div className="md-code-head">
        <span className="md-code-lang">{lang || 'code'}</span>
        <button type="button" className="md-code-copy" onClick={() => void copy()} aria-label="Copy code">
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="md-code-pre">
        <code>{code}</code>
      </pre>
    </div>
  )
}

/**
 * Markdown-lite as React nodes: fenced code blocks, blockquotes, inline code, bold, italic,
 * strikethrough, links and @mentions. Never builds HTML strings: every piece of user text is a
 * React text child, so React escapes it. With `conversationId` (chat messages), @mentions of people you share a chat
 * with open their profile card.
 */
export function renderMarkdown(text: string, myUsername?: string, conversationId?: number): ReactNode[] {
  const mentionCtx: MentionCtx | undefined = conversationId !== undefined ? { conversationId } : undefined
  return parseBlocks(text).map((block, idx) => {
    const key = `b${idx}`
    if (block.kind === 'code') {
      return <CodeBlock key={key} code={block.code} lang={block.lang} />
    }
    if (block.kind === 'quote') {
      return (
        <blockquote key={key} className="md-quote">
          {renderInline(block.text, key, myUsername, mentionCtx)}
        </blockquote>
      )
    }
    return <Fragment key={key}>{renderInline(block.text, key, myUsername, mentionCtx)}</Fragment>
  })
}
