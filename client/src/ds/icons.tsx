import type { ReactNode, SVGProps } from 'react'

const P = (d: string) => <path d={d} />
const paths: Record<string, ReactNode> = {
  chat: P('M21 11.5a8.5 8.5 0 0 1-12.4 7.5L3 20.5l1.5-5A8.5 8.5 0 1 1 21 11.5Z'),
  search: <><circle cx="11" cy="11" r="6.5" />{P('m20 20-4.2-4.2')}</>,
  pin: <>{P('M9 4h6l-1 6 3 3H7l3-3-1-6Z')}{P('M12 13v7')}</>,
  image: <><rect x="3.5" y="4.5" width="17" height="15" rx="3.5" /><circle cx="9" cy="10" r="1.6" />{P('m4 17 5-4.5 4 3.5 3-2.5 4 3.5')}</>,
  gif: <><rect x="3" y="5.5" width="18" height="13" rx="4" />{P('M10 10.2a2.4 2.4 0 1 0 0 3.6V12h-1.4M13.5 9.5v5M16 14.5v-5h2.5M16 12h2')}</>,
  smile: <><circle cx="12" cy="12" r="8.5" />{P('M8.5 14a4.2 4.2 0 0 0 7 0M9 9.8v.4M15 9.8v.4')}</>,
  send: P('M20.5 3.5 10 14M20.5 3.5l-6.5 17-3-6.5L4.5 11l16-7.5Z'),
  plus: P('M12 5v14M5 12h14'),
  settings: <><circle cx="12" cy="12" r="3" />{P('M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1.08-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z')}</>,
  bell: P('M6 16.5V11a6 6 0 1 1 12 0v5.5l1.5 1.5h-15L6 16.5ZM10 20.5a2.2 2.2 0 0 0 4 0'),
  users: <><circle cx="9" cy="8.5" r="3.2" />{P('M3 19.5a6 6 0 0 1 12 0M16 5.6a3.2 3.2 0 0 1 0 5.8M18 14a6 6 0 0 1 3 5.5')}</>,
  user: <><circle cx="12" cy="8.5" r="3.7" />{P('M4.5 20a7.5 7.5 0 0 1 15 0')}</>,
  shield: <>{P('M12 3.5 19 6v5.5c0 4.2-2.9 7.4-7 9-4.1-1.6-7-4.8-7-9V6l7-2.5Z')}{P('m9 12 2.2 2.2L15.2 10')}</>,
  crown: P('m4 8 4.2 4L12 5.5 15.8 12 20 8l-1.5 10h-13L4 8Z'),
  flag: P('M5.5 21V4.5M5.5 5h12l-2.5 4 2.5 4h-12'),
  trash: P('M4.5 7h15M10 3.5h4M6.5 7l.8 12a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4l.8-12M10 11v5M14 11v5'),
  edit: P('M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4ZM13.5 6.5l4 4'),
  reply: P('M9.5 7 4 12l5.5 5M4.5 12H14a6 6 0 0 1 6 6v.5'),
  more: <><circle cx="5.5" cy="12" r="1.2" /><circle cx="12" cy="12" r="1.2" /><circle cx="18.5" cy="12" r="1.2" /></>,
  close: P('m6 6 12 12M18 6 6 18'),
  check: P('m5 12.5 4.5 4.5L19 7.5'),
  'chevron-left': P('m14.5 6-6 6 6 6'),
  'chevron-right': P('m9.5 6 6 6-6 6'),
  'chevron-down': P('m6 9.5 6 6 6-6'),
  home: P('M4 11 12 4l8 7M6 9.5V19a1 1 0 0 0 1 1h3.5v-5h3v5H17a1 1 0 0 0 1-1V9.5'),
  at: <><circle cx="12" cy="12" r="3.6" />{P('M15.6 8.5V13a2.4 2.4 0 0 0 4.8 0V12a8.4 8.4 0 1 0-3.4 6.7')}</>,
  lock: <><rect x="5" y="10.5" width="14" height="10" rx="3" />{P('M8 10.5V8a4 4 0 0 1 8 0v2.5')}</>,
  moon: P('M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5Z'),
  sun: <><circle cx="12" cy="12" r="4" />{P('M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6 7 7M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4')}</>,
  sparkle: P('M12 3.5c.7 4.6 2.4 6.3 7 7-4.6.7-6.3 2.4-7 7-.7-4.6-2.4-6.3-7-7 4.6-.7 6.3-2.4 7-7ZM19 16.5v3M17.5 18h3'),
  palette: <>{P('M12 3.5a8.5 8.5 0 1 0 0 17c1.4 0 2-1 1.4-2-.6-1.1 0-2.5 1.4-2.5H17a3.5 3.5 0 0 0 3.5-3.5C20.5 7 16.8 3.5 12 3.5Z')}<circle cx="8" cy="11" r=".8" /><circle cx="11" cy="7.8" r=".8" /><circle cx="15.2" cy="8.6" r=".8" /></>,
  mic: <><rect x="9" y="3.5" width="6" height="11" rx="3" />{P('M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v2.5')}</>,
  expand: P('M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7'),
  shrink: P('M20 10h-6V4M14 10l6.5-6.5M4 14h6v6M10 14l-6.5 6.5'),
  'mic-off': <>{P('M9 9.5V11a3 3 0 0 0 4.6 2.5M15 11V6.5a3 3 0 0 0-5.7-1.3M5.5 11.5a6.5 6.5 0 0 0 10 5.5M18.5 11.5a6.5 6.5 0 0 1-.6 2.7M12 18v2.5M4 4l16 16')}</>,
  phone: P('M6.6 4h2.7l1.6 4.2-2 1.5a11.5 11.5 0 0 0 5.4 5.4l1.5-2 4.2 1.6v2.7A2.1 2.1 0 0 1 17.9 19.5 14.4 14.4 0 0 1 4.5 6.1 2.1 2.1 0 0 1 6.6 4Z'),
  paperclip: P('m19.5 11-7.4 7.4a4.5 4.5 0 0 1-6.4-6.4l8-8a3 3 0 0 1 4.3 4.3l-8 8a1.5 1.5 0 0 1-2.2-2.2l7-7'),
  eye: <>{P('M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z')}<circle cx="12" cy="12" r="2.8" /></>,
  ban: <><circle cx="12" cy="12" r="8.5" />{P('m6 6 12 12')}</>,
  clock: <><circle cx="12" cy="12" r="8.5" />{P('M12 7.5V12l3 2')}</>,
  hash: P('M9.5 4 8 20M16 4l-1.5 16M4.5 9h16M3.5 15h16'),
  logout: P('M10 4.5H6.5a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2H10M15 8l4 4-4 4M19 12H9.5'),
  menu: P('M4 7h16M4 12h16M4 17h16'),
  star: P('m12 3.8 2.5 5.2 5.6.8-4.1 4 1 5.6L12 16.6 7 19.4l1-5.6-4.1-4 5.6-.8L12 3.8Z'),
}

export type IconName = keyof typeof paths
export const ICON_NAMES = Object.keys(paths) as IconName[]
export interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'name'> { name: IconName; size?: number }

export function Icon({ name, size = 22, ...rest }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" {...rest}>
      {paths[name]}
    </svg>
  )
}
