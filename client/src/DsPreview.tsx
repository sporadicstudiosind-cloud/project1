import { useEffect, useState, type ReactNode } from 'react'
import {
  Avatar, Badge, Bubble, BubbleGroup, Button, Dialog, Dock, Icon, IconButton, Input, Menu, Popover, Sheet, Skeleton, Sparkles,
  Switch, Tabs, TextArea, ToastProvider, Tooltip, applyGlassLevel, detectGlassLevel, useToast, ICON_NAMES,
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

function Card({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="ds-glass ds-card" style={{ display: 'grid', gap: 12 }}>
      <div>
        <h3 className="ds-heading ds-heading--md" style={{ margin: 0, fontSize: 'var(--ds-text-lg)' }}>{title}</h3>
        {note && <div style={{ fontSize: 'var(--ds-text-xs)', color: 'var(--ds-text-muted)' }}>{note}</div>}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center' }}>{children}</div>
    </section>
  )
}

function Showcase({ interactive }: { interactive: boolean }) {
  const toast = useToast()
  const [sw, setSw] = useState(true)
  const [tab, setTab] = useState('a')
  const [dlg, setDlg] = useState(false)
  const [sheet, setSheet] = useState<null | 'right' | 'bottom'>(null)
  const [dock, setDock] = useState('chats')
  const [burst, setBurst] = useState(0)
  const [badges, setBadges] = useState(1)
  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <Card title="Buttons" note="Press and hold: they squash and stretch like jelly.">
        <Button icon={<Icon name="sparkle" size={18} />}>Primary</Button><Button variant="secondary">Secondary</Button><Button variant="ghost">Ghost</Button>
        <Button variant="danger" icon={<Icon name="trash" size={18} />}>Delete</Button><Button size="sm">Small</Button><Button size="lg">Large</Button>
        <Button loading>Saving</Button><Button disabled>Disabled</Button>
        <Tooltip text="Send it!">
          <span style={{ position: 'relative', display: 'inline-grid' }}>
            <IconButton label="Send" solid onClick={() => setBurst(n => n + 1)}><Icon name="send" /></IconButton><Sparkles burst={burst} />
          </span>
        </Tooltip>
        <IconButton label="Emoji"><Icon name="smile" /></IconButton><IconButton label="Attach"><Icon name="paperclip" /></IconButton><IconButton label="More" size="sm"><Icon name="more" size={18} /></IconButton>
      </Card>
      <Card title="Fields">
        <div style={{ width: 240 }}><Input label="Display name" placeholder="Sillyhead" hint="Shown in chats" /></div>
        <div style={{ width: 240 }}><Input label="Invite code" defaultValue="oops" error="That code has expired" /></div>
        <div style={{ width: 280 }}><TextArea label="Bio" placeholder="Tell us something silly" /></div>
      </Card>
      <Card title="Switch and tabs" note="Max motion: turning a switch on throws sparkles.">
        <Switch checked={sw} onChange={setSw} label="Soft sounds" /><Switch checked={false} onChange={() => {}} aria-label="Off example" />
        <Tabs aria-label="Demo" value={tab} onChange={setTab} tabs={[
          { id: 'a', label: 'Chats', content: 'Chats panel' }, { id: 'b', label: 'People', content: 'People panel' }, { id: 'c', label: 'Rooms', content: 'Rooms panel' }]} />
      </Card>
      <Card title="Menu, popover, dialog, sheet, toast" note="Popovers, dialogs and toasts wear a little speech-bubble tail.">
        <Menu trigger={(p) => <Button variant="secondary" {...p} icon={<Icon name="menu" size={18} />}>Menu</Button>} items={[
          { id: 'r', label: 'Reply', icon: <Icon name="reply" size={18} />, onSelect: () => toast('Replying') },
          { id: 'p', label: 'Pin', icon: <Icon name="pin" size={18} />, onSelect: () => toast('Pinned', { tone: 'success' }) },
          { type: 'separator', id: 's' }, { id: 'd', label: 'Delete', icon: <Icon name="trash" size={18} />, danger: true, onSelect: () => toast('Deleted', { tone: 'danger' }) }]} />
        <Popover trigger={(p) => <Button variant="secondary" {...p}>Popover</Button>}>
          <div style={{ padding: 8 }}><strong className="ds-heading--md">Hello!</strong><div style={{ color: 'var(--ds-text-muted)', fontSize: 13 }}>Glass popover with any content.</div></div>
        </Popover>
        <Button variant="secondary" onClick={() => setDlg(true)}>Dialog</Button>
        <Button variant="secondary" onClick={() => setSheet('right')}>Side sheet</Button>
        <Button variant="secondary" onClick={() => setSheet('bottom')}>Bottom sheet</Button>
        <Button variant="secondary" onClick={() => toast('Message sent!', { tone: 'success' })}>Toast</Button>
      </Card>
      <Card title="Avatars and badges" note="Squircle avatars. Max motion: a new badge sparkles.">
        <Avatar name="Pip Squeak" status="online" /><Avatar name="Moe Lester" status="away" size="lg" /><Avatar name="Dee N" status="dnd" size="sm" /><Avatar name="Off Line" status="offline" />
        <Badge kind="unread">3</Badge><Badge kind="mention">@2</Badge><Badge kind="unread">120</Badge><Badge kind="soft">New</Badge><Badge kind="success">Verified</Badge><Badge kind="warn">Muted</Badge><Badge>Plain</Badge>
        <Badge key={badges} kind="unread" sparkle>{badges}</Badge><Button size="sm" variant="secondary" onClick={() => setBadges(n => n + 1)}>New badge</Button>
      </Card>
      <Card title="Skeleton">
        <Skeleton circle width={40} height={40} /><div style={{ display: 'grid', gap: 8, width: 220 }}><Skeleton text width="80%" /><Skeleton text width="55%" /></div>
      </Card>
      <Card title="Gooey bubbles" note="Grouped bubbles melt together. Tap one to jelly it. Text stays crisp.">
        <div style={{ display: 'grid', gap: 10, width: '100%' }}>
          <BubbleGroup>
            <Bubble from="them" position="first">did you see the cat</Bubble>
            <Bubble from="them" position="middle">it is wearing a hat</Bubble>
            <Bubble from="them" position="last">a tiny one</Bubble>
          </BubbleGroup>
          <BubbleGroup>
            <Bubble from="me" position="first">NO WAY</Bubble>
            <Bubble from="me" position="middle">send a pic</Bubble>
            <Bubble from="me" position="last">immediately</Bubble>
          </BubbleGroup>
          <Bubble from="them">a lonely single bubble</Bubble>
        </div>
      </Card>
      <Card title="Dock" note="Hover: icons magnify, labels expand, the dot oozes to the new spot.">
        <Dock activeId={dock} items={[
          { id: 'chats', label: 'Chats', icon: <Icon name="chat" />, onSelect: () => setDock('chats') },
          { id: 'search', label: 'Search', icon: <Icon name="search" />, onSelect: () => setDock('search') },
          { id: 'pins', label: 'Pinned', icon: <Icon name="pin" />, badge: <Badge kind="mention">2</Badge>, onSelect: () => setDock('pins') },
          { id: 'gifs', label: 'GIFs', icon: <Icon name="gif" />, onSelect: () => setDock('gifs') },
          { id: 'cfg', label: 'Settings', icon: <Icon name="settings" />, onSelect: () => setDock('cfg') }]} />
      </Card>
      {interactive && (
        <Card title="Icons" note="Rounded 1.75 stroke, currentColor.">
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(44px, 1fr))', gap: 8, width: '100%' }}>
            {ICON_NAMES.map(n => <span key={n} title={n} style={{ display: 'grid', placeItems: 'center', height: 44, color: 'var(--ds-text)' }}><Icon name={n} /></span>)}
          </div>
        </Card>
      )}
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
  const [motion, setMotion] = useState<MotionTier>('max')
  const [glass, setGlass] = useState<GlassLevel>(() => detectGlassLevel())
  const [page, setPage] = useState<Scheme>('light')
  useEffect(() => { document.documentElement.dataset.motion = motion }, [motion])
  useEffect(() => { applyGlassLevel(glass) }, [glass])
  useEffect(() => { document.documentElement.dataset.scheme = page }, [page])
  return (
    <ToastProvider>
      <div className="ds-root" style={{ minHeight: '100dvh', padding: 'clamp(12px, 3vw, 32px)' }}>
        <div className="ds-glass" style={{ position: 'sticky', top: 8, zIndex: 20, display: 'flex', flexWrap: 'wrap', gap: 12, padding: 12, borderRadius: 24, marginBottom: 20, alignItems: 'center' }}>
          <strong className="ds-heading" style={{ fontSize: 'var(--ds-text-xl)' }}>SillyChat 1.5 design system</strong>
          <Seg label="Motion" value={motion} options={MOTIONS} onChange={setMotion} />
          <Seg label="Glass" value={glass} options={GLASS} onChange={setGlass} />
          <Seg label="Overlays" value={page} options={SCHEMES} onChange={setPage} />
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 560px), 1fr))', gap: 20 }}>
          {SCHEMES.map(s => (
            <div key={s} data-scheme={s} className="ds-root" style={{ padding: 20, borderRadius: 32, border: '1px solid var(--ds-border)', position: 'relative', overflow: 'hidden', isolation: 'isolate' }}>
              <div className="ds-blobs" aria-hidden="true"><i className="ds-blob ds-blob--1" /><i className="ds-blob ds-blob--2" /><i className="ds-blob ds-blob--3" /></div>
              <div style={{ position: 'relative', zIndex: 1 }}>
                <h2 className="ds-heading" style={{ margin: '0 0 16px', fontSize: 'var(--ds-text-2xl)', textTransform: 'capitalize' }}>{s}</h2>
                <Showcase interactive={s === 'light'} />
              </div>
            </div>
          ))}
        </div>
      </div>
    </ToastProvider>
  )
}
