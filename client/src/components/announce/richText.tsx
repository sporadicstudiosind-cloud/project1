import { Fragment, type ReactNode } from 'react'

// Markdown-lite for announcements: line breaks and links. React escapes all text; only http(s) URLs become links, so
// nothing in a post can inject markup or a javascript: link.
const URL_RE = /https?:\/\/[^\s<>"']+/g
const TRAILING = /[.,;:!?)\]]+$/

function linkify(line: string): ReactNode[] {
  const out: ReactNode[] = []
  let last = 0
  let key = 0
  for (const m of line.matchAll(URL_RE)) {
    const start = m.index ?? 0
    const url = m[0].replace(TRAILING, '') // sentence punctuation after a link stays as text
    if (start > last) out.push(line.slice(last, start))
    out.push(
      <a key={key++} href={url} target="_blank" rel="noopener noreferrer nofollow">
        {url}
      </a>,
    )
    last = start + url.length
  }
  if (last < line.length) out.push(line.slice(last))
  return out
}

export function RichText({ text, className }: { text: string; className?: string }) {
  return (
    <div className={`announce-text ${className ?? ''}`.trim()}>
      {text.split('\n').map((line, i) => (
        <Fragment key={i}>
          {i > 0 && <br />}
          {linkify(line)}
        </Fragment>
      ))}
    </div>
  )
}
