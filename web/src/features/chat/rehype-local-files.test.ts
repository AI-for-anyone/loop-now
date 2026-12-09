import { describe, expect, it } from 'vitest'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import remarkRehype from 'remark-rehype'
import rehypeHighlight from 'rehype-highlight'
import type { ReplyFolderContext } from './local-images'
import { rehypeLocalFiles } from './rehype-local-files'
import { remarkHttpLinks } from './remark-http-links'

type HastNode = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: HastNode[] }

const ROOT = '/var/work/agents/a1/workspace'

const folder: ReplyFolderContext = {
  roots: [ROOT],
  rootsReady: true,
  contentURL: (rel) => `/api/v1/agents/a1/folder/content?path=${encodeURIComponent(rel)}`,
  rawURL: (rel) => `/api/v1/agents/a1/folder/raw/${rel}`,
  folderLink: (rel) => `/p/demo/agents/a1/folder?path=${encodeURIComponent(rel)}`,
  maxBytes: 20 << 20,
}

function runRehype(markdown: string, ctx: ReplyFolderContext = folder): HastNode {
  const processor = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkHttpLinks)
    .use(remarkRehype)
    .use(rehypeHighlight, { detect: false, ignore: ['mermaid'] })
    .use(rehypeLocalFiles, ctx)
  const parsed = processor.parse(markdown)
  return processor.runSync(parsed) as unknown as HastNode
}

function parseCards(node: HastNode): Array<{ relativePath: string; certain: boolean }> {
  const raw = node.properties?.dataMdFileCards
  return typeof raw === 'string' ? (JSON.parse(raw) as Array<{ relativePath: string; certain: boolean }>) : []
}

function elementChildren(node: HastNode): HastNode[] {
  return (node.children ?? []).filter((child) => child.type === 'element')
}

// The same Agent folder with a project context folder where bare names are also looked for.
const CONTEXT = '/Users/me/Library/Application Support/Loop Now/default/context/projects/p1'
const withContext: ReplyFolderContext = {
  ...folder,
  others: [{
    roots: [CONTEXT],
    contentURL: (rel) => `/api/v1/projects/p1/context-folder/content?path=${encodeURIComponent(rel)}`,
    rawURL: (rel) => `/api/v1/projects/p1/context-folder/raw/${rel}`,
    relativeNames: 'after',
  }],
}

describe('rehypeLocalFiles cards when a bare name may open in another folder', () => {
  it('keeps a bare name apart from the same name written by path, and lets its card give way to a path naming the same file', () => {
    const tree = runRehype([
      'Name: [ByName](same.md) and `report.md`.',
      '',
      `Path: [Fixed](${ROOT}/same.md) and [Report](<${CONTEXT}/report.md>).`,
      '',
      'Again: [Once more](same.md).',
      '',
      '```text',
      'same.md',
      '```',
    ].join('\n'), withContext)
    const blocks = elementChildren(tree)
    expect(blocks.map((b) => b.tagName)).toEqual(['p', 'div', 'p', 'div', 'p', 'pre'])
    expect(parseCards(blocks[1]!)).toEqual([
      { relativePath: 'same.md', certain: true, shadowOwn: true },
      { relativePath: 'report.md', certain: false, shadowAt: [`${CONTEXT}/report.md`] },
    ])
    expect(parseCards(blocks[3]!)).toEqual([
      { relativePath: 'same.md', certain: true, anchored: true },
      { relativePath: `${CONTEXT}/report.md`, certain: true },
    ])
    // The bare name's later mentions are the same card: no new one, and the fenced path is a duplicate.
    expect(blocks[5]!.properties).toMatchObject({ dataMdFencedFile: 'same.md', dataMdFencedDuplicate: '1' })
    expect(blocks[5]!.properties?.dataMdFencedAnchored).toBeUndefined()
  })
})

describe('rehypeLocalFiles file card placement, dedupe, and fenced-path replacement', () => {
  it('places file cards right after paragraphs that name files via link, inline code, or bare path', () => {
    const tree = runRehype([
      `See [Pelican](${ROOT}/pelican.html), \`README.md\`, and ./sales.csv.`,
      '',
      'Follow-up text.',
    ].join('\n'))
    const blocks = elementChildren(tree)
    expect(blocks.map((b) => b.tagName)).toEqual(['p', 'div', 'p'])
    expect(parseCards(blocks[1]!)).toEqual([
      // Named by its absolute path: checked in the own folder only (anchored); bare and ./ names are not.
      { relativePath: 'pelican.html', certain: true, anchored: true },
      { relativePath: 'README.md', certain: false },
      { relativePath: 'sales.csv', certain: true },
    ])
  })

  it('deduplicates repeated file references across the reply and promotes certainty when any mention is certain', () => {
    const tree = runRehype([
      'First mention: `pelican-bike.html`.',
      '',
      `Second mention: [Open](${ROOT}/pelican-bike.html) and \`report.pdf\`.`,
      '',
      'Third mention: `report.pdf`.',
    ].join('\n'))
    const blocks = elementChildren(tree)
    expect(blocks.map((b) => b.tagName)).toEqual(['p', 'div', 'p', 'div', 'p'])
    // First mention wins placement and inherits certain:true (and anchored, by its absolute path) from the later explicit link.
    expect(parseCards(blocks[1]!)).toEqual([{ relativePath: 'pelican-bike.html', certain: true, anchored: true }])
    expect(parseCards(blocks[3]!)).toEqual([{ relativePath: 'report.pdf', certain: false }])
  })

  it('marks path-only fenced code blocks for card replacement and marks duplicate fenced blocks for suppression', () => {
    const standalone = runRehype([
      'Done:',
      '',
      '```text',
      `${ROOT}/pelican-night-ride.html`,
      '```',
    ].join('\n'))
    const standaloneBlocks = elementChildren(standalone)
    expect(standaloneBlocks.map((b) => b.tagName)).toEqual(['p', 'pre'])
    expect(standaloneBlocks[1]!.properties).toMatchObject({
      dataMdFencedFile: 'pelican-night-ride.html',
      dataMdFencedCertain: '1',
      dataMdFencedAnchored: '1',
    })
    expect(standaloneBlocks[1]!.properties?.dataMdFencedDuplicate).toBeUndefined()

    // When a link already claimed the file earlier in the reply, the fenced path block is marked duplicate.
    const withEarlierLink = runRehype([
      `[Open](${ROOT}/pelican-night-ride.html)`,
      '',
      '```text',
      `${ROOT}/pelican-night-ride.html`,
      '```',
    ].join('\n'))
    const linkedBlocks = elementChildren(withEarlierLink)
    expect(linkedBlocks.map((b) => b.tagName)).toEqual(['p', 'div', 'pre'])
    expect(parseCards(linkedBlocks[1]!)).toEqual([{ relativePath: 'pelican-night-ride.html', certain: true, anchored: true }])
    expect(linkedBlocks[2]!.properties).toMatchObject({
      dataMdFencedFile: 'pelican-night-ride.html',
      dataMdFencedCertain: '1',
      dataMdFencedDuplicate: '1',
    })
  })

  it('matches image placement rules for lists (multi-item after list, single-item inside item) and tables', () => {
    const multiList = runRehype([
      `- Report: [PDF](${ROOT}/report.pdf)`,
      `- Table: \`${ROOT}/sales.csv\``,
    ].join('\n'))
    const multiBlocks = elementChildren(multiList)
    expect(multiBlocks.map((b) => b.tagName)).toEqual(['ul', 'div'])
    expect(parseCards(multiBlocks[1]!)).toEqual([
      { relativePath: 'report.pdf', certain: true, anchored: true },
      { relativePath: 'sales.csv', certain: true, anchored: true },
    ])

    const singleList = runRehype([
      `- First: [PDF](${ROOT}/report.pdf)`,
      '- Second without files',
    ].join('\n'))
    const singleBlocks = elementChildren(singleList)
    expect(singleBlocks.map((b) => b.tagName)).toEqual(['ul'])
    const items = elementChildren(singleBlocks[0]!)
    const firstChildren = elementChildren(items[0]!)
    expect(firstChildren.at(-1)?.tagName).toBe('div')
    expect(firstChildren.at(-1)?.properties?.dataMdFileCardsInline).toBe('')
    expect(parseCards(firstChildren.at(-1)!)).toEqual([{ relativePath: 'report.pdf', certain: true, anchored: true }])
    expect(elementChildren(items[1]!)).toHaveLength(0)

    const tableTree = runRehype([
      '| File | Note |',
      '| --- | --- |',
      `| [Zip](${ROOT}/build.zip) | Release |`,
    ].join('\n'))
    const tableBlocks = elementChildren(tableTree)
    expect(tableBlocks.map((b) => b.tagName)).toEqual(['table', 'div'])
    expect(parseCards(tableBlocks[1]!)).toEqual([{ relativePath: 'build.zip', certain: true, anchored: true }])
  })

  it('excludes reply images, directories, outside paths, and HTTP links from file cards', () => {
    const tree = runRehype([
      `![Shot](assets/shot.png) and [Banner](${ROOT}/assets/banner.svg) and \`${ROOT}/assets/photo.jpg\``,
      '',
      `Dirs: [Assets](assets/) and \`${ROOT}/\` and [Root](.)`,
      '',
      'Outside and HTTP: [Secret](/etc/passwd), `../escape.html`, [Web](https://example.com/a.pdf), https://example.com/b.html',
      '',
      '```text',
      '/etc/passwd',
      '```',
    ].join('\n'))
    const allNodes: HastNode[] = []
    const walk = (n: HastNode) => {
      allNodes.push(n)
      for (const child of n.children ?? []) walk(child)
    }
    walk(tree)
    expect(allNodes.filter((n) => n.properties?.dataMdFileCards !== undefined)).toHaveLength(0)
    expect(allNodes.filter((n) => n.properties?.dataMdFencedFile !== undefined)).toHaveLength(0)
  })
})

function allNodesOf(tree: HastNode): HastNode[] {
  const out: HastNode[] = []
  const walk = (n: HastNode) => {
    out.push(n)
    for (const child of n.children ?? []) walk(child)
  }
  walk(tree)
  return out
}

describe('rehypeLocalFiles video and audio', () => {
  it('turns a local video or audio embed into a player marker where the embed stands', () => {
    const tree = runRehype([
      'Trailer:',
      '',
      `![Trailer](${ROOT}/out/trailer.mp4)`,
      '',
      '![](voice.m4a)',
    ].join('\n'))
    const blocks = elementChildren(tree)
    expect(blocks.map((b) => b.tagName)).toEqual(['p', 'p', 'p'])
    const video = elementChildren(blocks[1]!)[0]!
    expect(video.tagName).toBe('video')
    expect(video.properties).toMatchObject({ dataMdLocalMedia: 'out/trailer.mp4', title: 'Trailer' })
    const audio = elementChildren(blocks[2]!)[0]!
    expect(audio.tagName).toBe('audio')
    expect(audio.properties).toMatchObject({ dataMdLocalMedia: 'voice.m4a' })
    expect(allNodesOf(tree).filter((n) => n.tagName === 'img')).toHaveLength(0)
  })

  it('gives each media file one player per reply: later embeds become links, and text mentions of an embedded file add no card', () => {
    const tree = runRehype([
      `Made \`${ROOT}/out/trailer.mp4\` and [the song](song.mp3).`,
      '',
      '![First](out/trailer.mp4)',
      '',
      '![Again](out/trailer.mp4)',
    ].join('\n'))
    const nodes = allNodesOf(tree)
    const players = nodes.filter((n) => n.tagName === 'video' || n.tagName === 'audio')
    expect(players.map((n) => n.properties?.dataMdLocalMedia)).toEqual(['out/trailer.mp4'])
    expect(players[0]!.properties?.title).toBe('First')
    // The song is only named in text, so it gets the strip's player card; the embedded trailer gets none.
    const cards = nodes.filter((n) => n.properties?.dataMdFileCards !== undefined).flatMap(parseCards)
    expect(cards).toEqual([{ relativePath: 'song.mp3', certain: true }])
    // The repeated embed stays clickable as a link to the file, labelled with its alt text.
    const again = nodes.find((n) => n.tagName === 'a' && n.properties?.dataMdLocalFile === 'out/trailer.mp4' && n.properties?.dataMdLocalOrigin === 'link')
    expect(again?.children?.[0]).toMatchObject({ type: 'text', value: 'Again' })
  })

  it('names media files in text as file card candidates, including bare relative names of every media extension', () => {
    const tree = runRehype('Exported clip.mov, take.m4v, a.ogv, b.oga, c.aac, d.flac and e.opus.')
    const blocks = elementChildren(tree)
    expect(blocks.map((b) => b.tagName)).toEqual(['p', 'div'])
    expect(parseCards(blocks[1]!).map((c) => c.relativePath)).toEqual(['clip.mov', 'take.m4v', 'a.ogv', 'b.oga', 'c.aac', 'd.flac', 'e.opus'])
  })

  it('keeps an embed inside a link as its alt text and leaves outside media embeds blocked', () => {
    const tree = runRehype([
      '[![Poster](clip.mp4)](https://example.com/watch)',
      '',
      '![Outside](/tmp/elsewhere.mp4)',
    ].join('\n'))
    const nodes = allNodesOf(tree)
    expect(nodes.filter((n) => n.tagName === 'video' || n.tagName === 'audio' || n.tagName === 'img')).toHaveLength(0)
    expect(nodes.filter((n) => n.type === 'text').map((n) => n.value)).toEqual(expect.arrayContaining(['Poster', 'Outside']))
  })
})
