import { onViewAsStart } from '../../viewAs'
import { useEffect, useState } from 'react'
import { req } from '../../api'
import { actions } from '../../actions'
import { gifSrc, retryGif } from '../../gifApi'
import { openProfile } from '../../components/UserLink'
import { Avatar, Icon } from '../../ds'
import { errorMessage } from '../../api'
import { toast } from '../../ui'
import type { PublicUser } from '../../types'
import { MegaphoneGlyph } from './icons'
import { ago } from './homeTime'

/** Home blocks fed by the server: #general highlights, what is happening, and pictures from your chats. */
export interface HomeData {
  general?: { conversationId: number | null; items: { id: number; user: PublicUser; body: string; hasImage: boolean; at: number; reactions: number; replies: number }[] } | null
  happening?: ({ kind: 'joined' | 'badge'; user: PublicUser; at: number; badge?: { title: string; emoji: string; more: number } } | { kind: 'news'; id: number; title: string; at: number })[] | null
  photos?: { id: number; conversationId: number; user: PublicUser; url: string; type: string; at: number }[] | null
}
let kept: { key: string; at: number; data: HomeData } | null = null
export const forgetHome = () => { kept = null }
onViewAsStart(forgetHome)

/** Asks for the shown blocks only, and at most every five minutes however often Home is opened. */
export function useHomeData(meId: number, want: string[]): HomeData | null {
  const key = `${meId}:${[...want].sort().join(',')}`
  const [data, setData] = useState<HomeData | null>(kept?.key === key ? kept.data : null)
  useEffect(() => {
    if (!want.length) return
    if (kept?.key === key && Date.now() - kept.at < 300_000) { setData(kept.data); return }
    let on = true
    req<HomeData>('GET', `/home/feed?want=${want.join(',')}`).then((d) => { kept = { key, at: Date.now(), data: d }; if (on) setData(d) }, () => { if (on) setData((x) => x ?? {}) })
    return () => { on = false }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return data
}

const jump = (conv: number, id: number) => { actions.jumpTo(conv, id).catch((e: unknown) => toast.error(errorMessage(e))) }

export function GeneralTop({ data }: { data: NonNullable<HomeData['general']> }) {
  return (
    <div className="nx-panel" data-testid="home-general">
      {data.items.map((m) => (
        <button key={m.id} type="button" className="nx-row" onClick={() => jump(data.conversationId!, m.id)}>
          <Avatar size="md" name={m.user.displayName} src={m.user.avatarUrl ?? undefined} color={m.user.avatarColor} />
          <span className="nx-row-body">
            <strong>{m.user.displayName}</strong>
            <span className="nx-row-text">{m.body || (m.hasImage ? 'Sent a picture' : 'Sent a file')}</span>
          </span>
          <span className="nx-row-meta">
            {m.reactions > 0 && <span aria-label={`${m.reactions} reactions`}><Icon name="smile" size={14} />{m.reactions}</span>}
            {m.replies > 0 && <span aria-label={`${m.replies} replies`}><Icon name="reply" size={14} />{m.replies}</span>}
          </span>
        </button>
      ))}
    </div>
  )
}

export function Happening({ list, now, onNews }: { list: NonNullable<HomeData['happening']>; now: number; onNews: () => void }) {
  return (
    <div className="nx-panel" data-testid="home-happening">
      {list.map((e) => (e.kind === 'news' ? (
        <button key={`n${e.id}`} type="button" className="nx-row" onClick={onNews}>
          <span className="nx-row-emoji" aria-hidden="true"><MegaphoneGlyph size={20} /></span>
          <span className="nx-row-body"><strong>{e.title}</strong><span className="nx-row-text">Announcement</span></span>
          <time className="nx-row-time">{ago(e.at, now)}</time>
        </button>
      ) : (
        <button key={`${e.kind}${e.user.id}${e.badge?.title ?? ''}`} type="button" className="nx-row" onClick={(ev) => openProfile(e.user.id, ev.currentTarget)}>
          <Avatar size="md" name={e.user.displayName} src={e.user.avatarUrl ?? undefined} color={e.user.avatarColor} />
          <span className="nx-row-body">
            <strong>{e.user.displayName}</strong>
            <span className="nx-row-text">{e.kind === 'joined' ? 'joined SillyChat' : <>earned {e.badge!.emoji} {e.badge!.title}{e.badge!.more > 0 && ` and ${e.badge!.more} more`}</>}</span>
          </span>
          <time className="nx-row-time">{ago(e.at, now)}</time>
        </button>
      )))}
    </div>
  )
}

export function Photos({ list }: { list: NonNullable<HomeData['photos']> }) {
  return (
    <div className="nx-photos" data-testid="home-photos">
      {list.map((p) => (
        <button key={p.id} type="button" aria-label={`Picture from ${p.user.displayName}. Open it in the chat`} onClick={() => jump(p.conversationId, p.id)}>
          <img src={gifSrc(p.url)} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={(e) => retryGif(e.currentTarget, p.url)} />
        </button>
      ))}
    </div>
  )
}
