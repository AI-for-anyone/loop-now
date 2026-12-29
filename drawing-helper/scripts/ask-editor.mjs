// Asks the real editor, in a headless Chrome on a Mac, for what this program has to do the same way without a browser. Run it when the
// editor's version changes (npm run ask-editor), then look at what changed in the files:
//   test/editor/widths.json    how wide the editor measures texts, for test/text.test.ts
//   test/editor/mermaid.json   what it makes of the diagrams in test/diagrams.ts, for test/mermaid.test.ts
//   src/symbol-widths.json     how wide it measures the signs none of its own fonts has, which the system's fonts then draw
//   test/editor/<name>-*.png   its own pictures of test/drawings, for test/picture.test.ts; two of them in the dark theme too
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { build } from 'esbuild'
import { create, registerFormat } from 'fontkit/core'
import { TTFFont } from 'fontkit/formats/TTFFont'
import { diagrams } from '../test/diagrams.ts'

const root = join(import.meta.dirname, '..')
const chromePath = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const dark = ['flow', 'pictures']

const page = `
import { convertToExcalidrawElements, exportScene, Fonts, restoreElements } from '@excalidraw/excalidraw'
import { getFontString } from '@excalidraw/common'
import { getCommonBounds, normalizeElementOrder } from '@excalidraw/element'
import { parseMermaidToExcalidraw } from '@excalidraw/mermaid-to-excalidraw'
const context = document.createElement('canvas').getContext('2d')
const base64 = (blob) => new Promise((resolve) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result.split(',')[1]); reader.readAsDataURL(blob) })
window.editor = {
  widths: async (fontFamily, fontSize, texts) => {
    await Fonts.loadElementsFonts([{ type: 'text', text: texts.join(''), originalText: texts.join(''), fontFamily }])
    context.font = getFontString({ fontFamily, fontSize })
    return texts.map((text) => context.measureText(text).width)
  },
  mermaid: async (definition) => {
    await Fonts.loadElementsFonts([{ type: 'text', text: definition, originalText: definition, fontFamily: 5 }])
    const elements = normalizeElementOrder(convertToExcalidrawElements((await parseMermaidToExcalidraw(definition)).elements))
    const [left, top] = getCommonBounds(elements)
    const round = (value) => Math.round(value * 100) / 100
    return elements.map(({ type, x, y, width, height, strokeColor, backgroundColor, text }) => [type, round(x - left), round(y - top), round(width), round(height), strokeColor, backgroundColor, ...(text === undefined ? [] : [text])])
  },
  picture: async ({ elements, appState, files }, theme) => base64(await exportScene({ type: 'png', data: { elements: restoreElements(elements, null).filter((element) => !element.isDeleted), appState, files },
    config: { padding: 24, theme, canvasBackgroundColor: appState?.viewBackgroundColor ?? '#ffffff', scale: (width, height) => Math.min(1, 1000 / Math.max(width, height)) } })),
}`

// The families by the names the tools have for them, and the older ones a drawing can still have.
const families = { hand: 5, normal: 6, code: 8 }

// check-english: zh (texts in the scripts the fonts hold)
const everywhere = ['Hello, world', 'AVAToWa fi ffi fl', 'The quick brown fox jumps over the lazy dog', '0123456789 + - * / = % #', '"quoted" \'single\' (a) [b] {c} <d>', 'https://loop-now.app/docs?a=1&b=2', '-> => != === >= <= |> ::', 'a  b   c', '你好，世界', '画一下登录流程：先验证，再建会话。', '用户 login 第 3 次', 'ひらがなカタカナ漢字', '20 °C ± 5'] // check-english: zh (Chinese and Japanese)
const signs = ['→', 'A → B', '← ↑ ↓ ↔ ⇒', '✓ ✔ ✗ ✘', '≤ ≥ ≠ ≈ ∞ √ ∈', '┌─┬─┐│├┼┤└┴┘', '★ ☆ ● ○ ■ □ ▲ ▼ ◆', '☐ ☑ ☒ ⚙', '① ② ⑩', '第一步 → 第二步', '✅ done', '❌', '⭐', '⚠️', '😀', '👩‍👩‍👧', '🇨🇳', '👍🏽 ok'] // check-english: zh (a sign between Chinese words)
const texts = {
  hand: [...everywhere, ...signs, 'naïve café Ünïcödé ß Ø', 'Žluťoučký kůň ąęłńśź', '「引号」、《书名》！？', '한국어 라벨', '…—“”‘’•', 'Привет, мир', 'Ελλάδα'], // check-english: zh (quotes)
  normal: [...everywhere, ...signs, 'naïve café Ünïcödé ß Ø', 'Žluťoučký kůň ąęłńśź', 'Привет, мир'],
  code: [...everywhere, ...signs],
}

const symbols = () => {
  registerFormat(TTFFont)
  const font = create(readFileSync(join(root, 'node_modules/dejavu-fonts-ttf/ttf/DejaVuSans.ttf')))
  return font.characterSet.filter((code) => code >= 0x2000 && code < 0x2c00 && !(code >= 0x2028 && code < 0x2030) && !(code >= 0x2060 && code < 0x2070) && !(code >= 0x2800 && code < 0x2900))
}

// { width in thousandths of the font size: 'from-to from-to one' } in hexadecimal.
function byWidth(codes, widths) {
  const ranges = {}
  codes.forEach((code, at) => {
    const list = (ranges[Math.round(widths[at] * 100) / 100] ??= [])
    if (list.at(-1)?.[1] === code - 1) list.at(-1)[1] = code
    else list.push([code, code])
  })
  return Object.fromEntries(Object.entries(ranges).map(([width, list]) => [width, list.map(([from, to]) => (from === to ? from.toString(16) : `${from.toString(16)}-${to.toString(16)}`)).join(' ')]))
}

const { outputFiles } = await build({ stdin: { contents: page, resolveDir: root, loader: 'js' }, bundle: true, write: false, format: 'esm', platform: 'browser', target: 'chrome130', conditions: ['production'], loader: { '.css': 'empty' }, define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'error' })
const server = createServer((request, response) => {
  const path = request.url.split('?')[0]
  const font = join(root, 'node_modules/@excalidraw/excalidraw/dist/prod', path)
  if (path === '/') response.setHeader('content-type', 'text/html').end('<!doctype html><meta charset="utf-8"><script>window.EXCALIDRAW_ASSET_PATH = "/"</script><script type="module" src="/page.js"></script>')
  else if (path === '/page.js') response.setHeader('content-type', 'text/javascript').end(outputFiles[0].contents)
  else if (path.startsWith('/fonts/') && existsSync(font)) response.end(readFileSync(font))
  else response.writeHead(404).end()
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const profile = mkdtempSync(join(tmpdir(), 'loop-now-ask-editor-'))
const chrome = spawn(chromePath, ['--headless=new', '--use-mock-keychain', '--password-store=basic', '--mute-audio', '--no-first-run', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] })
try {
  const browser = await new Promise((resolve) => {
    let said = ''
    chrome.stderr.on('data', (data) => {
      said += data
      const address = /ws:\/\/[^\s]+/.exec(said)
      if (address) resolve(new URL(address[0]))
    })
  })
  const target = await (await fetch(`http://${browser.host}/json/new?http://127.0.0.1:${server.address().port}/`, { method: 'PUT' })).json()
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve) => socket.addEventListener('open', resolve))
  const waiting = new Map()
  socket.addEventListener('message', ({ data }) => waiting.get(JSON.parse(data).id)?.(JSON.parse(data).result))
  const evaluate = async (expression) => {
    const id = waiting.size + 1
    const result = await new Promise((resolve) => {
      waiting.set(id, resolve)
      socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }))
    })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? 'the page failed')
    return result.result.value
  }
  while (!(await evaluate('!!window.editor'))) await new Promise((resolve) => setTimeout(resolve, 100))
  const widths = (family, size, list) => evaluate(`editor.widths(${family}, ${size}, ${JSON.stringify(list)})`)

  const measured = {}
  for (const [name, family] of Object.entries(families)) {
    const found = await widths(family, 20, texts[name])
    measured[name] = Object.fromEntries(texts[name].map((text, at) => [text, Math.round(found[at] * 1000) / 1000]))
  }
  mkdirSync(join(root, 'test/editor'), { recursive: true })
  writeFileSync(join(root, 'test/editor/widths.json'), `${JSON.stringify(measured, null, 2)}\n`)

  const drawn = {}
  for (const [name, definition] of Object.entries(diagrams)) drawn[name] = await evaluate(`editor.mermaid(${JSON.stringify(definition)})`)
  writeFileSync(join(root, 'test/editor/mermaid.json'), `{\n${Object.entries(drawn).map(([name, elements]) => `${JSON.stringify(name)}: [\n${elements.map((element) => JSON.stringify(element)).join(',\n')}\n]`).join(',\n')}\n}\n`)

  const codes = symbols()
  const list = codes.map((code) => String.fromCodePoint(code))
  const table = { text: byWidth(codes, await widths(families.hand, 1000, list)), code: byWidth(codes, await widths(families.code, 1000, list)) }
  writeFileSync(join(root, 'src/symbol-widths.json'), `${JSON.stringify(table, null, 1)}\n`)

  for (const file of readdirSync(join(root, 'test/drawings'))) {
    const name = basename(file, '.excalidraw')
    const scene = readFileSync(join(root, 'test/drawings', file), 'utf8')
    for (const theme of dark.includes(name) ? ['light', 'dark'] : ['light']) writeFileSync(join(root, 'test/editor', `${name}-${theme}.png`), Buffer.from(await evaluate(`editor.picture(${scene}, '${theme}')`), 'base64'))
  }
  socket.close()
} finally {
  const ended = new Promise((resolve) => chrome.once('exit', resolve))
  chrome.kill()
  await ended
  server.close()
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 })
}
