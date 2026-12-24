import type { ReactNode } from 'react'

function Svg({ size = 20, children }: { size?: number; children: ReactNode }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {children}
    </svg>
  )
}
export const InfoGlyph = ({ size }: { size?: number }) => <Svg size={size}><circle cx="12" cy="12" r="8.5" /><path d="M12 11v5M12 8h.01" /></Svg>
export const ArchiveGlyph = ({ size }: { size?: number }) => <Svg size={size}><rect x="3.5" y="4.5" width="17" height="4.5" rx="1.5" /><path d="M5 9v9a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 18V9M10 13h4" /></Svg>
export const MegaphoneGlyph = ({ size }: { size?: number }) => <Svg size={size}><path d="M4 10v4l11 4V6L4 10ZM15 9.5a3 3 0 0 1 0 5M7 14.5l1 4.5h2.5l-1-3.5" /></Svg>
export const BookmarkGlyph = ({ size }: { size?: number }) => <Svg size={size}><path d="M7 4.5h10a1 1 0 0 1 1 1V20l-6-4-6 4V5.5a1 1 0 0 1 1-1Z" /></Svg>
export const BellOffGlyph = ({ size }: { size?: number }) => <Svg size={size}><path d="M6 16.5V11a6 6 0 0 1 9-5.2M18 11v5.5l1.5 1.5H8M10 20.5a2.2 2.2 0 0 0 4 0M4 4l16 16" /></Svg>
export const CompassGlyph = ({ size }: { size?: number }) => <Svg size={size}><circle cx="12" cy="12" r="8.5" /><path d="m15.5 8.5-2 5-5 2 2-5 5-2Z" /></Svg>
export const PanelGlyph = ({ size }: { size?: number }) => <Svg size={size}><rect x="3.5" y="4.5" width="17" height="15" rx="3.5" /><path d="M9 4.5v15" /></Svg>
export const GripGlyph = ({ size }: { size?: number }) => <Svg size={size}><circle cx="9" cy="7" r=".8" /><circle cx="15" cy="7" r=".8" /><circle cx="9" cy="12" r=".8" /><circle cx="15" cy="12" r=".8" /><circle cx="9" cy="17" r=".8" /><circle cx="15" cy="17" r=".8" /></Svg>
export const AddPersonGlyph = ({ size }: { size?: number }) => <Svg size={size}><circle cx="10" cy="8" r="3.6" /><path d="M3.5 19.5c.6-3.6 3.2-5.5 6.5-5.5 1.5 0 2.8.4 3.9 1.1M18 13.5v6M15 16.5h6" /></Svg>
export const PollGlyph = ({ size }: { size?: number }) => <Svg size={size}><path d="M5 19.5v-6M12 19.5v-15M19 19.5v-10" /></Svg>
export const LinkGlyph = ({ size }: { size?: number }) => <Svg size={size}><path d="M10 14a4 4 0 0 0 6 .4l2.6-2.6a4 4 0 0 0-5.7-5.7L11.5 7.5M14 10a4 4 0 0 0-6-.4l-2.6 2.6a4 4 0 0 0 5.7 5.7l1.4-1.4" /></Svg>
export const CopyGlyph = ({ size }: { size?: number }) => <Svg size={size}><rect x="8.5" y="8.5" width="11" height="11" rx="2.5" /><path d="M15.5 8.5V7A2.5 2.5 0 0 0 13 4.5H7A2.5 2.5 0 0 0 4.5 7v6A2.5 2.5 0 0 0 7 15.5h1.5" /></Svg>
export const ForwardGlyph = ({ size }: { size?: number }) => <Svg size={size}><path d="m14 6 6 5.5-6 5.5v-3.5c-5 0-8 1.5-10 4.5.5-5 3.5-8.5 10-8.5V6Z" /></Svg>
export const CalendarGlyph = ({ size }: { size?: number }) => <Svg size={size}><rect x="4" y="5.5" width="16" height="14.5" rx="3" /><path d="M4 10.5h16M8.5 3.5v4M15.5 3.5v4" /></Svg>
export const UnreadGlyph = ({ size }: { size?: number }) => <Svg size={size}><path d="M13 5.5H7.5A3 3 0 0 0 4.500 8.500V14a3 3 0 0 0 3 3H9l3 3 3-3h1.500a3 3 0 0 0 3-3v-2.500" /><circle cx="18" cy="6.500" r="2.500" fill="currentColor" /></Svg>
export const BulbGlyph = ({ size }: { size?: number }) => <Svg size={size}><path d="M9 17.5h6M10 20.500h4M8.500 14.500a6 6 0 1 1 7 0c-.5.4-.8 1-.8 1.600v1.400H9.300v-1.400c0-.6-.3-1.200-.8-1.600Z" /></Svg>
export const GavelGlyph = ({ size }: { size?: number }) => <Svg size={size}><path d="M12 4v15.500M7.500 19.500h9M5 7.500l7-2 7 2M5 7.500l-2.500 6a2.700 2.700 0 0 0 5 0L5 7.500ZM19 7.500l-2.500 6a2.700 2.700 0 0 0 5 0l-2.500-6Z" /></Svg>
