import { afterAll, beforeAll, expect, it } from 'vitest'
import { renderMermaid } from './mermaid-renderer'

// These tests run the real Mermaid, because labels are drawn as HTML: whatever a model writes in a label must come out inert.
// jsdom has no layout, so boxes measure as fixed sizes and images count as loaded (Mermaid waits for images in labels to load).
const getBBox = Object.getOwnPropertyDescriptor(SVGElement.prototype, 'getBBox')
const complete = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'complete')
beforeAll(() => {
  Object.defineProperty(SVGElement.prototype, 'getBBox', { configurable: true, value: () => ({ x: 0, y: 0, width: 80, height: 20 }) })
  Object.defineProperty(HTMLImageElement.prototype, 'complete', { configurable: true, get: () => true })
})
afterAll(() => {
  if (getBBox) Object.defineProperty(SVGElement.prototype, 'getBBox', getBBox)
  else Reflect.deleteProperty(SVGElement.prototype, 'getBBox')
  if (complete) Object.defineProperty(HTMLImageElement.prototype, 'complete', complete)
})

const plate = { skin: 'plate', resolvedTheme: 'light' } as const
const hostile = {
  img: '<img src=x onerror=alert(1)>',
  script: '<script>alert(2)</script>',
  link: '<a href="javascript:alert(3)">open</a>',
  style: '<style>body{display:none}</style>',
  frame: '<iframe src="https://example.com"></iframe>',
  handler: '<b onclick="alert(4)" onmouseover="alert(5)">bold</b>',
}
const all = Object.values(hostile).join(' ')

// Everything in the output that could run, load a frame, or restyle the page around the diagram.
function liveParts(svg: string): string[] {
  const doc = new DOMParser().parseFromString(svg, 'text/html')
  const root = doc.body.firstElementChild
  const found: string[] = []
  if (root?.tagName.toLowerCase() !== 'svg') found.push(`root is ${root?.tagName}`)
  for (const element of doc.body.querySelectorAll('*')) {
    const tag = element.tagName.toLowerCase()
    if (['script', 'iframe', 'object', 'embed', 'frame', 'frameset', 'link', 'meta', 'base', 'form'].includes(tag)) found.push(`<${tag}>`)
    // Only Mermaid's own stylesheet, a child of the root scoped to the diagram's id, may hold CSS.
    if (tag === 'style' && !(element.parentElement === root && element.textContent?.startsWith(`#${root?.id}`))) found.push('<style> in a label')
    for (const attribute of element.attributes) {
      if (attribute.name.toLowerCase().startsWith('on')) found.push(`${tag}[${attribute.name}]`)
      if (/href|src|action/i.test(attribute.name) && /^\s*(javascript|vbscript|data):/i.test(attribute.value)) found.push(`${tag}[${attribute.name}=${attribute.value}]`)
    }
  }
  for (const style of root?.querySelectorAll(':scope > style') ?? []) {
    if (style.textContent?.includes('display:none')) found.push('label CSS in the stylesheet')
  }
  return found
}

it('labels with HTML come out inert in every common kind of diagram', async () => {
  const diagrams = {
    flowchart: `flowchart TD\n A["${hostile.img} ${hostile.style}"] -->|"${hostile.script} ${hostile.handler}"| B["${hostile.link}"]\n B --> C["${hostile.frame}"]\n subgraph S["${all}"]\n  C\n end`
      + '\n click B href "javascript:alert(6)"\n click C "javascript:alert(7)" "tip"\n click A call alert(8)',
    markdownLabel: `flowchart LR\n A["\`**${all}**\`"] --> B`,
    sequence: `sequenceDiagram\n A->>B: ${all}\n Note over A: ${all}`,
    class: `classDiagram\n class A["${hostile.style}${hostile.img}"]\n A : +${hostile.handler}`,
    state: `stateDiagram-v2\n s1 : ${all}\n s1 --> s2 : ${hostile.img}`,
    er: `erDiagram\n A ||--o{ B : "${hostile.style}${hostile.img}"`,
    pie: `pie title ${hostile.style}\n "${hostile.img}" : 3\n "b" : 2`,
    gantt: `gantt\n title ${hostile.style}\n section ${hostile.img}\n task :a1, 2024-01-01, 3d`,
  }
  for (const [kind, source] of Object.entries(diagrams)) {
    const { svg } = await renderMermaid(source, plate)
    expect(liveParts(svg), kind).toEqual([])
  }
}, 30_000)

it('a diagram’s own init directive cannot turn off HTML labels, loosen security, inject CSS or change the flowchart settings', async () => {
  const init = {
    htmlLabels: false,
    securityLevel: 'loose',
    themeCSS: '.node{display:none}',
    flowchart: { htmlLabels: false, wrappingWidth: 40 },
    dompurifyConfig: { ADD_TAGS: ['script', 'iframe'], ADD_ATTR: ['onerror'] },
    secure: [],
  }
  const { svg } = await renderMermaid(`%%{init: ${JSON.stringify(init)}}%%\nflowchart TD\n A["${all}"] --> B`, plate)
  expect(liveParts(svg)).toEqual([])
  const doc = new DOMParser().parseFromString(svg, 'text/html')
  const style = doc.querySelector('svg > style')?.textContent ?? ''
  expect(style).not.toContain('display:none')
  expect(style).toContain('drop-shadow(3px 3px 0 #18265E)')
  expect(doc.querySelectorAll('foreignObject').length).toBeGreaterThan(0)
  const label = doc.querySelector<HTMLElement>('.node foreignObject > div')
  expect(label?.style.maxWidth).toBe('260px')
}, 30_000)

it('counts the boxes and lines of a real flowchart', async () => {
  const source = `flowchart TD
  caller["Caller: OpenGame Server / Pilot SDK"]
  http["HTTP layer (http/server.ts): tickets, /healthz, /v1/*"]
  boot["Startup (server-main.ts): takes the database lock and creates tables"]
  store["Dedup (http/store.ts): writes the queue by request id"]
  db[("Shared database ledger (Postgres)")]
  worker["Worker (worker.ts): claims work, calls the model"]
  llm(["Model service"])
  sse["Event stream (http/sse.ts): replays by cursor"]
  subgraph edge["Edge"]
    http
    sse
  end
  caller -->|create / send / cancel| http
  http --> store
  boot -->|create tables| db
  store -->|store and dedupe| db
  db -->|claim work| worker
  worker -->|call| llm
  worker -->|write progress| db
  caller -->|connect SSE with a cursor| sse
  sse -->|read progress| db
  sse ~~~ llm`
  await expect(renderMermaid(source, plate)).resolves.toMatchObject({ boxes: 8, lines: 9 })
}, 30_000)
