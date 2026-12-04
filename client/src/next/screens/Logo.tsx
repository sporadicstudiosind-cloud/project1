import { useId } from 'react'

export interface LogoProps { size?: number; className?: string; title?: string }

/** Squircle body with a small speech tail at the bottom-left. */
const BODY = 'M64 8C106 8 120 22 120 64S106 120 64 120c-8 0-15-.5-21-1.6L24 126c-2.2.9-4.2-1.1-3.4-3.3l4.6-13.4C12 100 8 86 8 64 8 22 22 8 64 8z'
/** A clean geometric S. */
const S = 'M80.5 44.5c-2.6-5.6-8.6-9.2-16.6-9.2-9.6 0-16.6 5.1-16.6 12.4 0 15.6 34.2 9 34.2 26.1 0 8.1-7.6 13.6-17.7 13.6-8.6 0-15.2-3.6-18.2-9.6'

/**
 * SillyChat 1.5 mark: a clean glassy "S" inside a tailed squircle.
 * Colours follow the theme through --ds-accent / --ds-accent-3 (login overrides them to blue/cyan).
 */
export function Logo({ size = 64, className, title }: LogoProps) {
  const uid = useId().replace(/:/g, '')
  const fill = `lf-${uid}`, sheen = `lsh-${uid}`, depth = `ld-${uid}`, clip = `lc-${uid}`
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 128 128" role={title ? 'img' : undefined} aria-label={title} aria-hidden={title ? undefined : true} focusable="false">
      <defs>
        <linearGradient id={fill} x1="16" y1="8" x2="112" y2="124" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="var(--sc-logo-a, var(--ds-accent-3, #22d3ee))" />
          <stop offset="1" stopColor="var(--sc-logo-b, var(--ds-accent, #10b981))" />
        </linearGradient>
        <linearGradient id={sheen} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity="0.62" />
          <stop offset="0.48" stopColor="#fff" stopOpacity="0.1" />
          <stop offset="0.5" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
        <radialGradient id={depth} cx="0.5" cy="1" r="0.75">
          <stop offset="0" stopColor="#000" stopOpacity="0.22" />
          <stop offset="1" stopColor="#000" stopOpacity="0" />
        </radialGradient>
        <clipPath id={clip}><path d={BODY} /></clipPath>
      </defs>
      {/* glass body: tail on the right, tilted a touch */}
      <g transform="translate(64 64) scale(0.93) translate(-64 -64) rotate(-7 64 64) translate(128 0) scale(-1 1)">
      <path d={BODY} fill={`url(#${fill})`} fillOpacity="0.92" />
      <g clipPath={`url(#${clip})`}>
        <rect x="0" y="0" width="128" height="128" fill={`url(#${depth})`} />
        <rect x="0" y="0" width="128" height="72" fill={`url(#${sheen})`} />
      </g>
      {/* inner rim: bright top edge, faint everywhere else */}
      <path d={BODY} fill="none" stroke="#fff" strokeOpacity="0.35" strokeWidth="2" />
      <path d="M30 14.5C40 10 50 8.6 64 8.6c28 0 44 6.5 50.5 22" fill="none" stroke="#fff" strokeOpacity="0.75" strokeWidth="2" strokeLinecap="round" />
      </g>
      {/* S: soft drop shadow, then glassy white stroke */}
      <path d={S} fill="none" stroke="#001433" strokeOpacity="0.18" strokeWidth="13" strokeLinecap="round" transform="translate(0 2.5)" />
      <path d={S} fill="none" stroke="#fff" strokeOpacity="0.96" strokeWidth="12" strokeLinecap="round" />
      <path d={S} fill="none" stroke="#fff" strokeOpacity="0.9" strokeWidth="3" strokeLinecap="round" transform="translate(-1 -2.2)" style={{ mixBlendMode: 'soft-light' }} />
    </svg>
  )
}
