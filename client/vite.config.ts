import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'
import { splitCss } from './css-split.ts'

const backend = 'http://localhost:3001'

// Gives each production build its own service-worker cache name, so an updated build replaces the old shell cache.
// The id is a hash of the built assets and index.html: an unchanged build keeps the same id (no spurious update).
function swBuildId(): Plugin {
  let outDir = ''
  return {
    name: 'sillychat-sw-build-id',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir)
    },
    closeBundle() {
      const swPath = path.join(outDir, 'sw.js')
      if (!fs.existsSync(swPath)) return
      const hash = createHash('sha256')
      const assetsDir = path.join(outDir, 'assets')
      if (fs.existsSync(assetsDir)) for (const name of fs.readdirSync(assetsDir).sort()) hash.update(name)
      hash.update(fs.readFileSync(path.join(outDir, 'index.html')))
      const id = hash.digest('hex').slice(0, 16)
      const source = fs.readFileSync(swPath, 'utf8')
      fs.writeFileSync(swPath, source.replace('__SW_BUILD_ID__', id))
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), splitCss(), swBuildId()],
  server: {
    proxy: {
      '/api': backend,
      '/uploads': backend,
      '/socket.io': { target: backend, ws: true },
      '/ws': { target: backend, ws: true },
    },
  },
})
