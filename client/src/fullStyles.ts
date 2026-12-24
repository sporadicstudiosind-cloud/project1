/** The admin panel and the classic look need the complete stylesheet; everyone else gets a smaller copy (css-split.ts).
    It goes in exactly where the small one is, so the order of the rules, and with it the look, does not change. */
let going: Promise<void> | null = null
export function fullStyles(): Promise<void> {
  const small = document.querySelector<HTMLLinkElement>('link[data-full]')
  if (!small) return Promise.resolve()
  return (going ??= new Promise((done, fail) => {
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.href = small.dataset.full!
    link.onload = () => { small.disabled = true; done() }
    link.onerror = () => { link.remove(); going = null; fail(new Error('styles did not load')) }
    small.after(link)
  }))
}
/** A screen that needs the complete stylesheet, ready to show without a flash. */
export const withFullStyles = <T,>(load: Promise<T>): Promise<T> => Promise.all([load, fullStyles()]).then(([m]) => m)
