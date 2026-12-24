import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import postcss from 'postcss'
import type { Plugin } from 'vite'

/* The shared stylesheet covers the whole product, but most people never open the admin panel or the classic 1.4 look.
   After a build this writes a second, smaller copy without the rules that can only match those screens, and index.html uses it.
   The complete file stays, untouched and in the same order; src/fullStyles.ts puts it in the same place in the page when
   one of those screens opens. So the look is the same everywhere; only the download differs. */

/** Screens that load the complete stylesheet before they show (see fullStyles.ts callers). */
const FULL = /src\/(next\/admin\/AdminApp|ClassicApp|components\/AuthPage|DsPreview)\.tsx$/

const splitSelectors = (s: string) => {
  const out: string[] = []
  let depth = 0, part = ''
  for (const ch of s) {
    if (ch === '(' || ch === '[') depth++
    else if (ch === ')' || ch === ']') depth--
    if (ch === ',' && !depth) { out.push(part); part = '' } else part += ch
  }
  return [...out, part]
}
/** Classes that must be on the page for this selector to match. Whatever is inside :not(), :is() and so on is left alone. */
const classesOf = (selector: string) => {
  let s = selector, before
  do { before = s; s = s.replace(/:(?:not|is|where|has|matches)\((?:[^()]|\([^()]*\))*\)/g, '') } while (s !== before)
  return [...s.replace(/\[[^\]]*\]/g, '').matchAll(/\.(-?[A-Za-z_][\w-]*)/g)].map((m) => m[1])
}
/** Could this class name come out of the code? Any word in it counts, and so does any name built from pieces. */
function namesIn(code: string) {
  const words = new Set(code.match(/-?[A-Za-z_][\w-]*/g))
  const all = (re: RegExp) => [...new Set([...code.matchAll(re)].map((m) => m[1]))]
  const starts = [...all(/([A-Za-z_][\w-]*[-_])(?:\$\{|["'`]\s*(?:\+|\.concat))/g), ...all(/["'`\s]([a-z][A-Za-z]{2,})(?:\$\{|["'`]\s*\+)/g)]
  const ends = all(/["'`}]([-_]{1,2}[A-Za-z][\w-]*)/g)
  return (c: string) => words.has(c) || starts.some((p) => c.startsWith(p)) || ends.some((p) => c.endsWith(p))
}

export function trimCss(css: string, code: string, otherCss: string): string {
  const used = namesIn(code)
  const ast = postcss.parse(css)
  ast.walkRules((r) => {
    if (r.parent?.type === 'atrule' && /keyframes/.test((r.parent as postcss.AtRule).name)) return
    const all = splitSelectors(r.selector)
    const keep = all.filter((s) => classesOf(s).every(used))
    if (!keep.length) r.remove()
    else if (keep.length < all.length) r.selector = keep.join(',')
  })
  for (let again = true; again;) {
    again = false
    ast.walkAtRules((a) => { if (/^(media|supports|container|layer)$/.test(a.name) && a.nodes && !a.nodes.length) { a.remove(); again = true } })
  }
  let decls = otherCss + code
  ast.walkDecls((d) => { decls += ` ${d.value}` })
  ast.walkAtRules(/keyframes$/, (a) => { if (!decls.includes(a.params)) a.remove() })
  return ast.toString()
}

export function splitCss(): Plugin {
  let out = ''
  let code = ''
  let entry = { js: '', css: '' }
  return {
    name: 'sillychat-split-css',
    apply: 'build',
    configResolved(c) { out = path.resolve(c.root, c.build.outDir) },
    generateBundle(_o, bundle) {
      const chunks = Object.values(bundle).flatMap((c) => (c.type === 'chunk' ? [c] : []))
      const by = new Map(chunks.map((c) => [c.fileName, c]))
      const full = new Set(chunks.filter((c) => c.moduleIds.some((id) => FULL.test(id)) && c.isDynamicEntry).map((c) => c.fileName))
      if (full.size < 4) this.error('css-split: an admin or classic screen is no longer its own download')
      const first = chunks.find((c) => c.isEntry)!
      const css = [...((first as { viteMetadata?: { importedCss: Set<string> } }).viteMetadata?.importedCss ?? [])]
      if (css.length !== 1) this.error(`css-split: expected one main stylesheet, found ${css.length}`)
      entry = { js: first.fileName, css: css[0] }
      const seen = new Set<string>()
      const walk = (n: string) => { const c = by.get(n); if (!c || seen.has(n) || full.has(n)) return; seen.add(n); [...c.imports, ...c.dynamicImports].forEach(walk) }
      walk(first.fileName)
      code = [...seen].map((n) => by.get(n)!.code).join('\n')
    },
    closeBundle() {
      const htmlPath = path.join(out, 'index.html')
      if (!entry.css || !fs.existsSync(htmlPath)) return
      const dir = path.join(out, 'assets')
      const names = fs.readdirSync(dir)
      const html = fs.readFileSync(htmlPath, 'utf8')
      const css = fs.readFileSync(path.join(out, entry.css), 'utf8')
      const other = names.filter((n) => n.endsWith('.css') && !entry.css.endsWith(n)).map((n) => fs.readFileSync(path.join(dir, n), 'utf8')).join('\n')
      const small = trimCss(css, code + html, other)
      const name = `assets/main-${createHash('sha256').update(small).digest('hex').slice(0, 10)}.css`
      fs.writeFileSync(path.join(out, name), small)
      fs.writeFileSync(htmlPath, html.replace(`href="/${entry.css}"`, `href="/${name}" data-full="/${entry.css}"`))
      // Pieces list the main stylesheet as something to have ready. It is on the page already, under its new name; point them
      // at the main script (also there already) so that none of them fetches the complete file again, in the wrong place.
      for (const n of names) if (n.endsWith('.js')) {
        const p = path.join(dir, n), js = fs.readFileSync(p, 'utf8')
        if (js.includes(entry.css)) fs.writeFileSync(p, js.replaceAll(entry.css, entry.js))
      }
      this.info(`css-split: ${Math.round(css.length / 1024)} KB -> ${Math.round(small.length / 1024)} KB for everyone but staff and classic`)
    },
  }
}
