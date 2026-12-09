import { act, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import { routes } from '@/app/routes'
import { agentFolderRawURL, contextFolderRawURL, projectLocalDirectoryRawURL, taskNodeFolderRawURL, taskNodeWorkspaceRawURL } from '@/api/folders'
import { tasksPath } from '@/api/tasks'
import { apiUrl, defaultProject, makeAgent, makeMessage, makeRun, projectsUrl } from '@/test/api'
import { renderChat } from '@/test/chat'
import { renderRoutes } from '@/test/render'
import { server } from '@/test/server'
import { baseHandlers } from '@/test/shell'
import { makeTaskDetail, makeTaskMessage, makeTaskWorkspace, nodeId, taskId } from '@/test/tasks'

const CONTEXT = `/Users/me/Library/Application Support/Loop Now/default/context/projects/${defaultProject.id}`
const LOCAL = '/Users/me/projects/site'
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
