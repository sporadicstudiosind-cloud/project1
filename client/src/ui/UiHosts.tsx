import { DialogHost } from './dialog'
import { ToastHost } from './toast'

/** Mounts <ToastHost/> and <DialogHost/>. Render once near the app root. */
export function UiHosts() {
  return (
    <>
      <ToastHost />
      <DialogHost />
    </>
  )
}
