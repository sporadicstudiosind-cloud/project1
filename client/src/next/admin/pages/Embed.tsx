import type { ReactNode } from 'react'

/** Wraps a 1.4 tab so it sits inside the new layout; admin.css restyles it through ds tokens. */
export function Embed({ children }: { children: ReactNode }) {
  return <div className="adm-embed" data-embedded="1.4">{children}</div>
}
