import { part } from '../../part'

const from = () => import('./extras')
export const EmojiPicker = part(() => from().then((m) => m.EmojiPicker))
export const GifPicker = part(() => from().then((m) => m.GifPicker))
export const ScheduleWheel = part(() => from().then((m) => m.ScheduleWheel))
export const Lightbox = part(() => from().then((m) => m.Lightbox))
export const ForwardDialog = part(() => from().then((m) => m.ForwardDialog))
export const ReactorsDialog = part(() => from().then((m) => m.ReactorsDialog))
export const RepliesView = part(() => from().then((m) => m.RepliesView))
