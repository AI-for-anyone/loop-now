// The drawing helper: draws in Excalidraw drawings and makes pictures of them for Loop Now's server, with the editor's own code and
// without a browser. It knows no drawings and no files: a request brings the elements, and the answer has the changed ones, or a picture.
//
// One JSON object per line on standard input: { id, do, … }. One per line on standard output, in the same order: { id, ok: true, result },
// or { id, ok: false, error }, with `refused` when the error is a sentence for the Agent about what it asked for. It ends when its
// standard input does.
//
//   add       { elements, add: […], layer? }                   → { changed, ids, bounds, missing? }
//   mermaid   { elements, mermaid, x?, y? }                    → the same
//   update    { elements, updates: […] }                       → the same
//   remove    { elements, ids | all }                          → the same
//   describe  { elements, ids?, marked? }                      → { elements, bounds }
//   picture   { elements, appState?, files?, format, ids?, dark?, transparent?, scale?, maxSize? } → { data, width, height, missing? }
//
// `missing` has the characters no font here has: they are drawn as an empty box. `data` is the SVG, or the PNG in base64.
import './environment.ts'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { setCustomTextMetricsProvider } from '@excalidraw/element'
import { Fonts } from '@excalidraw/excalidraw'
import { describe } from './describe.ts'
import { add, remove, update } from './elements.ts'
import { forgetSome, useFonts, widthOf } from './fonts.ts'
import { giveBackSoon } from './memory.ts'
import { mermaid } from './mermaid.ts'
import { picture } from './picture.ts'
import { Refusal } from './scene.ts'

const actions = { add, mermaid, update, remove, describe, picture } as unknown as Record<string, (request: object) => unknown>

async function answer(line: string): Promise<object> {
  let id: unknown = null
  try {
    const request = JSON.parse(line)
    id = request?.id ?? null
    if (typeof request?.do !== 'string' || !Object.hasOwn(actions, request.do)) throw new Error(`Unknown request: ${request?.do}`)
    return { id, ok: true, result: await actions[request.do]!(request) }
  } catch (error) {
    if (error instanceof Refusal) return { id, ok: false, refused: true, error: error.message }
    return { id, ok: false, error: error instanceof SyntaxError && id === null ? `Not a line of JSON: ${error.message}` : String((error as Error)?.stack ?? error) }
  }
}

const { fonts } = parseArgs({ options: { fonts: { type: 'string' } } }).values
if (!fonts) {
  process.stderr.write("Usage: node main.js --fonts <folder with the editor's fonts>\n")
  process.exit(2)
}
useFonts(Fonts.registered.values() as Parameters<typeof useFonts>[0], fonts, join(import.meta.dirname, 'DejaVuSans.ttf'))
setCustomTextMetricsProvider({ getLineWidth: widthOf })

let line: Buffer[] = []
for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
  let from = 0
  for (let end = chunk.indexOf(10); end >= 0; from = end + 1, end = chunk.indexOf(10, from)) {
    line.push(chunk.subarray(from, end))
    const text = Buffer.concat(line).toString()
    line = []
    if (text.trim()) process.stdout.write(`${JSON.stringify(await answer(text))}\n`)
    forgetSome()
    giveBackSoon()
  }
  line.push(chunk.subarray(from))
}
process.stdout.write('', () => process.exit(0))
