import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { excalidrawCode, excalidrawFonts, isWorkerBase } from './scripts/excalidraw-files.ts'
import { pdfjsAssets } from './scripts/pdfjs-files.ts'

export default defineConfig({
  plugins: [react(), tailwindcss(), pdfjsAssets(), excalidrawCode(), excalidrawFonts()],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  // The server's default origin allowlist is http://localhost:5173, so fail right away when the port is taken instead of switching ports
  // automatically.
  server: { host: 'localhost', port: 5173, strictPort: true },
  // Font subsets are downloaded on demand by unicode-range, not inlined into the CSS.
  build: {
    assetsInlineLimit: (file) => (file.endsWith('.woff2') ? false : undefined),
    // What every page needs stays in one file. The drawing editor's package uses a top-level await, for which Rolldown leaves every part
    // that is shared with it on its own: five more files to load, and larger ones. What it shares with its background workers does get a
    // file of its own (check-dist.mjs looks after it).
    rolldownOptions: { output: { codeSplitting: { groups: [{ name: 'console', tags: ['$initial'] }, { name: 'excalidraw-worker-base', test: isWorkerBase() }] } } },
  },
})
