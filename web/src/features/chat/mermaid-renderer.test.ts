import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import mermaid from 'mermaid'
import { describeDrawing, mermaidConfig, mermaidConfigFor, platePalette, renderMermaid, resetMermaidForTest } from './mermaid-renderer'

vi.mock('mermaid', () => ({
  default: {
    initialize: vi.fn(),
    render: vi.fn(async () => ({ svg: '<svg viewBox="0 0 320 180"></svg>', diagramType: 'sequence', bindFunctions: vi.fn() })),
  },
}))

beforeEach(() => {
  vi.mocked(mermaid.initialize).mockClear()
  vi.mocked(mermaid.render).mockClear()
  resetMermaidForTest()
})

afterEach(() => {
  Reflect.deleteProperty(document, 'fonts')
})

it('initializes only once per theme and locks the security/limit settings; each diagram gets its own ID and no callbacks are bound', async () => {
  expect(mermaid.initialize).not.toHaveBeenCalled()
  await renderMermaid('flowchart LR\n A-->B', { skin: 'mono', resolvedTheme: 'light' })
  await renderMermaid('sequenceDiagram\n A->>B: Hi', { skin: 'mono', resolvedTheme: 'light' })
  expect(mermaid.initialize).toHaveBeenCalledExactlyOnceWith(mermaidConfigFor('mono', 'light'))
  expect(mermaidConfig).toMatchObject({ startOnLoad: false, securityLevel: 'strict', htmlLabels: true, suppressErrorRendering: true, maxTextSize: 50_000, maxEdges: 500 })
  for (const key of ['secure', 'securityLevel', 'htmlLabels', 'themeCSS', 'flowchart', 'dompurifyConfig', 'maxTextSize', 'maxEdges', 'suppressErrorRendering']) {
    expect(mermaidConfig.secure).toContain(key)
  }
  const renders = vi.mocked(mermaid.render)
  expect(renders.mock.calls[0][0]).not.toBe(renders.mock.calls[1][0])
  for (const result of renders.mock.results) expect((await result.value).bindFunctions).not.toHaveBeenCalled()
})

it('re-initializes with dark or plate theme variables when appearance changes', async () => {
  await renderMermaid('flowchart LR\n A-->B', { skin: 'mono', resolvedTheme: 'light' })
  await renderMermaid('flowchart LR\n A-->B', { skin: 'mono', resolvedTheme: 'dark' })
  await renderMermaid('flowchart LR\n A-->B', { skin: 'plate', resolvedTheme: 'light' })

  const init = vi.mocked(mermaid.initialize)
  expect(init).toHaveBeenCalledTimes(3)
  expect(init.mock.calls[0][0]).toMatchObject({ theme: 'neutral', securityLevel: 'strict' })
  expect(init.mock.calls[1][0]).toMatchObject({ theme: 'dark', securityLevel: 'strict', themeVariables: { darkMode: true } })
  expect(init.mock.calls[2][0]).toMatchObject({ theme: 'base', securityLevel: 'strict' })
})

it('every skin and mode draws HTML labels at 14px that wrap at 260px, so the browser breaks lines between words', () => {
  for (const [skin, mode] of [['mono', 'light'], ['mono', 'dark'], ['plate', 'light']] as const) {
    const config = mermaidConfigFor(skin, mode)
    expect(config, `${skin}/${mode}`).toMatchObject({ htmlLabels: true, securityLevel: 'strict', flowchart: { wrappingWidth: 260 } })
    expect(config.themeVariables?.fontSize).toBe('14px')
    expect(config.fontFamily).toBe(config.themeVariables?.fontFamily)
    // Text the reply column passes down (letter spacing, word breaking) must not change labels measured outside it.
    expect(config.themeCSS).toContain('letter-spacing:normal')
    expect(config.themeCSS).toContain('overflow-wrap:normal')
  }
  expect(mermaidConfigFor('mono', 'light').themeVariables).toMatchObject({ primaryColor: '#F4F4F4', lineColor: '#525252' })
  expect(mermaidConfigFor('mono', 'dark').themeVariables).toMatchObject({ primaryColor: '#1A1A1A', lineColor: '#A3A3A3' })
})

it('plate draws with the plate tokens: white boxes, ink lines and hard ink shadows, yellow databases and notes', () => {
  const config = mermaidConfigFor('plate', 'light')
  expect(config.fontFamily).toContain('Noto Sans SC')
  expect(config.themeVariables).toMatchObject({
    background: platePalette.paperRaised,
    primaryColor: '#FFFFFF',
    mainBkg: '#FFFFFF',
    primaryBorderColor: platePalette.ink,
    nodeBorder: platePalette.ink,
    primaryTextColor: platePalette.ink,
    textColor: platePalette.ink,
    lineColor: platePalette.ink700,
    clusterBkg: platePalette.tintBlue,
    clusterBorder: platePalette.ink,
    edgeLabelBackground: platePalette.paperRaised,
    noteBkgColor: platePalette.yellow,
    noteBorderColor: platePalette.ink,
  })
  expect(config.themeCSS).toContain(`drop-shadow(3px 3px 0 ${platePalette.ink})`)
  expect(config.themeCSS).toMatch(/path\.label-container\[d\*=" a"\][^}]*fill:#FFE14D/)
  expect(config.themeCSS).toContain('font-size:12.5px')
})

it('the plate palette matches the plate skin tokens', () => {
  const css = readFileSync(resolve(process.cwd(), 'src/styles/skins/plate.css'), 'utf8')
  const token = (name: string) => new RegExp(`--${name}:\\s*(#[0-9A-Fa-f]{6});`).exec(css)?.[1]
  expect(platePalette).toEqual({
    paper: token('paper'),
    paperRaised: token('paper-raised'),
    ink: token('ink'),
    ink700: token('ink-700'),
    ink500: token('ink-500'),
    blue: token('riso-blue'),
    blueSoft: token('riso-blue-soft'),
    pink: token('riso-pink'),
    yellow: token('riso-yellow'),
    tintBlue: token('tint-blue'),
    tintPink: token('tint-pink'),
    tintYellow: token('tint-yellow'),
    tintGreen: token('tint-green'),
  })
})

it('returns the natural size; flowcharts also count their boxes and lines', async () => {
  await expect(renderMermaid('sequenceDiagram\n A->>B: Hi', { skin: 'plate', resolvedTheme: 'light' })).resolves.toEqual({
    svg: '<svg viewBox="0 0 320 180"></svg>',
    width: 320,
    height: 180,
  })
  const flowchart = '<svg viewBox="-8 -8 712.5 400.25"><g class="root"><g class="clusters"><g class="cluster"></g></g>'
    + '<g class="edgePaths"><path class="flowchart-link"></path><path class="flowchart-link"></path><path class="edge-thickness-invisible flowchart-link"></path></g>'
    + '<g class="nodes"><g class="node default"></g><g class="node default"></g><g class="node default"></g></g></g></svg>'
  vi.mocked(mermaid.render).mockResolvedValueOnce({ svg: flowchart, diagramType: 'flowchart-v2', bindFunctions: vi.fn() })
  await expect(renderMermaid('flowchart LR\n A-->B', { skin: 'plate', resolvedTheme: 'light' })).resolves.toEqual({
    svg: flowchart,
    width: 712.5,
    height: 400.25,
    boxes: 3,
    lines: 2,
  })
  expect(describeDrawing('<svg></svg>', 'pie')).toEqual({ width: 0, height: 0 })
})

it('waits for the plate label font to cover the diagram text before measuring, but not forever; mono uses system fonts', async () => {
  const load = vi.fn(async () => [])
  Object.defineProperty(document, 'fonts', { configurable: true, value: { load } })
  const text = 'flowchart LR\n A[接入层]-->B' // check-english: zh (CJK text decides which font subsets load)
  await renderMermaid(text, { skin: 'plate', resolvedTheme: 'light' })
  expect(load).toHaveBeenCalledWith('14px "Noto Sans SC"', text)
  expect(load).toHaveBeenCalledWith('bold 14px "Noto Sans SC"', text)
  expect(load.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(mermaid.render).mock.invocationCallOrder[0])
  load.mockClear()
  await renderMermaid(text, { skin: 'mono', resolvedTheme: 'dark' })
  expect(load).not.toHaveBeenCalled()

  vi.useFakeTimers()
  try {
    Object.defineProperty(document, 'fonts', { configurable: true, value: { load: () => new Promise(() => {}) } })
    const drawing = renderMermaid('flowchart LR\n A-->B', { skin: 'plate', resolvedTheme: 'light' })
    await vi.advanceTimersByTimeAsync(2000)
    await expect(drawing).resolves.toMatchObject({ width: 320 })
  } finally {
    vi.useRealTimers()
  }
})

it('rejects an overlong source before loading the parser', async () => {
  const before = vi.mocked(mermaid.render).mock.calls.length
  await expect(renderMermaid('x'.repeat(50_001))).rejects.toThrow('maxTextSize')
  expect(mermaid.render).toHaveBeenCalledTimes(before)
})
