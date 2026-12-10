import { act, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import { routes } from '@/app/routes'
import {
  agentFolderRawURL,
  agentWorkingFolderRawURL,
  contextFolderRawURL,
  projectLocalDirectoryRawURL,
  taskNodeFolderRawURL,
  taskNodeWorkspaceRawURL,
} from '@/api/folders'
import { tasksPath } from '@/api/tasks'
import { apiUrl, defaultProject, makeAgent, makeMessage, makeRun, projectsUrl } from '@/test/api'
import { renderChat } from '@/test/chat'
import { renderRoutes } from '@/test/render'
import { server } from '@/test/server'
import { baseHandlers } from '@/test/shell'
import { makeTaskDetail, makeTaskMessage, makeTaskWorkspace, nodeId, taskId } from '@/test/tasks'

const CONTEXT = `/Users/me/Library/Application Support/Loop Now/default/context/projects/${defaultProject.id}`
const LOCAL = '/Users/me/projects/site'
// The Agent's working folder (the reported one: a folder the person picked), inside a registered local directory.
const WORK = '/Users/me/projects/o-d/cn-site'
const PARENT = '/Users/me/projects/o-d'
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const OUTSIDE = 'Outside this folder; cannot be opened'
const MISSING = 'This file no longer exists in the folder'

// A HEAD handler for a raw view: the files it has answer 200, a directory 422, anything else 404.
const rawHead = (prefix: string, files: string[], dirs: string[] = []) =>
  http.head(apiUrl(`${prefix}/raw/*`), ({ request }) => {
    const rel = decodeURIComponent(new URL(request.url).pathname.split(`${prefix}/raw/`)[1] ?? '')
    if (files.includes(rel)) return new HttpResponse(null, { status: 200, headers: { 'Content-Length': '2048' } })
    if (dirs.includes(rel)) return new HttpResponse(null, { status: 422 })
    return new HttpResponse(null, { status: 404 })
  })

describe('Reply links into the project context folder, local directories and the task workspace', () => {
  it('opens files of the project context folder and local directories from an Agent reply; missing, outside and .. stay blocked', async () => {
    const agent = makeAgent({ name: 'manager', projectId: defaultProject.id })
    const own = `/var/work/agents/${agent.id}/workspace`
    const run = makeRun()
    const reply = [
      `Full text: [the release plan](<${CONTEXT}/release plan.md>) · encoded [Plan](${encodeURI(`${CONTEXT}/release plan.md`)})`,
      '',
      'By name: `report.md` · [Report](report.md) · own [Notes](notes.md)',
      '',
      `Site: \`${LOCAL}/index.html\` · Folder: [Reports](<${CONTEXT}/reports/>)`,
      '',
      `Missing: [Gone](gone.md) · Outside: [Hosts](/etc/hosts) · [Up](<${CONTEXT}/../other/x.md>) · [Rel](../x.md) · [Unlisted](/Users/me/projects/other/a.md)`,
      '',
      // The Agent's own folder named explicitly: a file only the context folder has is missing there, never opened from elsewhere.
      `Own by path: [Pinned](${own}/context-only.md) · [Pinned URL](file://${own}/context-only.md) · \`${own}/context-only.md\``,
      '',
      '```',
      `${own}/context-only.md`,
      '```',
    ].join('\n')
    const { user, router } = await renderChat({
      agent,
      messages: [makeMessage({ text: 'Where is it?', run }), makeMessage({ role: 'assistant', text: reply, run })],
      handlers: [
        http.get(apiUrl(`/agents/${agent.id}/folder`), () => HttpResponse.json({ path: own, realPath: own })),
        http.get(apiUrl(`/agents/${agent.id}/local-directories`), () =>
          HttpResponse.json({
            revision: 0,
            directories: [],
            projectId: defaultProject.id,
            inherited: [
              { path: LOCAL, note: '', status: 'ok' },
              { path: '/Users/me/projects/other', note: '', status: 'missing' },
            ],
          }),
        ),
        http.get(apiUrl(`/projects/${defaultProject.id}/context-folder`), () => HttpResponse.json({ path: CONTEXT, realPath: CONTEXT })),
        rawHead(`/agents/${agent.id}/folder`, ['notes.md']),
        rawHead(`/projects/${defaultProject.id}/context-folder`, ['release plan.md', 'report.md', 'context-only.md'], ['reports']),
        http.get(apiUrl(`/projects/${defaultProject.id}/context-folder/entries`), ({ request }) =>
          new URL(request.url).searchParams.get('path') === 'reports'
            ? HttpResponse.json({ path: 'reports', entries: [], nextCursor: null })
            : new HttpResponse(null, { status: 404 }),
        ),
        rawHead(`/projects/${defaultProject.id}/local-directories`, [`${LOCAL.slice(1)}/index.html`]),
      ],
    })

    const context = { kind: 'project', projectId: defaultProject.id } as const
    for (const [name, href] of [
      ['the release plan', contextFolderRawURL(context, 'release plan.md')],
      ['Plan', contextFolderRawURL(context, 'release plan.md')],
      ['report.md', contextFolderRawURL(context, 'report.md')],
      ['Report', contextFolderRawURL(context, 'report.md')],
      ['Notes', agentFolderRawURL(agent.id, 'notes.md')],
      [`${LOCAL}/index.html`, projectLocalDirectoryRawURL(defaultProject.id, `${LOCAL}/index.html`)],
    ] as const) {
      const link = await screen.findByRole('link', { name })
      expect(link, name).toHaveAttribute('href', href)
      expect(link, name).toHaveAttribute('target', '_blank')
    }
    await waitFor(() => expect(screen.getByText('Gone').closest('[title]')).toHaveAttribute('title', MISSING))
    for (const name of ['Pinned', 'Pinned URL', `${own}/context-only.md`]) {
      await waitFor(() => expect(screen.getAllByText(name)[0]!.closest('[title]'), name).toHaveAttribute('title', MISSING))
      expect(screen.queryByRole('link', { name }), name).toBeNull()
    }
    // Its card is the own folder's missing file, not the context folder's file; the bare name's card is the context folder's.
    await waitFor(() => expect(document.querySelector('[data-md-file-card="context-only.md"]')).toHaveAttribute('data-md-file-card-state', 'missing'))
    expect(document.querySelector(`[data-md-file-card="${CONTEXT}/context-only.md"]`)).toBeNull()
    expect(document.querySelector(`[data-md-file-card="${CONTEXT}/report.md"]`)).toHaveAttribute('data-md-file-card-state', 'ready')
    for (const name of ['Hosts', 'Up', 'Rel', 'Unlisted']) {
      expect(screen.queryByRole('link', { name }), name).toBeNull()
      expect(screen.getByText(name).closest('[title]'), name).toHaveAttribute('title', OUTSIDE)
    }

    // A directory of the context folder opens the project's Folder page there.
    await user.click(await screen.findByRole('link', { name: 'Reports' }))
    await waitFor(() => expect(router.state.location.pathname).toBe(`/p/${encodeURIComponent(defaultProject.name)}/folder`))
    expect(new URLSearchParams(router.state.location.search).get('path')).toBe('reports')
  })

  it('gives each mention the card of the file it opens: a bare name and the own path to the same name stay apart, one card per file', async () => {
    const agent = makeAgent({ name: 'manager', projectId: defaultProject.id })
    const own = `/var/work/agents/${agent.id}/workspace`
    const run = makeRun()
    const reply = [
      '[ContextByName](context-only.md)',
      '',
      `[Pinned](${own}/context-only.md)`,
      '',
      '[Notes](notes.md)',
      '',
      `[Notes again](${own}/notes.md)`,
      '',
      'Bare `report.md`',
      '',
      `[Report by path](<${CONTEXT}/report.md>)`,
    ].join('\n')
    const { container } = await renderChat({
      agent,
      messages: [makeMessage({ text: 'Where is it?', run }), makeMessage({ role: 'assistant', text: reply, run })],
      handlers: [
        http.get(apiUrl(`/agents/${agent.id}/folder`), () => HttpResponse.json({ path: own, realPath: own })),
        http.get(apiUrl(`/agents/${agent.id}/local-directories`), () =>
          HttpResponse.json({ revision: 0, directories: [], projectId: defaultProject.id, inherited: [] }),
        ),
        http.get(apiUrl(`/projects/${defaultProject.id}/context-folder`), () => HttpResponse.json({ path: CONTEXT, realPath: CONTEXT })),
        rawHead(`/agents/${agent.id}/folder`, ['notes.md']),
        rawHead(`/projects/${defaultProject.id}/context-folder`, ['context-only.md', 'report.md']),
      ],
    })
    const context = { kind: 'project', projectId: defaultProject.id } as const
    const cardsAfter = (text: string) => {
      const next = screen.getByText(text).closest('p')!.nextElementSibling
      return next?.matches('[data-md-file-cards-strip]') ? [...next.querySelectorAll('[data-md-file-card]')] : []
    }
    // The bare name's card is the context folder's file it opens; the own path's card is the own folder's missing file.
    await waitFor(() => expect(cardsAfter('ContextByName').map((card) => card.getAttribute('data-md-file-card'))).toEqual([`${CONTEXT}/context-only.md`]))
    expect(within(cardsAfter('ContextByName')[0] as HTMLElement).getAllByRole('link')[0]).toHaveAttribute('href', contextFolderRawURL(context, 'context-only.md'))
    await waitFor(() => expect(cardsAfter('Pinned').map((card) => card.getAttribute('data-md-file-card-state'))).toEqual(['missing']))
    expect(cardsAfter('Pinned')[0]).toHaveAttribute('data-md-file-card', 'context-only.md')
    // The same file named both ways keeps one card.
    await waitFor(() => expect(container.querySelectorAll('[data-md-file-card="notes.md"]')).toHaveLength(1))
    await waitFor(() => expect(container.querySelectorAll(`[data-md-file-card="${CONTEXT}/report.md"]`)).toHaveLength(1))
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    expect(container.querySelectorAll('[data-md-file-card="notes.md"]')).toHaveLength(1)
    expect(container.querySelectorAll(`[data-md-file-card="${CONTEXT}/report.md"]`)).toHaveLength(1)
    expect(container.querySelectorAll('[data-md-file-card="report.md"]')).toHaveLength(0)
  })

  it('opens the reported link: a Chinese file name in the project context folder, by absolute path, file:// URL and bare name', async () => {
    const agent = makeAgent({ name: 'manager', projectId: defaultProject.id })
    const name = 'cn-单独部署-前端改动清单.md' // check-english: zh (the file name of the reported reply; Agents name notes in Chinese)
    const run = makeRun()
    const reply = [
      `Full text: [${name}](<${CONTEXT}/${name}>)`,
      '',
      `As a URL: [file](${encodeURI(`file://${CONTEXT}/${name}`)}) · by name: \`${name}\` · [named](${name})`,
    ].join('\n')
    await renderChat({
      agent,
      messages: [makeMessage({ text: 'Where is it?', run }), makeMessage({ role: 'assistant', text: reply, run })],
      handlers: [
        http.get(apiUrl(`/agents/${agent.id}/local-directories`), () =>
          HttpResponse.json({ revision: 0, directories: [], projectId: defaultProject.id, inherited: [] }),
        ),
        http.get(apiUrl(`/projects/${defaultProject.id}/context-folder`), () => HttpResponse.json({ path: CONTEXT, realPath: CONTEXT })),
        rawHead(`/projects/${defaultProject.id}/context-folder`, [name]),
      ],
    })
    const href = contextFolderRawURL({ kind: 'project', projectId: defaultProject.id }, name)
    for (const text of [name, 'file', 'named']) {
      const links = await screen.findAllByRole('link', { name: text })
      for (const link of links) expect(link, text).toHaveAttribute('href', href)
    }
  })

  it("opens files of the Agent's working folder: a bare name where its CLI works first, then its own folder, the context folder and the local directories", async () => {
    const name = 'CN站-Roadmap.md' // check-english: zh (the file name of the reported reply)
    const agent = makeAgent({ name: 'manager', projectId: defaultProject.id, workingDirectory: WORK })
    const own = `/var/work/agents/${agent.id}/workspace`
    const run = makeRun()
    const reply = [
      `The notes are in [${name}](${WORK}/${name}); as a URL [file](${encodeURI(`file://${WORK}/${name}`)})`,
      '',
      `只写文件名：${name}；`, // check-english: zh (the name in Chinese prose, as the Agent wrote it)
      '',
      `By name: \`${name}\` · [Named](${name}) · [Same](same.md) · [Notes](notes.md) · [Report](report.md) · [Local](local-only.md)`,
      '',
      `Nested: [Plan](<${WORK}/docs/plan.md>) · beside it: [Sibling](<${PARENT}/other/a.md>) · own by path: [Pinned](${own}/same.md)`,
      '',
      `Missing: [Gone](gone.md) · [Gone by path](${WORK}/gone.md) · Outside: [Up](<${WORK}/../../../secret.md>) · [Hosts](/etc/hosts)`,
      '',
      '![Shot](shot.png)',
      '',
      `![Own](${own}/own.png)`,
    ].join('\n')
    const imageFetches: string[] = []
    await renderChat({
      agent,
      messages: [makeMessage({ text: 'Where is it?', run }), makeMessage({ role: 'assistant', text: reply, run })],
      handlers: [
        http.get(apiUrl(`/agents/${agent.id}/folder`), () => HttpResponse.json({ path: own, realPath: own })),
        http.get(apiUrl(`/agents/${agent.id}/working-folder`), () => HttpResponse.json({ path: WORK, realPath: WORK })),
        http.get(apiUrl(`/agents/${agent.id}/local-directories`), () =>
          HttpResponse.json({
            revision: 0,
            directories: [],
            projectId: defaultProject.id,
            inherited: [
              { path: PARENT, note: '', status: 'ok' },
              { path: LOCAL, note: '', status: 'ok' },
            ],
          }),
        ),
        http.get(apiUrl(`/projects/${defaultProject.id}/context-folder`), () => HttpResponse.json({ path: CONTEXT, realPath: CONTEXT })),
        rawHead(`/agents/${agent.id}/working-folder`, [name, '-Roadmap.md', 'same.md', 'docs/plan.md', 'shot.png', 'own.png']),
        rawHead(`/agents/${agent.id}/folder`, ['same.md', 'notes.md', 'shot.png', 'own.png']),
        rawHead(`/projects/${defaultProject.id}/context-folder`, ['notes.md', 'report.md']),
        rawHead(`/projects/${defaultProject.id}/local-directories`, [`${LOCAL.slice(1)}/local-only.md`, `${PARENT.slice(1)}/other/a.md`]),
        http.get(apiUrl('/agents/:agentId/:folder/content'), ({ request, params }) => {
          imageFetches.push(`${String(params.folder)}:${new URL(request.url).searchParams.get('path')}`)
          return new HttpResponse(PNG_BYTES, { headers: { 'Content-Type': 'application/octet-stream' } })
        }),
      ],
    })

    const context = { kind: 'project', projectId: defaultProject.id } as const
    for (const [text, href] of [
      [name, agentWorkingFolderRawURL(agent.id, name)],
      ['file', agentWorkingFolderRawURL(agent.id, name)],
      ['Named', agentWorkingFolderRawURL(agent.id, name)],
      ['Same', agentWorkingFolderRawURL(agent.id, 'same.md')],
      ['Notes', agentFolderRawURL(agent.id, 'notes.md')],
      ['Report', contextFolderRawURL(context, 'report.md')],
      ['Local', projectLocalDirectoryRawURL(defaultProject.id, `${LOCAL}/local-only.md`)],
      ['Plan', agentWorkingFolderRawURL(agent.id, 'docs/plan.md')],
      ['Sibling', projectLocalDirectoryRawURL(defaultProject.id, `${PARENT}/other/a.md`)],
      ['Pinned', agentFolderRawURL(agent.id, 'same.md')],
    ] as const) {
      const links = await screen.findAllByRole('link', { name: text })
      for (const link of links) expect(link, text).toHaveAttribute('href', href)
    }
    // The whole name in prose opens it, never a file named by its ASCII tail.
    expect(document.querySelector(`a[href="${agentWorkingFolderRawURL(agent.id, '-Roadmap.md')}"]`)).toBeNull()
    for (const text of ['Gone', 'Gone by path']) {
      await waitFor(() => expect(screen.getByText(text).closest('[title]'), text).toHaveAttribute('title', MISSING))
    }
    for (const text of ['Up', 'Hosts']) {
      expect(screen.queryByRole('link', { name: text }), text).toBeNull()
      expect(screen.getByText(text).closest('[title]'), text).toHaveAttribute('title', OUTSIDE)
    }
    // A picture by name loads from where the CLI works too; one named by the Agent folder's own path loads from there.
    await waitFor(() => expect(imageFetches).toContain('working-folder:shot.png'))
    await waitFor(() => expect(imageFetches).toContain('folder:own.png'))
    expect(imageFetches).not.toContain('folder:shot.png')
    expect(imageFetches).not.toContain('working-folder:own.png')
  })

  it('opens a name that starts with Chinese whole in text, and the name after the Chinese prose only when the whole one is not a file', async () => {
    const agent = makeAgent({ name: 'manager', projectId: defaultProject.id, workingDirectory: WORK })
    const own = `/var/work/agents/${agent.id}/workspace`
    const run = makeRun()
    const led = '站点Roadmap.md' // check-english: zh (the file names verify reported)
    const chinese = '路线图.md' // check-english: zh (the file names verify reported)
    const reply = [
      `对照文件：${led}；${chinese}。`, // check-english: zh (the reply verify wrote)
      '',
      '好的，我写了pelican.html，打开 pelican.html 看看。', // check-english: zh (Chinese prose right before an ASCII name)
    ].join('\n')
    const { container } = await renderChat({
      agent,
      messages: [makeMessage({ text: 'Where is it?', run }), makeMessage({ role: 'assistant', text: reply, run })],
      handlers: [
        http.get(apiUrl(`/agents/${agent.id}/folder`), () => HttpResponse.json({ path: own, realPath: own })),
        http.get(apiUrl(`/agents/${agent.id}/working-folder`), () => HttpResponse.json({ path: WORK, realPath: WORK })),
        http.get(apiUrl(`/agents/${agent.id}/local-directories`), () =>
          HttpResponse.json({ revision: 0, directories: [], projectId: defaultProject.id, inherited: [] }),
        ),
        http.get(apiUrl(`/projects/${defaultProject.id}/context-folder`), () => HttpResponse.json({ path: CONTEXT, realPath: CONTEXT })),
        rawHead(`/agents/${agent.id}/working-folder`, [led, 'Roadmap.md', chinese, 'pelican.html']),
      ],
    })
    expect(await screen.findByRole('link', { name: led })).toHaveAttribute('href', agentWorkingFolderRawURL(agent.id, led))
    expect(await screen.findByRole('link', { name: chinese })).toHaveAttribute('href', agentWorkingFolderRawURL(agent.id, chinese))
    // The prose stays text; the name after it opens.
    await waitFor(() => expect(screen.getAllByRole('link', { name: 'pelican.html' })).toHaveLength(2))
    for (const link of screen.getAllByRole('link', { name: 'pelican.html' })) {
      expect(link).toHaveAttribute('href', agentWorkingFolderRawURL(agent.id, 'pelican.html'))
    }
    expect(screen.getAllByRole('link', { name: 'pelican.html' })[0]!.closest('p')).toHaveTextContent('好的，我写了pelican.html，打开 pelican.html 看看。') // check-english: zh (the prose around the links)
    expect(container.querySelector(`a[href="${agentWorkingFolderRawURL(agent.id, 'Roadmap.md')}"]`)).toBeNull()
    // Cards: the files the links open, none for the shorter reading of a name that is a file itself.
    await waitFor(() =>
      expect([...container.querySelectorAll('[data-md-file-card]')].map((card) => card.getAttribute('data-md-file-card')).sort()).toEqual(
        [`${WORK}/${chinese}`, `${WORK}/${led}`, `${WORK}/pelican.html`].sort(),
      ),
    )
  })

  it('gives a Chinese-led name and the shorter name written on its own their own cards, in either order', async () => {
    const led = '站点Roadmap.md' // check-english: zh (the file names verify reported)
    for (const line of [`附件清单：${led}；Roadmap.md。`, `附件清单：Roadmap.md；${led}。`]) { // check-english: zh (the reply verify wrote)
      const agent = makeAgent({ name: 'manager', projectId: defaultProject.id, workingDirectory: WORK })
      const own = `/var/work/agents/${agent.id}/workspace`
      const run = makeRun()
      const { container, unmount } = await renderChat({
        agent,
        messages: [makeMessage({ text: 'Where is it?', run }), makeMessage({ role: 'assistant', text: line, run })],
        handlers: [
          http.get(apiUrl(`/agents/${agent.id}/folder`), () => HttpResponse.json({ path: own, realPath: own })),
          http.get(apiUrl(`/agents/${agent.id}/working-folder`), () => HttpResponse.json({ path: WORK, realPath: WORK })),
          http.get(apiUrl(`/agents/${agent.id}/local-directories`), () =>
            HttpResponse.json({ revision: 0, directories: [], projectId: defaultProject.id, inherited: [] }),
          ),
          http.get(apiUrl(`/projects/${defaultProject.id}/context-folder`), () => HttpResponse.json({ path: CONTEXT, realPath: CONTEXT })),
          rawHead(`/agents/${agent.id}/working-folder`, [led, 'Roadmap.md']),
        ],
      })
      expect(await screen.findByRole('link', { name: led }), line).toHaveAttribute('href', agentWorkingFolderRawURL(agent.id, led))
      expect(await screen.findByRole('link', { name: 'Roadmap.md' }), line).toHaveAttribute('href', agentWorkingFolderRawURL(agent.id, 'Roadmap.md'))
      await waitFor(() =>
        expect([...container.querySelectorAll('[data-md-file-card]')].map((card) => card.getAttribute('data-md-file-card')).sort(), line).toEqual(
          [`${WORK}/Roadmap.md`, `${WORK}/${led}`].sort(),
        ),
      )
      unmount()
    }
  })

  it("opens a working folder inside the Agent's own folder as the working folder, by path and by name alike, with one card per file", async () => {
    const agent = makeAgent({ name: 'manager', projectId: defaultProject.id })
    const own = `/var/work/agents/${agent.id}/workspace`
    const inner = `${own}/cn-site`
    const named = { ...agent, workingDirectory: inner }
    const run = makeRun()
    const reply = [`[ByPath](${inner}/nested.md)`, '', '[ByName](nested.md)', '', `Text: ${inner}/nested.md and nested.md`].join('\n')
    const { container } = await renderChat({
      agent: named,
      messages: [makeMessage({ text: 'Where is it?', run }), makeMessage({ role: 'assistant', text: reply, run })],
      handlers: [
        http.get(apiUrl(`/agents/${agent.id}/folder`), () => HttpResponse.json({ path: own, realPath: own })),
        http.get(apiUrl(`/agents/${agent.id}/working-folder`), () => HttpResponse.json({ path: inner, realPath: inner })),
        http.get(apiUrl(`/agents/${agent.id}/local-directories`), () =>
          HttpResponse.json({ revision: 0, directories: [], projectId: defaultProject.id, inherited: [] }),
        ),
        http.get(apiUrl(`/projects/${defaultProject.id}/context-folder`), () => HttpResponse.json({ path: CONTEXT, realPath: CONTEXT })),
        rawHead(`/agents/${agent.id}/working-folder`, ['nested.md']),
        rawHead(`/agents/${agent.id}/folder`, ['cn-site/nested.md']),
      ],
    })
    const href = agentWorkingFolderRawURL(agent.id, 'nested.md')
    expect(await screen.findByRole('link', { name: 'ByPath' })).toHaveAttribute('href', href)
    expect(await screen.findByRole('link', { name: 'ByName' })).toHaveAttribute('href', href)
    for (const link of await screen.findAllByRole('link', { name: `${inner}/nested.md` })) expect(link).toHaveAttribute('href', href)
    await waitFor(() => expect(container.querySelectorAll(`[data-md-file-card="${inner}/nested.md"]`)).toHaveLength(1))
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    expect(container.querySelectorAll('[data-md-file-card]')).toHaveLength(1)
    expect(container.querySelector(`a[href="${agentFolderRawURL(agent.id, 'cn-site/nested.md')}"]`)).toBeNull()
  })

  it('never asks for a working folder of an Agent without one, and its bare names keep their order', async () => {
    const agent = makeAgent({ name: 'manager', projectId: defaultProject.id })
    const own = `/var/work/agents/${agent.id}/workspace`
    const run = makeRun()
    const asked: string[] = []
    await renderChat({
      agent,
      messages: [makeMessage({ text: 'Where is it?', run }), makeMessage({ role: 'assistant', text: '[Notes](notes.md) · [Report](report.md)', run })],
      handlers: [
        http.get(apiUrl(`/agents/${agent.id}/folder`), () => HttpResponse.json({ path: own, realPath: own })),
        http.get(apiUrl(`/agents/${agent.id}/working-folder`), ({ request }) => {
          asked.push(request.url)
          return new HttpResponse(null, { status: 404 })
        }),
        http.get(apiUrl(`/agents/${agent.id}/local-directories`), () =>
          HttpResponse.json({ revision: 0, directories: [], projectId: defaultProject.id, inherited: [] }),
        ),
        http.get(apiUrl(`/projects/${defaultProject.id}/context-folder`), () => HttpResponse.json({ path: CONTEXT, realPath: CONTEXT })),
        rawHead(`/agents/${agent.id}/folder`, ['notes.md']),
        rawHead(`/projects/${defaultProject.id}/context-folder`, ['notes.md', 'report.md']),
      ],
    })
    expect(await screen.findByRole('link', { name: 'Notes' })).toHaveAttribute('href', agentFolderRawURL(agent.id, 'notes.md'))
    expect(await screen.findByRole('link', { name: 'Report' })).toHaveAttribute(
      'href',
      contextFolderRawURL({ kind: 'project', projectId: defaultProject.id }, 'report.md'),
    )
    expect(asked).toEqual([])
  })

  it("opens a step reply's files in its Agent's working folder by absolute path only: a bare name keeps the workspace first", async () => {
    const detail = { ...makeTaskDetail(defaultProject.id, defaultProject.name), workspace: makeTaskWorkspace() }
    const workspace = detail.workspace.path
    const base = detail.nodes[1].agentId
    const instance = `/work/tasks/${taskId}/instances/${detail.nodes[1].runtimeId}/workspace`
    server.use(
      ...baseHandlers([]),
      http.get(projectsUrl, () => HttpResponse.json({ projects: [defaultProject] })),
      http.get(apiUrl(`/tasks/${taskId}`), () => HttpResponse.json(detail)),
      http.get(apiUrl(`/tasks/${taskId}/nodes/:node/message-capability`), ({ params }) =>
        HttpResponse.json({ taskId, nodeRunId: String(params.node), agentId: base, runtimeId: detail.nodes[1].runtimeId, canSend: false, reason: 'Blocked', handlingHint: '' }),
      ),
      http.get(apiUrl(`/agents/${base}`), () => HttpResponse.json(makeAgent({ id: base, projectId: defaultProject.id, workingDirectory: WORK }))),
      http.get(apiUrl(`/agents/${base}/working-folder`), () => HttpResponse.json({ path: WORK, realPath: WORK })),
      http.get(apiUrl(`/tasks/${taskId}/nodes/:node/folder`), () => HttpResponse.json({ path: instance, realPath: instance })),
      http.get(apiUrl(`/tasks/${taskId}/nodes/:node/workspace`), () => HttpResponse.json({ path: workspace, realPath: workspace })),
      rawHead(`/tasks/${taskId}/nodes/${nodeId}/workspace`, ['same.md']),
      rawHead(`/agents/${base}/working-folder`, ['same.md', 'main-only.md']),
      http.get(apiUrl(`/tasks/${taskId}/nodes/:node/messages`), ({ params }) => {
        const node = String(params.node)
        const text = node === nodeId
          ? `[ByName](same.md) · [Main](${WORK}/main-only.md) · [OnlyThere](main-only.md)`
          : 'Earlier reply'
        return HttpResponse.json({ messages: [makeTaskMessage(node, text)], nextCursor: null })
      }),
    )
    renderRoutes(routes, `${tasksPath(defaultProject.name)}/${taskId}`)

    expect(await screen.findByRole('link', { name: 'ByName' })).toHaveAttribute('href', taskNodeWorkspaceRawURL(taskId, nodeId, 'same.md'))
    expect(await screen.findByRole('link', { name: 'Main' })).toHaveAttribute('href', agentWorkingFolderRawURL(base, 'main-only.md'))
    await waitFor(() => expect(screen.getByText('OnlyThere').closest('[title]')).toHaveAttribute('title', MISSING))
  })

  it('opens a step reply\'s files in its task workspace (a bare name there first), its own folder and the project context folder', async () => {
    const detail = { ...makeTaskDetail(defaultProject.id, defaultProject.name), workspace: makeTaskWorkspace() }
    const workspace = detail.workspace.path
    const instance = `/work/tasks/${taskId}/instances/${detail.nodes[1].runtimeId}/workspace`
    server.use(
      ...baseHandlers([]),
      http.get(projectsUrl, () => HttpResponse.json({ projects: [defaultProject] })),
      http.get(apiUrl(`/tasks/${taskId}`), () => HttpResponse.json(detail)),
      http.get(apiUrl(`/tasks/${taskId}/nodes/:node/message-capability`), ({ params }) =>
        HttpResponse.json({ taskId, nodeRunId: String(params.node), agentId: detail.nodes[1].agentId, runtimeId: detail.nodes[1].runtimeId, canSend: false, reason: 'Blocked', handlingHint: '' }),
      ),
      http.get(apiUrl(`/tasks/${taskId}/nodes/:node/folder`), () => HttpResponse.json({ path: instance, realPath: instance })),
      http.get(apiUrl(`/tasks/${taskId}/nodes/:node/workspace`), () => HttpResponse.json({ path: workspace, realPath: workspace })),
      http.get(apiUrl(`/projects/${defaultProject.id}/context-folder`), () => HttpResponse.json({ path: CONTEXT, realPath: CONTEXT })),
      rawHead(`/tasks/${taskId}/nodes/${nodeId}/workspace`, ['AGENTS.md', 'web/app.ts', 'web/index.html', 'same.md']),
      rawHead(`/tasks/${taskId}/nodes/${nodeId}/folder`, ['AGENTS.md', 'notes.md', 'same.md']),
      rawHead(`/projects/${defaultProject.id}/context-folder`, ['report.md']),
      http.get(apiUrl(`/tasks/${taskId}/nodes/:node/messages`), ({ params }) => {
        const node = String(params.node)
        const text = node === nodeId
          ? [
              `See \`AGENTS.md\`, \`web/app.ts\`, [Notes](notes.md), [Report](report.md), [Page](<${workspace}/web/index.html>), [Escape](<${workspace}/../../secret.md>), [Pinned](${instance}/report.md) and [Pinned agents](${instance}/AGENTS.md).`,
              '',
              '[ByName](same.md)',
              '',
              `[Fixed](${instance}/same.md)`,
            ].join('\n')
          : 'Earlier reply'
        return HttpResponse.json({ messages: [makeTaskMessage(node, text)], nextCursor: null })
      }),
    )
    renderRoutes(routes, `${tasksPath(defaultProject.name)}/${taskId}`)

    for (const [name, href] of [
      ['AGENTS.md', taskNodeWorkspaceRawURL(taskId, nodeId, 'AGENTS.md')],
      ['web/app.ts', taskNodeWorkspaceRawURL(taskId, nodeId, 'web/app.ts')],
      ['Notes', taskNodeFolderRawURL(taskId, nodeId, 'notes.md')],
      ['Report', contextFolderRawURL({ kind: 'project', projectId: defaultProject.id }, 'report.md')],
      ['Page', taskNodeWorkspaceRawURL(taskId, nodeId, 'web/index.html')],
    ] as const) {
      const link = await screen.findByRole('link', { name })
      expect(link, name).toHaveAttribute('href', href)
    }
    expect(screen.queryByRole('link', { name: 'Escape' })).toBeNull()
    expect(screen.getByText('Escape').closest('[title]')).toHaveAttribute('title', OUTSIDE)
    // The instance folder named explicitly: its own file opens there (not the workspace's), and one it lacks is missing.
    expect(await screen.findByRole('link', { name: 'Pinned agents' })).toHaveAttribute('href', taskNodeFolderRawURL(taskId, nodeId, 'AGENTS.md'))
    await waitFor(() => expect(screen.getByText('Pinned').closest('[title]')).toHaveAttribute('title', MISSING))
    expect(screen.queryByRole('link', { name: 'Pinned' })).toBeNull()
    // Each mention's card opens the file its link opens: the bare name the workspace's copy, the instance path the instance's.
    const cardLink = (text: string) => {
      const strip = screen.getByText(text).closest('p')!.nextElementSibling as HTMLElement
      return within(strip).getAllByRole('link')[0]
    }
    expect(await screen.findByRole('link', { name: 'ByName' })).toHaveAttribute('href', taskNodeWorkspaceRawURL(taskId, nodeId, 'same.md'))
    expect(await screen.findByRole('link', { name: 'Fixed' })).toHaveAttribute('href', taskNodeFolderRawURL(taskId, nodeId, 'same.md'))
    await waitFor(() => expect(cardLink('ByName')).toHaveAttribute('href', taskNodeWorkspaceRawURL(taskId, nodeId, 'same.md')))
    await waitFor(() => expect(cardLink('Fixed')).toHaveAttribute('href', taskNodeFolderRawURL(taskId, nodeId, 'same.md')))
  })
})
