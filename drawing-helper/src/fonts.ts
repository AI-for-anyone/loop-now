// The editor's own fonts, read from their files: how wide a text is, and the outlines of its letters. The editor lets the browser do both.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { create, type Font, registerFormat } from 'fontkit/core'
import { TTFFont } from 'fontkit/formats/TTFFont'
import { WOFF2Font } from 'fontkit/formats/WOFF2Font'
import { giveBack } from './memory.ts'
import signWidths from './symbol-widths.json' with { type: 'json' }

registerFormat(WOFF2Font)
registerFormat(TTFFont)

type Ranges = [from: number, to: number][]
// One file of a font, and the characters the editor takes from it.
type Face = { path: string; ranges: Ranges | null }

const families = new Map<string, Face[]>()
let signs = ''

const readRanges = (text: string, separator: string): Ranges => text.split(separator).map((part) => {
  const [from, to = from] = part.trim().replace(/^U\+/i, '').split('-')
  return [parseInt(from!, 16), parseInt(to!, 16)]
})
const within = (ranges: Ranges, code: number) => ranges.some(([from, to]) => code >= from && code <= to)

type Registered = Iterable<{ fontFaces: { family: string; uri: string; descriptors?: { unicodeRange?: string } }[] }>

// Takes the fonts as the editor lists them (Fonts.registered), the folder with their files, and the font for signs none of them has.
export function useFonts(registered: Registered, folder: string, signsFile: string) {
  signs = signsFile
  for (const { fontFaces } of registered) {
    for (const { family, uri, descriptors } of fontFaces) {
      const file = /(?:^|\/)fonts\/(.+)$/.exec(uri)?.[1]
      if (!file) continue // a font of the system
      const faces = families.get(family) ?? []
      faces.push({ path: join(folder, file), ranges: descriptors?.unicodeRange ? readRanges(descriptors.unicodeRange, ',') : null })
      families.set(family, faces)
    }
  }
}

const chinese = 'Xiaolai'
const plain = 'Liberation Sans'
const isChinese = (path: string) => path.includes(chinese)

// The open fonts. The Chinese one is in 209 files, each some megabytes once it is open: of these only the last few stay open.
const open = new Map<string, Font>()
const openChinese = new Map<string, Font>()
const mostChinese = 3
function font(path: string): Font {
  const fonts = isChinese(path) ? openChinese : open
  let found = fonts.get(path)
  if (!found) {
    fonts.set(path, (found = create(readFileSync(path)) as Font))
    if (openChinese.size > mostChinese) {
      openChinese.delete(openChinese.keys().next().value!)
      giveBack(200 << 20)
    }
  }
  return found
}

// A piece of a line in one font: how wide it is and its glyphs, in units of the font, of which `perEm` are the font's size.
type Glyph = { key: string; x: number; y: number; scaleX: number; scaleY: number; outline: string }
type Run = { width: number; perEm: number; glyphs: Glyph[]; missing?: string }

const outlines = new Map<string, string>()
function readRun(path: string, text: string): Run {
  const from = font(path)
  const { glyphs, positions } = from.layout(text)
  const run: Run = { width: 0, perEm: from.unitsPerEm, glyphs: [] }
  glyphs.forEach((glyph, at) => {
    const { xAdvance, xOffset, yOffset } = positions[at]!
    const key = `${path} ${glyph.id}`
    let outline = outlines.get(key)
    if (outline === undefined) outlines.set(key, (outline = glyph.path.toSVG()))
    run.glyphs.push({ key, x: run.width + xOffset, y: yOffset, scaleX: 1, scaleY: 1, outline })
    run.width += xAdvance
  })
  return run
}

// The parts of boxes fill the room the editor leaves for a sign, so that their lines meet. The others are in its middle, no wider.
function readSign(code: number, width: number): Run {
  const { width: own, perEm, glyphs: [glyph] } = readRun(signs, String.fromCodePoint(code))
  const room = width * perEm
  const isBoxPart = code >= 0x2500 && code <= 0x259f
  const scale = isBoxPart ? 1 : Math.min(1, room / (own || 1))
  return { width: room, perEm, glyphs: [{ ...glyph!, x: isBoxPart ? 0 : (room - own * scale) / 2, scaleX: isBoxPart ? room / own : scale, scaleY: scale }] }
}

// An empty box, for a character no font here has.
function readMissing(character: string, width: number): Run {
  const [left, right, top, edge] = [80, width * 1000 - 80, 720, 60]
  const outline = `M${left} 0H${right}V${top}H${left}ZM${left + edge} ${edge}V${top - edge}H${right - edge}V${edge}Z`
  return { width: width * 1000, perEm: 1000, missing: character, glyphs: [{ key: `box ${width}`, x: 0, y: 0, scaleX: 1, scaleY: 1, outline }] }
}

// The file of a family that has a character, or null.
const files = new Map<string, string | null>()
function fileFor(family: string, code: number): string | null {
  const key = `${family} ${code}`
  let path = files.get(key)
  if (path === undefined) {
    path = families.get(family)?.findLast((face) => (!face.ranges || within(face.ranges, code)) && font(face.path).hasGlyphForCodePoint(code))?.path ?? null
    files.set(key, path)
  }
  return path
}

// How wide the editor finds a sign that the system draws for it: { width in thousandths: characters }, once for the code font.
const widths = Object.fromEntries(Object.entries(signWidths).map(([kind, table]) => [kind, Object.entries(table).map(([width, codes]) => [Number(width) / 1000, readRanges(codes, ' ')] as const)]))
const signWidth = (code: number, kind: 'text' | 'code') => widths[kind]!.find(([, ranges]) => within(ranges, code))?.[0]

// Signs that only exist as small pictures in colour, and the plain sign that says the same.
const plainer = new Map([[0x2705, 0x2714], [0x274c, 0x2716], [0x274e, 0x2612], [0x2b50, 0x2605]])

const emojiWidth = 1.1
const emoji = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u
const inColour = /\p{Emoji_Presentation}|\ufe0f/u
const invisible = /^[\p{Default_Ignorable_Code_Point}\p{Mark}\p{Control}]+$/u
const wide = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}\p{Script=Yi}\u3000-\u303f\uff00-\uff60\uffe0-\uffe6]/u
// Written from right to left and joined: its letters one after the other would be wrong.
const fromTheRight = /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u

// Where a character comes from: a font's file, or a run of its own.
function readCharacter(character: string, stack: string[]): string | Run {
  if (invisible.test(character)) return { width: 0, perEm: 1, glyphs: [] }
  const codes = [...character].map((part) => part.codePointAt(0)!).filter((code) => code < 0xfe00 || code > 0xfe0f)
  const code = codes[0]!
  const isLetter = !inColour.test(character) && !fromTheRight.test(character)
  const from = (families: string[]) => {
    for (const family of isLetter ? families : []) {
      const path = fileFor(family, code)
      if (path) return isChinese(path) ? readRun(path, character) : path
    }
  }
  const own = from(stack.filter((family) => family !== plain))
  if (own) return own
  if (codes.length === 1) {
    const sign = plainer.get(code) ?? code
    const width = character.includes('\ufe0f') ? emojiWidth : (signWidth(code, stack[0] === 'Comic Shanns' ? 'code' : 'text') ?? (sign !== code ? emojiWidth : undefined))
    if (width !== undefined && font(signs).hasGlyphForCodePoint(sign)) return readSign(sign, width)
  }
  return from([plain, chinese]) ?? readMissing(character, emoji.test(character) ? emojiWidth : wide.test(character) ? 1 : 0.6)
}

// Characters as a reader counts them: a letter with its accents, a family of emoji.
const characters = new Intl.Segmenter('en', { granularity: 'grapheme' })
const known = new Map<string, string | Run>()

function readLine(text: string, stack: string[]): Run[] {
  const ascii = fileFor(stack[0]!, 0x20)
  if (ascii && /^[ -~]*$/.test(text)) return text ? [readRun(ascii, text)] : []
  // Letters of the same file go together: the space between two of them depends on both.
  const parts: (Run | { path: string; text: string })[] = []
  for (const { segment } of characters.segment(text)) {
    const key = `${stack} ${segment}`
    let read = known.get(key)
    if (read === undefined) known.set(key, (read = readCharacter(segment, stack)))
    const last = parts.at(-1)
    if (typeof read !== 'string') parts.push(read)
    else if (last && 'path' in last && last.path === read) last.text += segment
    else parts.push({ path: read, text: segment })
  }
  return parts.map((part) => ('path' in part ? readRun(part.path, part.text) : part))
}

const generic: Record<string, string> = { 'sans-serif': plain, Helvetica: plain, Arial: plain }

// A CSS font: its size, and which of the fonts here it names.
function readFont(css: string): { size: number; stack: string[] } {
  const [, size = '20', names = ''] = /([\d.]+)px\s+(.+)$/.exec(css) ?? []
  const stack = names.split(',').map((name) => name.trim().replace(/^["']|["']$/g, '')).map((name) => generic[name] ?? name).filter((name) => families.has(name))
  return { size: Number(size), stack: stack.length ? stack : [plain] }
}

const measured = new Map<string, number>()
export function widthOf(text: string, css: string): number {
  const key = `${css}\n${text}`
  let width = measured.get(key)
  if (width === undefined) {
    const { size, stack } = readFont(css)
    width = readLine(text, stack).reduce((sum, run) => sum + run.width / run.perEm, 0) * size
    measured.set(key, width)
  }
  return width
}

// A glyph on a line: its place in pixels from the line's start, how large it is, and its outline, which `key` names.
export type Drawn = { key: string; x: number; y: number; scaleX: number; scaleY: number; outline: string }

export function drawLine(text: string, css: string): { width: number; glyphs: Drawn[] } {
  const { size, stack } = readFont(css)
  let width = 0
  const glyphs = readLine(text, stack).flatMap((run) => {
    const start = width
    const scale = size / run.perEm
    width += run.width * scale
    return run.glyphs.map((glyph) => ({ ...glyph, x: start + glyph.x * scale, y: glyph.y * scale, scaleX: glyph.scaleX * scale, scaleY: glyph.scaleY * scale }))
  })
  return { width, glyphs }
}

// The characters of a text that are drawn as an empty box.
export const missingIn = (text: string, css: string): string[] => text.split('\n').flatMap((line) => readLine(line, readFont(css).stack).flatMap(({ missing }) => missing ?? []))

// What was read is kept, as long as it is not too much.
export function forgetSome() {
  if (measured.size > 20_000) measured.clear()
  if (known.size > 5000) known.clear()
  if (outlines.size > 5000) outlines.clear()
}
