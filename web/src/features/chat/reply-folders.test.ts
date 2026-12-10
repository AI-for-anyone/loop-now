import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import { apiUrl } from '@/test/api'
import { server } from '@/test/server'
import { classifyInlineCodePath, classifyMarkdownLinkHref, probeLocalFolderEntry, splitBareLocalPaths } from './local-files'
import {
  classifyMarkdownImageSource,
  replyPathTarget,
  withOtherFolders,
  type ReplyFolderContext,
  type ReplyOtherFolder,
} from './local-images'

// A reply's own folder plus the further folders it may point into: the project context folder (whose path has spaces, as under
// "Application Support"), a project local directory and a task workspace.
const OWN = '/var/work/agents/a1/workspace'
const CONTEXT = '/Users/me/Library/Application Support/Loop Now/default/context/projects/p1'
const LOCAL = '/Users/me/projects/site'
const WORKSPACE = '/Users/Shared/loop-now/worktrees/t1/repo'

const raw = (prefix: string) => (rel: string) => apiUrl(`${prefix}/raw/${rel.split('/').map(encodeURIComponent).join('/')}`)
const content = (prefix: string) => (rel: string) => apiUrl(`${prefix}/content?${new URLSearchParams({ path: rel })}`)

const own: ReplyFolderContext = {
  roots: [OWN],
  contentURL: content('/agents/a1/folder'),
  rawURL: raw('/agents/a1/folder'),
  folderLink: (rel) => `/p/demo/agents/a1/folder?${new URLSearchParams({ path: rel })}`,
  checkDirectory: async () => 'not-dir',
  maxBytes: 1024,
}
const contextFolder: ReplyOtherFolder = {
  roots: [CONTEXT],
  contentURL: content('/projects/p1/context-folder'),
  rawURL: raw('/projects/p1/context-folder'),
  folderLink: (rel) => `/p/demo/folder${rel ? `?${new URLSearchParams({ path: rel })}` : ''}`,
  checkDirectory: async (rel) => (rel === 'reports' ? 'dir' : 'not-dir'),
  relativeNames: 'after',
}
const localDirectory: ReplyOtherFolder = {
  roots: [LOCAL],
  contentURL: (rel) => apiUrl(`/projects/p1/local-directories/raw${LOCAL}/${rel}`),
  rawURL: (rel) => apiUrl(`/projects/p1/local-directories/raw${LOCAL}/${rel}`),
}
const workspace: ReplyOtherFolder = {
  roots: [WORKSPACE],
  contentURL: content('/tasks/t1/nodes/n1/workspace'),
  rawURL: raw('/tasks/t1/nodes/n1/workspace'),
  relativeNames: 'before',
}
const OTHERS = [CONTEXT, LOCAL]

describe('Reply paths in further folders', () => {
  it('keeps an absolute path inside a further folder absolute, and refuses paths outside every folder or escaping with ..', () => {
    expect(classifyMarkdownLinkHref(`${OWN}/notes.md`, [OWN], true, OTHERS)).toEqual({ kind: 'local', relativePath: 'notes.md', trailingSlash: false, suffix: '' })
    expect(classifyMarkdownLinkHref(`${CONTEXT}/report.md`, [OWN], true, OTHERS)).toEqual({ kind: 'local', relativePath: `${CONTEXT}/report.md`, trailingSlash: false, suffix: '' })
    expect(classifyMarkdownLinkHref(encodeURI(`file://${CONTEXT}/report.md`), [OWN], true, OTHERS)).toMatchObject({ kind: 'local', relativePath: `${CONTEXT}/report.md` })
    expect(classifyMarkdownLinkHref(`${LOCAL}/index.html#top`, [OWN], true, OTHERS)).toEqual({ kind: 'local', relativePath: `${LOCAL}/index.html`, trailingSlash: false, suffix: '#top' })
    expect(classifyMarkdownLinkHref(`${CONTEXT}/reports/`, [OWN], true, OTHERS)).toMatchObject({ kind: 'local', relativePath: `${CONTEXT}/reports`, trailingSlash: true })
    // A sibling project's folder, a path that climbs out with .., a relative escape: outside.
    expect(classifyMarkdownLinkHref(`${CONTEXT}2/report.md`, [OWN], true, OTHERS)).toEqual({ kind: 'outside' })
    expect(classifyMarkdownLinkHref(`${CONTEXT}/../p2/report.md`, [OWN], true, OTHERS)).toEqual({ kind: 'outside' })
    expect(classifyMarkdownLinkHref(`${LOCAL}/../../.ssh/id_rsa`, [OWN], true, OTHERS)).toEqual({ kind: 'outside' })
    expect(classifyMarkdownLinkHref('../p2/report.md', [OWN], true, OTHERS)).toEqual({ kind: 'outside' })
    expect(classifyMarkdownLinkHref('/etc/hosts', [OWN], true, OTHERS)).toEqual({ kind: 'outside' })
    // While the further folders are still loading, a path in none of the known ones waits instead of saying outside.
    expect(classifyMarkdownLinkHref(`${CONTEXT}/report.md`, [OWN], false)).toEqual({ kind: 'pending-root' })
    expect(classifyMarkdownLinkHref(`${OWN}/notes.md`, [OWN], false)).toMatchObject({ kind: 'local', relativePath: 'notes.md' })
  })

  it('finds further-folder paths in inline code, bare text (spaces in the folder path) and images', () => {
    expect(classifyInlineCodePath(`${CONTEXT}/report.md`, [OWN], true, OTHERS)).toEqual({ kind: 'local', relativePath: `${CONTEXT}/report.md`, trailingSlash: false, certain: true })
    expect(classifyInlineCodePath(`${CONTEXT}/../secret.md`, [OWN], true, OTHERS)).toEqual({ kind: 'outside' })
    expect(classifyInlineCodePath(`${CONTEXT}/report.md`, [OWN], false)).toEqual({ kind: 'pending-root' })
    expect(splitBareLocalPaths(`Full text: ${CONTEXT}/report.md, and ${LOCAL}/index.html.`, [OWN], true, OTHERS)).toEqual([
      { kind: 'text', value: 'Full text: ' },
      { kind: 'local', raw: `${CONTEXT}/report.md`, relativePath: `${CONTEXT}/report.md`, trailingSlash: false, suffix: '', certain: true },
      { kind: 'text', value: ', and ' },
      { kind: 'local', raw: `${LOCAL}/index.html`, relativePath: `${LOCAL}/index.html`, trailingSlash: false, suffix: '', certain: true },
      { kind: 'text', value: '.' },
    ])
    expect(classifyMarkdownImageSource(`${CONTEXT}/shot.png`, [OWN], OTHERS)).toEqual({ kind: 'local', relativePath: `${CONTEXT}/shot.png` })
    expect(classifyMarkdownImageSource(`${CONTEXT}/../shot.png`, [OWN], OTHERS)).toEqual({ kind: 'blocked' })
  })

  it('routes a reply path to its folder: own paths stay relative, absolute ones open in the first further folder that holds them', () => {
    const folder = withOtherFolders(own, [contextFolder, localDirectory], true)
    expect(replyPathTarget(folder, 'notes.md')).toMatchObject({ path: 'notes.md' })
    expect(replyPathTarget(folder, `${CONTEXT}/reports/a.md`)).toMatchObject({ folder: contextFolder, path: 'reports/a.md' })
    expect(replyPathTarget(folder, CONTEXT)).toMatchObject({ folder: contextFolder, path: '' })
    expect(replyPathTarget(folder, '/etc/hosts')).toBeNull()

    expect(folder.rawURL!('notes.md')).toBe(apiUrl('/agents/a1/folder/raw/notes.md'))
    expect(folder.rawURL!(`${CONTEXT}/reports/q 1.md`)).toBe(apiUrl('/projects/p1/context-folder/raw/reports/q%201.md'))
    expect(folder.contentURL(`${CONTEXT}/shot.png`)).toBe(apiUrl('/projects/p1/context-folder/content?path=shot.png'))
    expect(folder.rawURL!(`${LOCAL}/index.html`)).toBe(apiUrl(`/projects/p1/local-directories/raw${LOCAL}/index.html`))
    expect(folder.folderLink!('assets')).toBe('/p/demo/agents/a1/folder?path=assets')
    expect(folder.folderLink!(`${CONTEXT}/reports`)).toBe('/p/demo/folder?path=reports')
    // A local directory has no folder page.
    expect(folder.folderLink!(`${LOCAL}/docs`)).toBeUndefined()
    // Not ready until the further folders are known.
    expect(withOtherFolders(own, [], false).rootsReady).toBe(false)
    expect(withOtherFolders(own, [contextFolder], true).rootsReady).toBe(true)
  })

  it("opens an absolute path in the most specific further folder that holds it, whatever their order (an Agent's working folder inside a local directory)", () => {
    const WORK = '/Users/me/projects/o-d/cn-site'
    const PARENT = '/Users/me/projects/o-d'
    const workingFolder: ReplyOtherFolder = {
      roots: [WORK],
      contentURL: content('/agents/a1/working-folder'),
      rawURL: raw('/agents/a1/working-folder'),
      relativeNames: 'before',
    }
    const parent: ReplyOtherFolder = {
      roots: [PARENT],
      contentURL: (rel) => apiUrl(`/projects/p1/local-directories/raw${PARENT}/${rel}`),
      rawURL: (rel) => apiUrl(`/projects/p1/local-directories/raw${PARENT}/${rel}`),
    }
    for (const others of [[workingFolder, contextFolder, parent], [contextFolder, parent, workingFolder]]) {
      const folder = withOtherFolders(own, others, true)
      expect(replyPathTarget(folder, `${WORK}/docs/plan.md`)).toMatchObject({ folder: workingFolder, path: 'docs/plan.md' })
      expect(replyPathTarget(folder, WORK)).toMatchObject({ folder: workingFolder, path: '' })
      expect(replyPathTarget(folder, `${PARENT}/other/a.md`)).toMatchObject({ folder: parent, path: 'other/a.md' })
      expect(folder.rawURL!(`${WORK}/docs/plan.md`)).toBe(apiUrl('/agents/a1/working-folder/raw/docs/plan.md'))
    }
  })

  it('gives an absolute path to the most specific folder that holds it, the own folder included: a working folder inside it is its own', () => {
    const INNER = `${OWN}/cn-site`
    expect(classifyMarkdownLinkHref(`${INNER}/nested.md`, [OWN], true, [INNER])).toEqual({ kind: 'local', relativePath: `${INNER}/nested.md`, trailingSlash: false, suffix: '' })
    expect(classifyMarkdownLinkHref(`file://${INNER}/nested.md`, [OWN], true, [INNER])).toMatchObject({ kind: 'local', relativePath: `${INNER}/nested.md` })
    expect(classifyInlineCodePath(`${INNER}/nested.md`, [OWN], true, [INNER])).toMatchObject({ kind: 'local', relativePath: `${INNER}/nested.md` })
    expect(classifyMarkdownImageSource(`${INNER}/shot.png`, [OWN], [INNER])).toEqual({ kind: 'local', relativePath: `${INNER}/shot.png` })
    expect(classifyMarkdownLinkHref(INNER, [OWN], true, [INNER])).toMatchObject({ kind: 'local', relativePath: INNER })
    // The rest of the own folder stays its own, and so does the own folder inside a further folder.
    expect(classifyMarkdownLinkHref(`${OWN}/cn-site2/a.md`, [OWN], true, [INNER])).toMatchObject({ kind: 'local', relativePath: 'cn-site2/a.md' })
    expect(classifyMarkdownLinkHref(`${OWN}/notes.md`, [OWN], true, ['/var/work'])).toMatchObject({ kind: 'local', relativePath: 'notes.md' })
  })

  it('looks a bare name up in the task workspace first, then the own folder, then the context folder; the first that has it wins', async () => {
    const files: Record<string, string[]> = {
      '/tasks/t1/nodes/n1/workspace': ['AGENTS.md', 'web/app.ts'],
      '/agents/a1/folder': ['AGENTS.md', 'notes.md', 'both.md'],
      '/projects/p1/context-folder': ['notes.md', 'both.md', 'report.md', 'big.log'],
    }
    const asked: string[] = []
    for (const [prefix, names] of Object.entries(files)) {
      server.use(
        http.head(apiUrl(`${prefix}/raw/*`), ({ request }) => {
          const rel = decodeURIComponent(new URL(request.url).pathname.split('/raw/')[1] ?? '')
          asked.push(`${prefix}:${rel}`)
          if (rel === 'big.log' && names.includes(rel)) return new HttpResponse(null, { status: 413 })
          return names.includes(rel) ? new HttpResponse(null, { status: 200, headers: { 'Content-Length': '12' } }) : new HttpResponse(null, { status: 404 })
        }),
      )
    }
    const agentChat = withOtherFolders(own, [contextFolder], true)
    expect(await probeLocalFolderEntry(agentChat, 'notes.md', false)).toEqual({ kind: 'file', size: 12 })
    expect(await probeLocalFolderEntry(agentChat, 'report.md', false)).toEqual({ kind: 'file', size: 12, at: `${CONTEXT}/report.md` })
    expect(await probeLocalFolderEntry(agentChat, 'big.log', false)).toEqual({ kind: 'too-large', at: `${CONTEXT}/big.log` })
    expect(await probeLocalFolderEntry(agentChat, 'gone.md', false)).toEqual({ kind: 'missing' })
    // A path written as the own folder's absolute path or file:// URL (anchored) is asked of the own folder only.
    expect(await probeLocalFolderEntry(agentChat, 'report.md', false, undefined, true)).toEqual({ kind: 'missing' })
    expect(await probeLocalFolderEntry(agentChat, 'notes.md', false, undefined, true)).toEqual({ kind: 'file', size: 12 })
    // Absolute paths are asked of their own folder only.
    asked.length = 0
    expect(await probeLocalFolderEntry(agentChat, `${CONTEXT}/report.md`, false)).toEqual({ kind: 'file', size: 12 })
    expect(await probeLocalFolderEntry(agentChat, `${CONTEXT}/gone.md`, false)).toEqual({ kind: 'missing' })
    expect(asked).toEqual(['/projects/p1/context-folder:report.md', '/projects/p1/context-folder:gone.md'])

    const step = withOtherFolders(own, [workspace, contextFolder], true)
    expect(await probeLocalFolderEntry(step, 'AGENTS.md', false)).toEqual({ kind: 'file', size: 12, at: `${WORKSPACE}/AGENTS.md` })
    expect(await probeLocalFolderEntry(step, 'AGENTS.md', false, undefined, true)).toEqual({ kind: 'file', size: 12 })
    expect(await probeLocalFolderEntry(step, 'web/app.ts', false, undefined, true)).toEqual({ kind: 'missing' })
    expect(await probeLocalFolderEntry(step, 'both.md', false)).toEqual({ kind: 'file', size: 12 })
    expect(await probeLocalFolderEntry(step, 'report.md', false)).toEqual({ kind: 'file', size: 12, at: `${CONTEXT}/report.md` })
    expect(step.rawURL!(`${WORKSPACE}/web/app.ts`)).toBe(apiUrl('/tasks/t1/nodes/n1/workspace/raw/web/app.ts'))
  })
})
