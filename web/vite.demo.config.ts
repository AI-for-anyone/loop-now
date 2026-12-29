import { mergeConfig, type Plugin } from 'vite'
import { EXCALIDRAW_FONTS } from './scripts/excalidraw-files.ts'
import base from './vite.config.ts'

// The demo console (`npm run build:demo`, served at loop-now.app/demo by the website Worker with the docs): the same console
// under /demo/, started from src/demo/main.tsx, which answers every API call inside the page from sample data. The API
// base is a path no server answers, and the page's own policy (connect-src 'self') stops any request to another site.
// The website's build (docs/) adds its visit counter to the built page, letting only the counter's report through.
//   npm run dev:demo     http://localhost:5173/demo/
export const DEMO_BASE = '/demo/'

function demoEntry(): Plugin {
  return {
    name: 'loop-now-demo-entry',
    transformIndexHtml: {
      order: 'pre',
      handler: (html) =>
        html
          .replace('<script type="module" src="/src/main.tsx"></script>', '<script type="module" src="/src/demo/main.tsx"></script>')
          .replace('<meta charset="UTF-8" />', `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="connect-src 'self'" />`)
          // Not an app to install: the manifest names the console's own start page and icons, at the site's root.
          .replace(/\n\s*<link rel="manifest"[^>]*>/, ''),
    },
  }
}

// The demo has no drawings, so it does not carry the editor's 12 MB of fonts.
const plugins = base.plugins?.filter((plugin) => !(plugin && 'name' in plugin && plugin.name === EXCALIDRAW_FONTS))

export default mergeConfig({ ...base, plugins }, {
  base: DEMO_BASE,
  plugins: [demoEntry()],
  define: {
    'import.meta.env.VITE_LOOP_NOW_DEMO': JSON.stringify('1'),
    'import.meta.env.VITE_LOOP_NOW_API_BASE': JSON.stringify(`${DEMO_BASE}mock-api/v1`),
  },
  build: { outDir: 'dist-demo' },
})
