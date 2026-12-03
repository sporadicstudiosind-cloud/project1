import { useEffect, useState, type ReactNode } from 'react'
import {
  Avatar, Badge, Bubble, Button, Dialog, Dock, IconButton, Input, Menu, Popover, Sheet, Skeleton, Switch, Tabs,
  TextArea, ToastProvider, Tooltip, applyGlassLevel, detectGlassLevel, useToast,
  type GlassLevel, type MotionTier, type Scheme,
} from './ds'

const SCHEMES: Scheme[] = ['light', 'dark']
const MOTIONS: MotionTier[] = ['lite', 'full', 'max']
const GLASS: GlassLevel[] = ['full', 'reduced', 'off']

function Seg<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: T[]; onChange: (v: T) => void }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
      <strong style={{ fontSize: 13 }}>{label}</strong>
      <Tabs aria-label={label} tabs={options.map(o => ({ id: o, label: o }))} value={value} onChange={v => onChange(v as T)} />
    </div>
  )
}

function Row({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section style={{ display: 'grid', gap: 10 }}>
      <h3 style={{ margin: 0, fontSize: 'var(--ds-text-sm)', color: 'var(--ds-text-muted)', textTransform: 'uppercase', letterSpacing: '.06em' }}>{title}</h3>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center' }}>{children}</div>
    </section>
  )
}

function Showcase() {
  const toast = useToast()
  const [sw, setSw] = useState(true)
  const [tab, setTab] = useState('a')
  const [dlg, setDlg] = useState(false)
  const [sheet, setSheet] = useState<null | 'right' | 'bottom'>(null)
  const [dock, setDock] = useState('chats')
  return (
    <div style={{ display: 'grid', gap: 24 }}>
      <Row title="Buttons">
        <Button>Primary</Button><Button variant="secondary">Secondary</Button><Button variant="ghost">Ghost</Button>
        <Button variant="danger">Delete</Button><Button size="sm">Small</Button><Button size="lg">Large</Button>
        <Button loading>Saving</Button><Button disabled>Disabled</Button>
        <Tooltip text="Send it!"><IconButton label="Send" solid>➤</IconButton></Tooltip>
        <IconButton label="Emoji">☺</IconButton><IconButton label="More" size="sm">⋯</IconButton>
      </Row>
      <Row title="Fields">
        <div style={{ width: 240 }}><Input label="Display name" placeholder="Sillyhead" hint="Shown in chats" /></div>
        <div style={{ width: 240 }}><Input label="Invite code" defaultValue="oops" error="That code has expired" /></div>
        <div style={{ width: 280 }}><TextArea label="Bio" placeholder="Tell us something silly" /></div>
      </Row>
      <Row title="Switch and tabs">
        <Switch checked={sw} onChange={setSw} label="Soft sounds" /><Switch checked={false} onChange={() => {}} aria-label="Off example" />
        <Tabs aria-label="Demo" value={tab} onChange={setTab} tabs={[
          { id: 'a', label: 'Chats', content: 'Chats panel' }, { id: 'b', label: 'People', content: 'People panel' }, { id: 'c', label: 'Rooms', content: 'Rooms panel' }]} />
      </Row>
      <Row title="Menu, popover, dialog, sheet, toast">
        <Menu trigger={(p) => <Button variant="secondary" {...p}>Menu</Button>} items={[
          { id: 'r', label: 'Reply', icon: '↩', onSelect: () => toast('Replying') }, { id: 'p', label: 'Pin', icon: '📌', onSelect: () => toast('Pinned', { tone: 'success' }) },
          { type: 'separator', id: 's' }, { id: 'd', label: 'Delete', icon: '🗑', danger: true, onSelect: () => toast('Deleted', { tone: 'danger' }) }]} />
        <Popover trigger={(p) => <Button variant="secondary" {...p}>Popover</Button>}>
          <div style={{ padding: 8 }}><strong>Hello!</strong><div style={{ color: 'var(--ds-text-muted)', fontSize: 13 }}>Glass popover with any content.</div></div>
        </Popover>
        <Button variant="secondary" onClick={() => setDlg(true)}>Dialog</Button>
        <Button variant="secondary" onClick={() => setSheet('right')}>Side sheet</Button>
        <Button variant="secondary" onClick={() => setSheet('bottom')}>Bottom sheet</Button>
        <Button variant="secondary" onClick={() => toast('Message sent!', { tone: 'success' })}>Toast</Button>
      </Row>
      <Row title="Avatars and badges">
        <Avatar name="Pip Squeak" status="online" /><Avatar name="Moe Lester" status="away" size="lg" /><Avatar name="Dee N" status="dnd" size="sm" /><Avatar name="Off Line" status="offline" />
        <Badge kind="unread">3</Badge><Badge kind="mention">@2</Badge><Badge kind="unread">120</Badge><Badge kind="soft">New</Badge><Badge kind="success">Verified</Badge><Badge kind="warn">Muted</Badge><Badge>Plain</Badge>
      </Row>
      <Row title="Skeleton">
        <Skeleton circle width={40} height={40} /><div style={{ display: 'grid', gap: 8, width: 220 }}><Skeleton text width="80%" /><Skeleton text width="55%" /></div>
      </Row>
      <section style={{ display: 'grid', gap: 10 }}>
        <h3 style={{ margin: 0, fontSize: 'var(--ds-text-sm)', color: 'var(--ds-text-muted)', textTransform: 'uppercase', letterSpacing: '.06em' }}>Bubbles</h3>
        <div style={{ display: 'grid', gap: 2 }}>
          <Bubble from="them" position="first">did you see the cat</Bubble>
          <Bubble from="them" position="last">it is wearing a hat</Bubble>
          <div style={{ height: 6 }} />
          <Bubble from="me" position="first">NO WAY</Bubble>
          <Bubble from="me" position="middle">send a pic</Bubble>
          <Bubble from="me" position="last">immediately</Bubble>
        </div>
      </section>
      <Row title="Dock (hover or focus to expand)">
        <Dock activeId={dock} items={[
          { id: 'chats', label: 'Chats', icon: '💬', onSelect: () => setDock('chats') },
          { id: 'search', label: 'Search', icon: '🔎', onSelect: () => setDock('search') },
          { id: 'pins', label: 'Pinned', icon: '📌', badge: <Badge kind="mention">2</Badge>, onSelect: () => setDock('pins') },
          { id: 'gifs', label: 'GIFs', icon: '🎞', onSelect: () => setDock('gifs') }]} />
      </Row>
      <Dialog open={dlg} onClose={() => setDlg(false)} title="Delete this chat?"
        actions={<><Button variant="ghost" onClick={() => setDlg(false)}>Cancel</Button><Button variant="danger" onClick={() => setDlg(false)}>Delete</Button></>}>
        This removes it for everyone. It cannot be undone.
      </Dialog>
      <Sheet open={sheet !== null} onClose={() => setSheet(null)} side={sheet ?? 'right'} title="Chat info">
        <p style={{ color: 'var(--ds-text-muted)' }}>Members, media and settings live here.</p>
      </Sheet>
    </div>
  )
}

export default function DsPreview() {
  const [motion, setMotion] = useState<MotionTier>('full')
  const [glass, setGlass] = useState<GlassLevel>(() => detectGlassLevel())
  const [page, setPage] = useState<Scheme>('light')
  useEffect(() => { document.documentElement.dataset.motion = motion }, [motion])
  useEffect(() => { applyGlassLevel(glass) }, [glass])
  useEffect(() => { document.documentElement.dataset.scheme = page }, [page])
  return (
    <ToastProvider>
      <div className="ds-root" style={{ minHeight: '100dvh', padding: 'clamp(12px, 3vw, 32px)' }}>
        <div className="ds-glass" style={{ position: 'sticky', top: 8, zIndex: 20, display: 'flex', flexWrap: 'wrap', gap: 12, padding: 12, borderRadius: 'var(--ds-radius-4)', marginBottom: 20 }}>
          <strong style={{ fontSize: 'var(--ds-text-lg)' }}>SillyChat 1.5 design system</strong>
          <Seg label="Motion" value={motion} options={MOTIONS} onChange={setMotion} />
          <Seg label="Glass" value={glass} options={GLASS} onChange={setGlass} />
          <Seg label="Overlays" value={page} options={SCHEMES} onChange={setPage} />
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 560px), 1fr))', gap: 20 }}>
          {SCHEMES.map(s => (
            <div key={s} data-scheme={s} className="ds-root" style={{
              padding: 20, borderRadius: 'var(--ds-radius-4)', border: '1px solid var(--ds-border)', position: 'relative', overflow: 'hidden',
              background: `radial-gradient(500px 300px at 10% 0%, var(--ds-bg-glow-1), transparent 70%), radial-gradient(500px 300px at 100% 100%, var(--ds-bg-glow-2), transparent 70%), var(--ds-bg)`,
            }}>
              <h2 style={{ margin: '0 0 16px', fontSize: 'var(--ds-text-xl)', textTransform: 'capitalize' }}>{s}</h2>
              <Showcase />
            </div>
          ))}
        </div>
      </div>
    </ToastProvider>
  )
}
