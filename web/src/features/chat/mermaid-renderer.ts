import type { MermaidConfig } from 'mermaid'
import { getThemeSnapshot } from '@/theme/store'
import type { ResolvedTheme, SkinId } from '@/theme/skins'

export interface MermaidAppearance {
  skin: SkinId
  resolvedTheme: ResolvedTheme
}

// A drawn diagram: the sanitized SVG, its natural size in CSS pixels, and for flowcharts how many boxes and lines it has.
export interface MermaidDrawing {
  svg: string
  width: number
  height: number
  boxes?: number
  lines?: number
}

// Labels are HTML so the browser breaks lines (between CJK characters and at spaces, never inside a Latin word). They stay inert:
// with securityLevel 'strict' Mermaid runs every label and the finished SVG through DOMPurify (mermaid-sanitize.test.ts runs it on
// hostile labels). A diagram's own %%{init}%% cannot change any key in `secure`, and click callbacks are never bound.
export const mermaidConfig: MermaidConfig = {
  startOnLoad: false,
  securityLevel: 'strict',
  htmlLabels: true,
  suppressErrorRendering: true,
  maxTextSize: 50_000,
  maxEdges: 500,
  // Labels at 14px (sequence diagrams take their sizes from this one), flowchart labels wrap at 260px. Gantt charts would
  // otherwise be as wide as the window they are measured in.
  fontSize: 14,
  flowchart: { wrappingWidth: 260, nodeSpacing: 36, rankSpacing: 48, padding: 12, curve: 'basis' },
  gantt: { useWidth: 720, fontSize: 12, sectionFontSize: 12 },
  secure: ['secure', 'startOnLoad', 'securityLevel', 'htmlLabels', 'suppressErrorRendering', 'maxTextSize', 'maxEdges', 'dompurifyConfig', 'flowchart', 'sequence', 'themeCSS'],
}

// The plate skin's tokens (src/styles/skins/plate.css; a test keeps them equal). Mermaid derives shades from theme variables, so it
// needs the colors themselves rather than CSS variables.
export const platePalette = {
  paper: '#F3EFE6',
  paperRaised: '#FBF9F4',
  ink: '#18265E',
  ink700: '#3B4778',
  ink500: '#5A628A',
  blue: '#2443B5',
  blueSoft: '#8EA2FF',
  pink: '#FF4FA3',
  yellow: '#FFE14D',
  tintBlue: '#E3E8F8',
  tintPink: '#FFC9E3',
  tintYellow: '#FFF4B8',
  tintGreen: '#D7F5E6',
}

const plateFont = '"Noto Sans SC", "PingFang SC", sans-serif'
const monoFont = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Segoe UI", "Noto Sans SC", sans-serif'
const fontSize = '14px'

// Mermaid measures labels in a scratch element under <body>, then the SVG is shown inside the reply column, whose letter spacing and
// word breaking would otherwise reach the labels and make them wider than measured. These rules sit in the SVG's own stylesheet, so
// they hold in both places. text-wrap-style: pretty keeps a lone character off the last line of an HTML label.
const sharedCSS = '.label,.cluster-label,text{letter-spacing:normal;word-spacing:normal;text-transform:none;overflow-wrap:normal;'
  + 'word-break:normal;line-break:auto;text-wrap-style:pretty;}'
  + '.edgeLabel{font-size:12.5px;}'

function plateCSS(): string {
  const p = platePalette
  return sharedCSS
    + `.node .label-container{stroke-width:1.5px!important;filter:drop-shadow(3px 3px 0 ${p.ink})!important;}`
    // Cylinders (databases and storage) are the only shapes drawn with arcs.
    + `.node path.label-container[d*=" a"]{fill:${p.yellow}!important;}`
    + `.edgeLabel{color:${p.ink500};}`
    + `.edgeLabel p,.edgeLabel span,.edgeLabel .labelBkg{background:${p.paperRaised}!important;opacity:1;}`
    + '.flowchart-link{stroke-width:1.4px;}'
    + `.cluster rect{stroke-width:1.5px!important;}.cluster-label .nodeLabel{font-weight:700;color:${p.ink};}`
    + `.note{stroke-width:1.5px;}.actor{stroke-width:1.5px;}`
    + `.legend rect{stroke:${p.ink}!important;stroke-width:1px!important;}`
    + `.mindmap-node rect,.mindmap-node path,.mindmap-node circle,.mindmap-node polygon{stroke:${p.ink};stroke-width:1.5px;}`
    // A timeline's title is drawn at 4ex in bold; keep it a heading, not a poster.
    + 'text[font-size="4ex"]{font-size:18px;}'
}

function plateThemeVariables(): Record<string, string> {
  const p = platePalette
  const white = '#FFFFFF'
  const grid = '#C9CCD9'
  return {
    fontFamily: plateFont,
    fontSize,
    background: p.paperRaised,
    primaryColor: white,
    primaryTextColor: p.ink,
    primaryBorderColor: p.ink,
    secondaryColor: p.tintBlue,
    secondaryTextColor: p.ink,
    secondaryBorderColor: p.ink,
    tertiaryColor: p.paperRaised,
    tertiaryTextColor: p.ink,
    tertiaryBorderColor: p.ink,
    mainBkg: white,
    nodeBorder: p.ink,
    nodeTextColor: p.ink,
    textColor: p.ink,
    lineColor: p.ink700,
    titleColor: p.ink,
    clusterBkg: p.tintBlue,
    clusterBorder: p.ink,
    edgeLabelBackground: p.paperRaised,
    noteBkgColor: p.yellow,
    noteBorderColor: p.ink,
    noteTextColor: p.ink,
    // Sequence diagrams
    actorBkg: white,
    actorBorder: p.ink,
    actorTextColor: p.ink,
    actorLineColor: p.ink500,
    signalColor: p.ink700,
    signalTextColor: p.ink,
    labelBoxBkgColor: p.tintBlue,
    labelBoxBorderColor: p.ink,
    labelTextColor: p.ink,
    loopTextColor: p.ink,
    activationBkgColor: p.tintBlue,
    activationBorderColor: p.ink,
    sequenceNumberColor: white,
    // Class, state and ER diagrams
    classText: p.ink,
    labelBackgroundColor: p.paperRaised,
    labelColor: p.ink,
    stateLabelColor: p.ink,
    stateBkg: white,
    altBackground: p.tintBlue,
    compositeBackground: p.tintBlue,
    compositeTitleBackground: p.tintBlue,
    specialStateColor: p.ink,
    innerEndBackground: p.ink,
    transitionColor: p.ink700,
    transitionLabelColor: p.ink500,
    attributeBackgroundColorOdd: white,
    attributeBackgroundColorEven: p.paperRaised,
    // Gantt charts: plain tasks white, active ones yellow, critical ones pink as the sparing accent
    sectionBkgColor: p.tintBlue,
    altSectionBkgColor: p.paperRaised,
    sectionBkgColor2: p.tintBlue,
    taskBkgColor: white,
    taskBorderColor: p.ink,
    taskTextColor: p.ink,
    taskTextLightColor: p.ink,
    taskTextDarkColor: p.ink,
    taskTextOutsideColor: p.ink,
    taskTextClickableColor: p.blue,
    activeTaskBkgColor: p.yellow,
    activeTaskBorderColor: p.ink,
    doneTaskBkgColor: p.tintBlue,
    doneTaskBorderColor: p.ink500,
    critBkgColor: p.tintPink,
    critBorderColor: p.pink,
    gridColor: grid,
    todayLineColor: p.pink,
    excludeBkgColor: p.paper,
    // Pie charts: light fills so ink labels read on every slice, hard ink strokes between them
    pie1: p.yellow,
    pie2: p.blueSoft,
    pie3: white,
    pie4: p.tintPink,
    pie5: p.tintBlue,
    pie6: p.tintGreen,
    pie7: p.tintYellow,
    pie8: '#E8E2D4',
    pie9: '#C9D2F2',
    pie10: '#FFE9F3',
    pie11: '#B3ADA2',
    pie12: '#F3EFE6',
    pieTitleTextColor: p.ink,
    pieSectionTextColor: p.ink,
    pieLegendTextColor: p.ink,
    pieStrokeColor: p.ink,
    pieStrokeWidth: '1.5px',
    pieOuterStrokeColor: p.ink,
    pieOuterStrokeWidth: '1.5px',
    pieOpacity: '1',
    pieTitleTextSize: '16px',
    pieSectionTextSize: '13px',
    pieLegendTextSize: '14px',
    // Mind maps and timelines: one fill per branch, never white (branch lines take the fill and would vanish on the paper), ink text
    // and ink rules; the mind map's root is printed riso blue.
    git0: p.blue,
    gitBranchLabel0: white,
    ...Object.fromEntries(
      [p.tintBlue, p.yellow, p.blueSoft, p.tintPink, '#C9D2F2', p.tintGreen, p.tintYellow, '#E8E2D4', p.yellow, p.blueSoft, p.tintPink, '#C9D2F2']
        .flatMap((fill, i) => [[`cScale${i}`, fill], [`cScaleLabel${i}`, p.ink], [`cScalePeer${i}`, p.ink], [`cScaleInv${i}`, p.ink]]),
    ),
  }
}

export function mermaidConfigFor(skin: SkinId, resolvedTheme: ResolvedTheme): MermaidConfig {
  if (resolvedTheme === 'dark') {
    return {
      ...mermaidConfig,
      theme: 'dark',
      fontFamily: monoFont,
      themeCSS: sharedCSS,
      themeVariables: {
        fontFamily: monoFont,
        fontSize,
        darkMode: true,
        background: '#0D0D0D',
        primaryColor: '#1A1A1A',
        primaryTextColor: '#EDEDED',
        primaryBorderColor: '#404040',
        lineColor: '#A3A3A3',
        secondaryColor: '#141414',
        tertiaryColor: '#111111',
        mainBkg: '#141414',
        nodeBorder: '#525252',
        clusterBkg: '#0A0A0A',
        titleColor: '#EDEDED',
        edgeLabelBackground: '#111111',
      },
    }
  }
  if (skin === 'mono') {
    return {
      ...mermaidConfig,
      theme: 'neutral',
      fontFamily: monoFont,
      themeCSS: sharedCSS,
      themeVariables: {
        fontFamily: monoFont,
        fontSize,
        darkMode: false,
        background: '#FAFAFA',
        primaryColor: '#F4F4F4',
        primaryTextColor: '#111111',
        primaryBorderColor: '#D4D4D4',
        lineColor: '#525252',
        secondaryColor: '#FFFFFF',
        tertiaryColor: '#FAFAFA',
        mainBkg: '#FFFFFF',
        nodeBorder: '#A3A3A3',
        clusterBkg: '#FAFAFA',
        titleColor: '#111111',
        edgeLabelBackground: '#FFFFFF',
      },
    }
  }
  return {
    ...mermaidConfig,
    theme: 'base',
    fontFamily: plateFont,
    themeCSS: plateCSS(),
    themeVariables: plateThemeVariables(),
  }
}

// The web font each skin draws labels in, loaded for the diagram's text before Mermaid measures it. Mono uses system fonts.
const labelFont: Record<SkinId, string | null> = { plate: '"Noto Sans SC"', mono: null }
const fontWaitMs = 1500

async function loadLabelFont(skin: SkinId, text: string): Promise<void> {
  const family = labelFont[skin]
  const fonts = typeof document === 'undefined' ? undefined : (document as Document & { fonts?: FontFaceSet }).fonts
  if (!family || !fonts?.load) return
  // Labels measured in a fallback font come out the wrong size once the web font arrives; a font that never loads must not block
  // the drawing, though.
  const loads = Promise.all([fonts.load(`${fontSize} ${family}`, text), fonts.load(`bold ${fontSize} ${family}`, text)]).catch(() => undefined)
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([loads, new Promise(resolve => { timer = setTimeout(resolve, fontWaitMs) })])
  clearTimeout(timer)
}

// Reads the natural size from the viewBox and, for flowcharts, counts boxes and drawn lines (invisible ~~~ links are not lines).
// DOMParser documents are inert: nothing in them loads or runs.
export function describeDrawing(svg: string, diagramType: string): Omit<MermaidDrawing, 'svg'> {
  const root = new DOMParser().parseFromString(svg, 'text/html').querySelector('svg')
  const [, , width, height] = (root?.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number)
  const size = { width: Number.isFinite(width) && width > 0 ? width : 0, height: Number.isFinite(height) && height > 0 ? height : 0 }
  if (!root || !diagramType.startsWith('flowchart')) return size
  return {
    ...size,
    boxes: root.querySelectorAll('g.node').length,
    lines: root.querySelectorAll('path.flowchart-link:not(.edge-thickness-invisible)').length,
  }
}

let engine: Promise<typeof import('mermaid')['default']> | undefined
let activeThemeKey: string | null = null
let nextId = 0

function load() {
  engine ??= import('mermaid').then(({ default: mermaid }) => mermaid)
  return engine
}

export async function renderMermaid(source: string, appearance?: MermaidAppearance): Promise<MermaidDrawing> {
  if (source.length > mermaidConfig.maxTextSize!) throw new Error('Diagram exceeds maxTextSize')
  const { skin, resolvedTheme } = appearance ?? getThemeSnapshot()
  const [mermaid] = await Promise.all([load(), loadLabelFont(skin, source)])
  const themeKey = `${skin}:${resolvedTheme}`
  if (activeThemeKey !== themeKey) {
    mermaid.initialize(mermaidConfigFor(skin, resolvedTheme))
    activeThemeKey = themeKey
  }
  // Each queued render owns its temporary DOM, even if an earlier component has unmounted.
  const { svg, diagramType } = await mermaid.render(`loop-mermaid-${++nextId}`, source)
  // Deliberately do not call bindFunctions: diagrams cannot install click callbacks.
  return { svg, ...describeDrawing(svg, diagramType) }
}

// Reset cached initialization state between unit tests.
export function resetMermaidForTest(): void {
  activeThemeKey = null
}
