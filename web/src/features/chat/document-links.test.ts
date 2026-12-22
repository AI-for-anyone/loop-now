import { describe, expect, it } from 'vitest'
import { classifyMarkdownLinkHref, documentAddress } from './local-files'
import type { ReplyFolderContext } from './local-images'

// A document's links start at its own directory, not at the root of the folder it is in.
const folder = (directory: string, more: Partial<ReplyFolderContext> = {}): ReplyFolderContext => ({
  roots: ['/Users/ann/agent'],
  contentURL: (path) => `/content/${path}`,
  maxBytes: 1000,
  others: [{ roots: ['/Users/ann/code'], contentURL: (path) => `/code/${path}`, rawURL: (path) => `/code-raw/${path}` }],
  ...more,
  document: { directory, revision: '1' },
})
const target = (href: string, context: ReplyFolderContext) =>
  classifyMarkdownLinkHref(documentAddress(href, context), context.roots, true, (context.others ?? []).flatMap((other) => other.roots))

describe('documentAddress', () => {
  it.each([
    ['a file beside it', 'notes.md', 'docs/plans', 'docs/plans/notes.md'],
    ['a file above it', '../img/a%20b.png', 'docs/plans', 'docs/img/a b.png'],
    ['a file in a folder below, written with ./', './sub/x.md', 'docs', 'docs/sub/x.md'],
    ['a file beside a document at the root', 'notes.md', '', 'notes.md'],
    ['a directory whose name has % and #', 'x.md', '100% #1/docs', '100% #1/docs/x.md'],
    ['a file beside a document in a further folder', 'x.md', '/Users/ann/code/docs', '/Users/ann/code/docs/x.md'],
    ['a file above a document in a further folder', '../src/x.ts', '/Users/ann/code/docs', '/Users/ann/code/src/x.ts'],
    ['a file in a further folder, above the own one', '../../code/x.ts', 'docs', '/Users/ann/code/x.ts'],
    ['an absolute path', '/Users/ann/agent/x.md', 'docs', 'x.md'],
  ])('resolves %s', (_, href, directory, path) => {
    expect(target(href, folder(directory))).toMatchObject({ kind: 'local', relativePath: path })
  })

  it('keeps what follows the path', () => {
    expect(target('x.html?a=1#part', folder('docs'))).toMatchObject({ relativePath: 'docs/x.html', suffix: '?a=1#part' })
  })

  it.each(['https://example.com/a', 'mailto:ann@example.com', '#part', 'data:text/plain,x'])('leaves %s alone', (href) => {
    expect(documentAddress(href, folder('docs'))).toBe(href)
  })

  it('never leaves the folders', () => {
    expect(target('../../../secret.md', folder('docs')).kind).toBe('outside')
    expect(target('../../secret.md', folder('docs', { roots: [], others: [] })).kind).toBe('outside')
  })

  it('leaves the addresses of a reply alone', () => {
    expect(documentAddress('notes.md', { ...folder('docs'), document: undefined })).toBe('notes.md')
  })
})
