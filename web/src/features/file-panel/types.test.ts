import { describe, expect, it } from 'vitest'
import { withOtherFolders, type ReplyFolderContext } from '@/features/chat/local-images'
import { hasSource, panelFile, viewerKind } from './types'

const own: ReplyFolderContext = {
  roots: ['/work/agent'],
  contentURL: (path) => `/content/${path}`,
  rawURL: (path) => `/raw/${path}`,
  folderLink: (path) => `/folder?path=${path}`,
  maxBytes: 100,
}

describe('viewerKind', () => {
  it.each([
    ['docs/plan.md', 'markdown'],
    ['README.markdown', 'markdown'],
    ['site/INDEX.HTML', 'html'],
    ['src/main.go', 'code'],
    ['go.mod', 'code'],
    ['notes.txt', 'code'],
    ['server.log', 'code'],
    ['Makefile', 'code'],
    ['app/.gitignore', 'code'],
    ['chart.png', 'image'],
    ['logo.svg', 'image'],
    ['clip.mp4', 'video'],
    ['voice.m4a', 'audio'],
    ['report.pdf', 'pdf'],
    ['sales.csv', 'csv'],
    ['sales.tsv', 'csv'],
    ['old/Idea.excalidraw', 'drawing'],
  ])('%s is shown as %s', (path, kind) => {
    expect(viewerKind(path)).toBe(kind)
  })

  it.each(['build.zip', 'proposal.docx', 'budget.xlsx', 'slides.pptx', 'module.wasm', 'data.bin', 'unknown'])('%s has no viewer', (path) => {
    expect(viewerKind(path)).toBeNull()
  })

  it('Markdown, web pages and tables also have a source view', () => {
    expect((['markdown', 'html', 'csv'] as const).map(hasSource)).toEqual([true, true, true])
    expect((['code', 'image', 'video', 'audio', 'pdf', null] as const).some(hasSource)).toBe(false)
  })
})

describe('panelFile', () => {
  it("takes a file's addresses from the reply's folder", () => {
    expect(panelFile(own, 'docs/plan.md', '#goal')).toEqual({
      path: 'docs/plan.md',
      name: 'plan.md',
      contentURL: '/content/docs/plan.md',
      rawURL: '/raw/docs/plan.md',
      suffix: '#goal',
      folderLink: '/folder?path=docs/plan.md',
      maxBytes: 100,
      folder: own,
    })
  })

  it('takes them from the further folder an absolute path is in', () => {
    const other = { roots: ['/work/tree'], contentURL: (path: string) => `/tree/content/${path}`, rawURL: (path: string) => `/tree/raw/${path}` }
    const file = panelFile(withOtherFolders(own, [other], true), '/work/tree/docs/plan.md')
    expect(file).toMatchObject({
      path: '/work/tree/docs/plan.md',
      name: 'plan.md',
      contentURL: '/tree/content/docs/plan.md',
      rawURL: '/tree/raw/docs/plan.md',
      suffix: '',
    })
    expect(file?.folderLink).toBeUndefined()
  })

  it('is null for a file without a viewer and in a folder without a raw view', () => {
    expect(panelFile(own, 'build.zip')).toBeNull()
    expect(panelFile({ ...own, rawURL: undefined }, 'docs/plan.md')).toBeNull()
  })
})
