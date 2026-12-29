import { readdirSync, readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

// Parse the skin token blocks and code-highlighting colors in mono.css and plate.css, compute WCAG 2
// contrast ratios between text and background, and require at least 4.5:1 for every pair.
const monoCss = readFileSync(resolve(process.cwd(), 'src/styles/skins/mono.css'), 'utf8')
const plateCss = readFileSync(resolve(process.cwd(), 'src/styles/skins/plate.css'), 'utf8')
const indexCss = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8')

function extractBlock(source: string, selector: string): string {
  const start = source.indexOf(selector)
  if (start < 0) throw new Error(`Selector "${selector}" not found`)
  const open = source.indexOf('{', start)
  const close = source.indexOf('}', open)
  return source.slice(open, close)
}

function parseHexTokens(block: string): Record<string, string> {
  const raw = Object.fromEntries(
    [...block.matchAll(/--([a-z0-9-]+):\s*(#[0-9A-Fa-f]{6}|var\(--[a-z0-9-]+\));/g)].map(([, name, value]) => [name, value]),
  )
  const resolved: Record<string, string> = {}
  const resolveToken = (name: string, seen = new Set<string>()): string | undefined => {
    if (resolved[name]) return resolved[name]
    const value = raw[name]
    if (!value || seen.has(name)) return undefined
    if (value.startsWith('#')) {
      resolved[name] = value
      return value
    }
    const target = /^var\(--([a-z0-9-]+)\)$/.exec(value)?.[1]
    if (!target) return undefined
    seen.add(name)
    const hex = resolveToken(target, seen)
    if (hex) resolved[name] = hex
    return hex
  }
  for (const name of Object.keys(raw)) resolveToken(name)
  return resolved
}

function luminance(hex: string): number {
  const channel = (offset: number) => {
    const c = parseInt(hex.slice(offset, offset + 2), 16) / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5)
}

function contrastFrom(tokens: Record<string, string>, foreground: string, background: string): number {
  const resolveHex = (name: string) => {
    const value = name.startsWith('#') ? name : tokens[name]
    if (!value) throw new Error(`Missing hex token --${name}`)
    return value
  }
  const [light, dark] = [luminance(resolveHex(foreground)), luminance(resolveHex(background))].sort((a, b) => b - a)
  return (light + 0.05) / (dark + 0.05)
}

const WHITE = '#FFFFFF'

const plateTokens = parseHexTokens(extractBlock(plateCss, ':root[data-skin="plate"] {'))
const monoLightTokens = parseHexTokens(extractBlock(monoCss, ':root,\n:root[data-skin="mono"] {'))
const monoDarkTokens = parseHexTokens(extractBlock(monoCss, ':root[data-skin="mono"][data-theme="dark"],'))

const platePairs: [string, string, string][] = [
  ['Body', 'ink', 'paper'],
  ['Secondary text', 'ink-700', 'paper'],
  ['Meta (page)', 'ink-500', 'paper'],
  ['Meta (card)', 'ink-500', 'paper-raised'],
  ['Meta (white item)', 'ink-500', WHITE],
  ['Meta (light blue background)', 'ink-500', 'tint-blue'],
  ['Link', 'riso-blue', 'paper'],
  ['Pill: neutral, pending write', 'ink', 'tint-blue'],
  ['Pill: success, idle, set', 'green-text', 'tint-green'],
  ['Pill: failed, unreachable', 'red-text', 'tint-red'],
  ['Pill: busy, replying', 'ink', 'riso-pink'],
  ['Pill: risk warning, database unavailable', 'ink', 'tint-yellow'],
  ['Stamp: interrupted', 'pink-text', 'paper-raised'],
  ['Stamp: interrupted (page)', 'pink-text', 'paper'],
  ['Stamp: cut off by a server restart', 'ink-700', 'paper-raised'],
  ['Stamp: failed', 'red-text', 'paper-raised'],
  ['Sticker: idle', 'green-text', 'tint-green'],
  ['Sticker: busy', 'ink', 'riso-pink'],
  ['Top bar: text and connected', WHITE, 'riso-blue'],
  ['Top bar: database unavailable', 'ink', 'tint-yellow'],
  ['Top bar: unreachable', 'red-text', 'tint-red'],
  ['Busy notice', 'ink', 'paper'],
  ['Sticky note', 'ink', 'riso-yellow'],
  ['Input with an error', 'ink', 'error-field'],
  ['Error text', 'red-text', 'paper-raised'],
  ['Button default', WHITE, 'riso-blue'],
  ['Button interrupt', 'ink', 'riso-pink'],
  ['Button secondary', 'ink', 'tint-blue'],
  ['Button ghost', 'ink', 'paper-raised'],
  ['Button destructive', WHITE, 'red'],
  ['Button destructive-link', 'red-text', 'paper-raised'],
  ['Button ink', 'riso-yellow', 'ink'],
  ['User message bubble', 'ink', 'tint-pink'],
  ['Segmented control: not selected', 'ink-700', 'tint-blue'],
  ['Segmented control: selected', 'ink', 'riso-yellow'],
  ['Overview summary tile: replying', 'ink-700', 'tint-pink-2'],
  ['Overview summary tile: idle', 'ink-700', 'tint-green'],
  ['Overview summary tile: queued', 'ink-700', 'tint-blue'],
  ['Overview: large total and summary counts', 'riso-blue', 'paper-raised'],
  ['Overview: summary count (idle)', 'green-text', 'tint-green'],
  ['Overview: summary count (queued)', 'riso-blue', 'tint-blue'],
  ['Overview: error banner body', 'ink', 'tint-red'],
  ['Overview: usage detail hover tooltip', WHITE, 'ink'],
  ['Overview: run status updating live', 'green-text', 'tint-green'],
  ['Run log: step description', 'ink-700', WHITE],
  ['Run log: duration of a failure', 'red-text', WHITE],
  ['Run log: outcome (interrupted)', 'pink-text', 'tint-pink-2'],
  ['Run log: outcome (cut off by a server restart)', 'ink-700', 'tint-blue'],
  ['Locate: highlighted reply', 'ink', 'tint-yellow'],
  ['Locate: meta in a highlighted reply', 'ink-500', 'tint-yellow'],
  ['Index tab: not selected', 'ink-700', 'paper-tab'],
  ['Index tab: current page', 'ink', 'riso-yellow'],
  ['Stub: small heading', 'ink-500', 'paper-raised'],
  ['Composer: key hints', 'ink-700', 'tint-yellow'],
  ['Composer: live connection OK', 'green-text', 'tint-yellow'],
  ['Composer: reconnecting', 'red-text', 'tint-yellow'],
]

const rowGrounds = ['sidebar-bg', 'sidebar-hover', 'sidebar-active-bg'] as const

// What waits for the person stands on a sheet of its own. Its quiet text is sidebar-group on the sheet and sidebar-muted in a row that is
// pointed at or opened (WaitingBlock.tsx).
const waitingRowGrounds = ['waiting-hover', 'waiting-open'] as const

const monoPairs: [string, string, string][] = [
  ['Body on canvas', 'ink', 'surface-canvas'],
  ['Secondary on canvas', 'ink-700', 'surface-canvas'],
  ['Meta on canvas', 'ink-500', 'surface-canvas'],
  ['Body on subtle surface', 'ink', 'surface-subtle'],
  ['Secondary on subtle surface', 'ink-700', 'surface-subtle'],
  ['Meta on subtle surface', 'ink-500', 'surface-subtle'],
  ['Body on elevated surface', 'ink', 'surface-elevated'],
  ['Meta on elevated surface', 'ink-500', 'surface-elevated'],
  ['Sidebar primary', 'sidebar-fg', 'sidebar-bg'],
  ['Sidebar muted', 'sidebar-muted', 'sidebar-bg'],
  ['Sidebar group heading', 'sidebar-group', 'sidebar-bg'],
  ['Sidebar active row', 'sidebar-active-fg', 'sidebar-active-bg'],
  ['Sidebar control', 'sidebar-control-fg', 'sidebar-control-bg'],
  ...rowGrounds.flatMap((ground): [string, string, string][] => [
    [`Row: line and time on ${ground}`, 'sidebar-group', ground],
    [`Row: line of what stands out on ${ground}`, 'sidebar-muted', ground],
    [`Row: waits for you on ${ground}`, 'attention-text', ground],
    [`Row: works on ${ground}`, 'busy-text', ground],
    [`Row: new on ${ground}`, 'fresh-text', ground],
    [`Row: went wrong on ${ground}`, 'red-text', ground],
  ]),
  ['New button', 'sidebar-fg', 'sidebar-raised'],
  ['Waits for you: line and time on the sheet', 'sidebar-group', 'sidebar-raised'],
  ...waitingRowGrounds.flatMap((ground): [string, string, string][] => [
    [`Waits for you: title on ${ground}`, 'sidebar-fg', ground],
    [`Waits for you: line and time on ${ground}`, 'sidebar-muted', ground],
  ]),
  ['Mark of what waits', 'attention-fg', 'attention'],
  ['Card on the page: text', 'ink', 'surface-float'],
  ['Card on the page: meta', 'ink-500', 'surface-float'],
  ['Card on the page: field', 'ink-500', 'surface-raised'],
  ['Card on the page: command', 'ink', 'surface-well'],
  ['Card on the page: change to a file', 'diff-fg', 'surface-well'],
  ['Card on the page: note in a change', 'diff-muted', 'surface-well'],
  ['Meta on a selected item', 'ink-500', 'surface-active'],
  ['Primary CTA', 'cta-fg', 'cta-bg'],
  ['Tooltip text', 'tooltip-fg', 'tooltip-bg'],
  ['Tooltip muted', 'tooltip-muted', 'tooltip-bg'],
  ['Code text', 'code-fg', 'code-bg'],
  ['Code muted', 'code-muted', 'code-bg'],
  ['Diff text', 'diff-fg', 'diff-bg'],
  ['Diff muted', 'diff-muted', 'diff-bg'],
  ['Diff addition', 'diff-add-fg', 'diff-add-bg'],
  ['Diff deletion', 'diff-del-fg', 'diff-del-bg'],
  ['Diff hunk header', 'diff-hunk-fg', 'diff-hunk-bg'],
  ['Status: success on tint', 'green-text', 'tint-green'],
  ['Status: error on tint', 'red-text', 'tint-red'],
  ['Status: interrupted on tint', 'pink-text', 'tint-pink-2'],
  ['Status: warning on tint', 'ink', 'tint-yellow'],
  ['Destructive CTA', WHITE, 'red'],
  ['User message block', 'ink', 'tint-pink'],
  ['Error text on elevated', 'red-text', 'surface-elevated'],
  ['Success text on elevated', 'green-text', 'surface-elevated'],
]

// Colored text on what is chosen or pointed at: the status of the chosen step, an Agent's status on its project's page. (In the plate skin
// what is chosen is yellow; its green has never reached 4.5 there.)
const monoColorPairs = (['surface-active', 'surface-hover'] as const).flatMap((ground) =>
  (['green-text', 'red-text', 'pink-text', 'busy-text', 'attention-text', 'ink-700', 'ink-500'] as const).map((color): [string, string, string] => [`${color} on ${ground}`, color, ground]),
)

const plateHljsColors = [...plateCss.slice(plateCss.indexOf(':root[data-skin="plate"] .hljs {')).matchAll(/color:\s*(#[0-9A-Fa-f]{6})/g)].map(([, hex]) => hex)
const monoLightHljsSlice = monoCss.slice(
  monoCss.indexOf(':root:not([data-skin="plate"]) .hljs {'),
  monoCss.indexOf('/* Monochrome syntax highlighting (dark)'),
)
const monoLightHljsColors = [...monoLightHljsSlice.matchAll(/color:\s*(#[0-9A-Fa-f]{6})/g)].map(([, hex]) => hex)
const monoDarkHljsColors = [
  ...monoCss.slice(monoCss.indexOf('/* Monochrome syntax highlighting (dark)')).matchAll(/color:\s*(#[0-9A-Fa-f]{6})/g),
].map(([, hex]) => hex)

describe('Design token contrast — Plate skin', () => {
  it.each(platePairs)('%s: at least 4.5:1', (_name, foreground, background) => {
    expect(contrastFrom(plateTokens, foreground, background)).toBeGreaterThanOrEqual(4.5)
  })

  it.each(monoPairs)('Semantic pair — %s: at least 4.5:1', (_name, foreground, background) => {
    expect(contrastFrom(plateTokens, foreground, background)).toBeGreaterThanOrEqual(4.5)
  })

  it('code block text and every highlight color are at least 4.5:1 on riso blue', () => {
    expect(plateHljsColors.length).toBeGreaterThan(5)
    for (const color of plateHljsColors) expect(contrastFrom(plateTokens, color, 'riso-blue'), color).toBeGreaterThanOrEqual(4.5)
  })

  it('the paper grain is a tiled image under 12 KB', () => {
    const start = plateCss.indexOf(':root[data-skin="plate"] .riso-grain {')
    const rule = plateCss.slice(start, plateCss.indexOf('}', start))
    const file = /url\(['"]?([^'")]+)['"]?\)/.exec(rule)?.[1]
    expect(file).toMatch(/\.png$/)
    expect(rule).toMatch(/background-size:\s*128px 128px/)
    expect(statSync(resolve(process.cwd(), 'src/styles/skins', file!)).size).toBeLessThan(12 * 1024)
    expect(plateCss).not.toContain('feTurbulence')
  })

  it('fluorescent pink and yellow do not reach body text contrast on paper, so they cannot be text colors', () => {
    expect(contrastFrom(plateTokens, 'riso-pink', 'paper')).toBeLessThan(4.5)
    expect(contrastFrom(plateTokens, 'riso-yellow', 'paper')).toBeLessThan(4.5)
  })

  it('sidebar uses a light warm-paper surface with dark ink instead of bright riso blue', () => {
    expect(plateTokens['sidebar-bg']).not.toBe(plateTokens['riso-blue'])
    expect(luminance(plateTokens['sidebar-bg'])).toBeGreaterThanOrEqual(0.7)
    expect(plateTokens['sidebar-fg']).toBe(plateTokens.ink)
  })
})

describe('Marks on the left side', () => {
  // The amber dot is the only sign in its row that something waits, so it is held to the contrast of graphics.
  it.each([
    ['Plate', plateTokens, ['sidebar-bg', 'sidebar-hover']],
    ['Mono (light)', monoLightTokens, rowGrounds],
    ['Mono (dark)', monoDarkTokens, rowGrounds],
  ] as const)('%s: the amber dot is at least 3:1 on every row', (_name, tokens, grounds) => {
    for (const ground of [...grounds, 'sidebar-raised', ...waitingRowGrounds]) expect(contrastFrom(tokens, 'attention-dot', ground), ground).toBeGreaterThanOrEqual(3)
  })
})

describe('Text is not faded', () => {
  // A color at 80% has less contrast than its token, and nobody measures it: when a ground changes, the text gets too faint. Quiet text
  // is ink-500. Only marks (hidden from screen readers) and what cannot be used may be fainter.
  it('no text color has an opacity, but for marks and disabled parts', () => {
    const files = readdirSync(resolve(process.cwd(), 'src'), { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.tsx') && !file.endsWith('.test.tsx'))
    expect(files.length).toBeGreaterThan(100)
    const faded = files.flatMap((file) =>
      readFileSync(resolve(process.cwd(), 'src', file), 'utf8')
        .split('\n')
        .map((line, index) => ({ at: `${file}:${index + 1}`, line }))
        .filter(({ line }) => /(?<!disabled:)\btext-(?:ink|ink-\d+|[a-z]+-text)\/\d+/.test(line) && !/aria-hidden="true"|aria-disabled|select-none/.test(line)),
    )
    expect(faded.map(({ at }) => at)).toEqual([])
  })

  it('small text in the code font is not faded as a block either', () => {
    const files = readdirSync(resolve(process.cwd(), 'src'), { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.tsx') && !file.endsWith('.test.tsx'))
    const faded = files.filter((file) => /className="[^"]*(?:font-mono[^"]* opacity-[1-9]\d?(?!\d)|(?<=["\s])opacity-[1-9]\d?(?!\d)[^"]*font-mono)/.test(readFileSync(resolve(process.cwd(), 'src', file), 'utf8')))
    expect(faded).toEqual([])
  })

  // The blue of links is for the page: on what is chosen it has 4.36 in the light mono skin. An Agent at work there is busy-text.
  it('the blue of links does not stand on what is chosen', () => {
    const files = readdirSync(resolve(process.cwd(), 'src'), { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.tsx') && !file.endsWith('.test.tsx'))
    const wrong = files.filter((file) => /(?<![:\w-])bg-surface-active(?!\/)[^'"`\n]*(?<!:)\btext-riso-blue|(?<!:)\btext-riso-blue\b[^'"`\n]*(?<![:\w-])bg-surface-active(?!\/)/.test(readFileSync(resolve(process.cwd(), 'src', file), 'utf8')))
    expect(wrong).toEqual([])
  })
})

// How specific a selector is, for selectors made of classes, attributes and pseudo-classes only.
const specificity = (selector: string) => (selector.replace(/:not\(([^)]*)\)/g, '$1').match(/\.[\w-]+|\[[^\]]+\]|:[\w-]+/g) ?? []).length

describe('Code colors on a page surface', () => {
  // The skins color code for the dark blocks in replies: white in the plate skin. A file's source stands on the page's light surface.
  it('the rules of the code view win over the colors of every skin', () => {
    const selectorsOf = (css: string, pattern: RegExp) =>
      [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{/g)].flatMap(([, list]) => list.split(',').map((one) => one.trim())).filter((one) => pattern.test(one))
    const skins = [plateCss, monoCss].flatMap((css) => selectorsOf(css, /\.hljs/))
    const view = selectorsOf(indexCss, /\.code-view \.hljs/)
    expect(skins.length).toBeGreaterThan(20)
    expect(view.length).toBeGreaterThan(20)
    const strongest = Math.max(...skins.map(specificity))
    // index.css comes after the skins, so a tie is enough.
    for (const selector of view) expect(specificity(selector), selector).toBeGreaterThanOrEqual(strongest)
  })
})

describe('Design token contrast — Mono skin (light)', () => {
  it.each([...monoPairs, ...monoColorPairs])('%s: at least 4.5:1', (_name, foreground, background) => {
    expect(contrastFrom(monoLightTokens, foreground, background)).toBeGreaterThanOrEqual(4.5)
  })

  it('every light code highlight color reaches at least 4.5:1 on code background', () => {
    expect(monoLightHljsColors.length).toBeGreaterThan(5)
    for (const color of monoLightHljsColors) expect(contrastFrom(monoLightTokens, color, 'code-bg'), color).toBeGreaterThanOrEqual(4.5)
  })
})

describe('Design token contrast — Mono skin (dark)', () => {
  it.each([...monoPairs, ...monoColorPairs])('%s: at least 4.5:1', (_name, foreground, background) => {
    expect(contrastFrom(monoDarkTokens, foreground, background)).toBeGreaterThanOrEqual(4.5)
  })

  it('every dark code highlight color reaches at least 4.5:1 on code background', () => {
    expect(monoDarkHljsColors.length).toBeGreaterThan(5)
    for (const color of monoDarkHljsColors) expect(contrastFrom(monoDarkTokens, color, 'code-bg'), color).toBeGreaterThanOrEqual(4.5)
  })
})

describe('Skin typography and inline-code tokens', () => {
  const monoLightBlock = extractBlock(monoCss, ':root,\n:root[data-skin="mono"] {')
  const monoDarkBlock = extractBlock(monoCss, ':root[data-skin="mono"][data-theme="dark"],')
  const plateBlock = extractBlock(plateCss, ':root[data-skin="plate"] {')

  it('default mono skin uses system UI sans and system monospace with CJK fallback, keeping Noto Sans SC as last fallback', () => {
    const sans = /--skin-font-sans:\s*([^;]+);/.exec(monoLightBlock)?.[1] ?? ''
    const mono = /--skin-font-mono:\s*([^;]+);/.exec(monoLightBlock)?.[1] ?? ''
    expect(sans).toMatch(/^-apple-system,/)
    expect(sans).toContain('"PingFang SC"')
    expect(sans).toContain('"Microsoft YaHei"')
    expect(sans.indexOf('"PingFang SC"')).toBeLessThan(sans.indexOf('"Noto Sans SC"'))
    expect(mono).toMatch(/^ui-monospace,/)
    expect(mono).toContain('"SF Mono"')
    expect(mono).toContain('"PingFang SC"')
    expect(mono.indexOf('"PingFang SC"')).toBeLessThan(mono.lastIndexOf('monospace'))
  })

  it('plate skin keeps Noto Sans SC, JetBrains Mono, and display fonts', () => {
    expect(plateBlock).toMatch(/--skin-font-sans:\s*'Noto Sans SC'/)
    expect(plateBlock).toMatch(/--skin-font-mono:\s*'JetBrains Mono'/)
    expect(plateBlock).toMatch(/--skin-display-cn:\s*'ZCOOL QingKe HuangYou'/)
  })

  it('inline code wash and muted marker tokens exist in both mono light and dark', () => {
    expect(monoLightBlock).toContain('--inline-code-bg:')
    expect(monoDarkBlock).toContain('--inline-code-bg:')
    expect(monoLightBlock).toContain('--ink-faint:')
    expect(monoDarkBlock).toContain('--ink-faint:')
  })

  it('diff border token exists in mono light, mono dark and plate', () => {
    expect(monoLightBlock).toContain('--diff-border:')
    expect(monoDarkBlock).toContain('--diff-border:')
    expect(plateBlock).toContain('--diff-border:')
  })

  it('reply file cards follow the 100% reading typography scale', () => {
    expect(extractBlock(indexCss, '.markdown .md-file-card-name {')).toContain('font-size: 15px;')
    expect(extractBlock(indexCss, '.markdown .md-file-card-sub {')).toContain('font-size: 13.5px;')
    expect(extractBlock(indexCss, '.markdown .md-file-cards-more {')).toContain('font-size: 14px;')
  })
})
