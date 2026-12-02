/* ULTRA Liquid Glass helpers. Only active while <html data-palette="ultra"> is set; otherwise nothing happens.
   1. The SVG lens (a feDisplacementMap filter used by backdrop-filter: url(#ultra-lens)) is injected once, the first
      time the ULTRA palette is active. It is hidden and has no size, so it costs nothing to lay out.
   2. A pointer sheen: the pointer position inside a pill or button is written to --ux / --uy, which the CSS uses to
      place a soft specular highlight. Writes are frame-throttled. */

const SVG_NS = 'http://www.w3.org/2000/svg'
const LENS_ID = 'ultra-lens'
const SHEEN_TARGET = '.chip, .folder-tab, .segment, .icon-btn, .send-btn'

let lensInstalled = false

function isUltra(): boolean {
  return document.documentElement.dataset.palette === 'ultra'
}

function ensureLens(): void {
  if (lensInstalled) return
  lensInstalled = true
  if (document.getElementById(`${LENS_ID}-svg`)) return
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.id = `${LENS_ID}-svg`
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('focusable', 'false')
  svg.setAttribute('width', '0')
  svg.setAttribute('height', '0')
  svg.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;pointer-events:none'
  const defs = document.createElementNS(SVG_NS, 'defs')
  const filter = document.createElementNS(SVG_NS, 'filter')
  filter.setAttribute('id', LENS_ID)
  filter.setAttribute('x', '0')
  filter.setAttribute('y', '0')
  filter.setAttribute('width', '100%')
  filter.setAttribute('height', '100%')
  filter.setAttribute('color-interpolation-filters', 'sRGB')
  const turb = document.createElementNS(SVG_NS, 'feTurbulence')
  turb.setAttribute('type', 'fractalNoise')
  turb.setAttribute('baseFrequency', '0.035')
  turb.setAttribute('numOctaves', '2')
  turb.setAttribute('seed', '7')
  turb.setAttribute('result', 'noise')
  const disp = document.createElementNS(SVG_NS, 'feDisplacementMap')
  disp.setAttribute('in', 'SourceGraphic')
  disp.setAttribute('in2', 'noise')
  disp.setAttribute('scale', '9')
  disp.setAttribute('xChannelSelector', 'R')
  disp.setAttribute('yChannelSelector', 'G')
  filter.append(turb, disp)
  defs.append(filter)
  svg.append(defs)
  document.body.appendChild(svg)
}

function initPointerSheen(): void {
  let frame = 0
  let last: { el: HTMLElement; x: number; y: number } | null = null
  document.addEventListener('pointermove', (e) => {
    if (!isUltra()) return
    const target = (e.target as Element | null)?.closest?.(SHEEN_TARGET) as HTMLElement | null
    if (!target) return
    const r = target.getBoundingClientRect()
    last = { el: target, x: e.clientX - r.left, y: e.clientY - r.top }
    if (frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      if (!last) return
      last.el.style.setProperty('--ux', `${last.x.toFixed(1)}px`)
      last.el.style.setProperty('--uy', `${last.y.toFixed(1)}px`)
    })
  }, { passive: true })
}

/** Call once at startup. */
export function initUltraLens(): void {
  const apply = () => { if (isUltra()) ensureLens() }
  apply()
  new MutationObserver(apply).observe(document.documentElement, { attributes: true, attributeFilter: ['data-palette'] })
  initPointerSheen()
}
