import { req } from './api'
import type { Conversation } from './types'
import { confirmDialog, toast } from './ui'

/* Group invite links (<site>/?g=<group code>&i=<sharer's invite code>) and weekly group goals. Server: groups. */
export interface Crew {
  code: string | null
  ref: string
  canManage: boolean
  active: number
  needed: number
  goals: { people: number; reward: string; reached: boolean }[]
}
export interface GroupPreview { id: number; name: string; members: number }
export const fetchCrew = (convId: number) => req<Crew>('GET', `/conversations/${convId}/crew`)
export const setGroupLink = async (convId: number, action: 'on' | 'new' | 'off') => (await req<{ code: string | null }>('POST', `/conversations/${convId}/invite`, { action })).code
export const groupLink = (code: string, ref: string) => `${location.origin}/?g=${code}&i=${ref}`

// ---- the group link someone arrived with: kept until they are signed in, and taken out of the address bar ----
const KEY = 'sc-group'
let code: string | null = null
try {
  const url = new URL(location.href)
  const g = (url.searchParams.get('g') ?? '').toLowerCase()
  if (/^[a-z0-9]{10}$/.test(g)) { code = g; localStorage.setItem(KEY, g) } else code = localStorage.getItem(KEY)
  if (url.searchParams.has('g')) { url.searchParams.delete('g'); history.replaceState(history.state, '', url) }
} catch { /* storage blocked: `code` still works for this visit */ }
export const savedGroup = () => code
export async function fetchGroupPreview(): Promise<GroupPreview | null> {
  if (!code) return null
  return (await req<{ group: GroupPreview | null }>('GET', `/group-invites/${code}`)).group
}

/** Once signed in: joins the group from the link. People who already had an account are asked first. */
export async function joinFromLink(justSignedUp: boolean, mine: (id: number) => boolean, open: (c: Conversation) => Promise<void>): Promise<void> {
  if (!code) return
  const mineCode = code
  const group = await fetchGroupPreview() // a network error throws: the code is kept for the next visit
  code = null
  try { localStorage.removeItem(KEY) } catch { /* blocked */ }
  if (!group) { toast.error('That group link no longer works. Ask for a new one.'); return }
  if (!justSignedUp && !mine(group.id) && !(await confirmDialog({
    title: `Join ${group.name}?`, body: `${group.members} ${group.members === 1 ? 'person is' : 'people are'} in this group. They will see your name and that you joined.`, confirmLabel: 'Join group',
  }))) return
  await open((await req<{ conversation: Conversation }>('POST', `/group-invites/${mineCode}`)).conversation)
}
