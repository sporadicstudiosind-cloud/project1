import type { ReactNode } from 'react'

export type FIconName = 'pin' | 'archive' | 'more' | 'mic' | 'stop' | 'poll' | 'forward' | 'block' | 'chevron'

const PATHS: Record<FIconName, ReactNode> = {
  pin: (
    <>
      <path d="M12 17v5" />
      <path d="M9 10.76V6h6v4.76l2 3.24H7z" />
      <path d="M8 3h8" />
    </>
  ),
  archive: (
    <>
      <rect x="2" y="3" width="20" height="5" rx="1" />
      <path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8" />
      <path d="M10 12h4" />
    </>
  ),
  more: (
    <>
      <circle cx="12" cy="5" r="1" />
      <circle cx="12" cy="12" r="1" />
      <circle cx="12" cy="19" r="1" />
    </>
  ),
  mic: (
    <>
      <rect x="9" y="2" width="6" height="12" rx="3" />
      <path d="M19 10v1a7 7 0 0 1-14 0v-1" />
      <path d="M12 18v4" />
    </>
  ),
  stop: <rect x="6" y="6" width="12" height="12" rx="2" />,
  poll: <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />,
  forward: (
    <>
      <path d="m15 17 5-5-5-5" />
      <path d="M4 18v-2a4 4 0 0 1 4-4h12" />
    </>
  ),
  block: (
    <>
      <circle cx="12" cy="12" r="10" />
      <path d="m4.9 4.9 14.2 14.2" />
    </>
  ),
  chevron: <path d="m6 9 6 6 6-6" />,
}

/** Icons for the features sprint. Kept separate from Icon.tsx, which other workers edit. */
export function FIcon({ name, size = 16 }: { name: FIconName; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  )
}
