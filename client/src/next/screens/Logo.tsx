import { useId } from 'react'

export interface LogoProps { size?: number; className?: string; title?: string }

/**
 * SillyChat 1.5 mark: a glass squircle bubble with a chunky "S" ribbon, a gloss highlight and two tiny
 * floating bubbles. Colours follow the user's theme through --ds-accent / --ds-accent-2.
 */
export function Logo({ size = 64, className, title }: LogoProps) {
  const uid = useId().replace(/:/g, '')
  const g = `lg-${uid}`, s = `ls-${uid}`, h = `lh-${uid}`
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 128 128" role={title ? 'img' : undefined} aria-label={title} aria-hidden={title ? undefined : true} focusable="false">
      <defs>
        <linearGradient id={g} x1="12" y1="8" x2="112" y2="124" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="var(--ds-accent-2, #7b5cff)" />
          <stop offset="1" stopColor="var(--ds-accent, #d61f5e)" />
        </linearGradient>
        <linearGradient id={s} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity="1" />
          <stop offset="1" stopColor="#fff" stopOpacity="0.78" />
        </linearGradient>
        <radialGradient id={h} cx="0.3" cy="0.12" r="0.8">
          <stop offset="0" stopColor="#fff" stopOpacity="0.7" />
          <stop offset="0.6" stopColor="#fff" stopOpacity="0" />
        </radialGradient>
      </defs>
      {/* tail + body: one soft bubble */}
      <path d="M64 6c30 0 54 20 54 50s-24 50-54 50c-6 0-11-.7-16-2L20 120c-2 1-4-.5-3.3-2.7l6-21C13 87 10 72 10 56 10 26 34 6 64 6z" fill={`url(#${g})`} />
      <path d="M64 6c30 0 54 20 54 50s-24 50-54 50c-6 0-11-.7-16-2L20 120c-2 1-4-.5-3.3-2.7l6-21C13 87 10 72 10 56 10 26 34 6 64 6z" fill={`url(#${h})`} />
      <path d="M64 7c29 0 53 19 53 49" fill="none" stroke="#fff" strokeOpacity="0.55" strokeWidth="1.5" strokeLinecap="round" />
      {/* S ribbon */}
      <path d="M80 40c-3-6-9-9-16-9-9 0-16 5-16 12 0 16 34 8 34 25 0 8-7 13-17 13-8 0-15-3-18-10" fill="none" stroke="#000" strokeOpacity="0.14" strokeWidth="14" strokeLinecap="round" transform="translate(0 2)" />
      <path d="M80 40c-3-6-9-9-16-9-9 0-16 5-16 12 0 16 34 8 34 25 0 8-7 13-17 13-8 0-15-3-18-10" fill="none" stroke={`url(#${s})`} strokeWidth="14" strokeLinecap="round" />
      {/* floating bubbles */}
      <circle cx="108" cy="22" r="6" fill="#fff" fillOpacity="0.9" />
      <circle cx="119" cy="38" r="3" fill="#fff" fillOpacity="0.65" />
    </svg>
  )
}
