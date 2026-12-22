import { act, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import { agentPath } from '@/lib/scope'
import { apiUrl, defaultProject, makeAgent, makeMessage, makeProject, makeRun, projectsUrl, toListItem } from '@/test/api'
import type { Schemas } from '@/api/client'
import { renderChat } from '@/test/chat'
import { catalogHandlers, withClaudeCode } from '@/test/config'
import { runnerTab } from '@/test/model-picker'

const hello = makeProject({ id: '00000000-0000-7000-8000-00000000b001', name: 'hello-world', managerAgentId: '00000000-0000-7000-8000-00000000a002', agentCount: 1 })
const lead = makeAgent({ id: '00000000-0000-7000-8000-00000000a002', projectId: hello.id, isManager: true, name: 'lead' })
const folder = '/Users/alex/Loop Now/hello-world'
const pageUrl = apiUrl(`/projects/${hello.id}/local-directories/raw/Users/alex/Loop%20Now/hello-world/index.html`)

// The Guide's conversation after the first run: the person's message and the Guide's last reply, which ends with the line for the console.
function lastReply(text = 'Done: lead wrote the page at `~/Loop Now/hello-world/index.html`.\n\nYour first project works. Things to try next:', selection: Schemas['RunSelection'] | null = null) {
  const run = makeRun({ id: '00000000-0000-7000-8000-00000000c001', selection })
  return [
    makeMessage({ role: 'user', text: 'Set up my first project and run a hello world', run }),
    makeMessage({ role: 'assistant', text: `${text}\n\n<!-- loop-now:first-run-done project="hello-world" page="index.html" task="12" -->`, run }),
  ]
}

const handlers = [
  http.get(projectsUrl, () => HttpResponse.json({ projects: [defaultProject, hello] })),
  http.get(apiUrl(`/projects/${hello.id}/agents`), () => HttpResponse.json({ agents: [toListItem(lead)] })),
  http.get(apiUrl(`/projects/${hello.id}/local-directories`), () => HttpResponse.json({ revision: 1, directories: [{ path: folder, note: null, status: 'ok' }] })),
  http.get(pageUrl, () => new HttpResponse('<', { status: 206, headers: { 'content-type': 'text/html' } })),
]

describe("The Guide's last reply of the first run", () => {
  it('hides its line for the console, opens the page once, and puts the next steps under the reply', async () => {
    const { user } = await renderChat({ messages: lastReply(), handlers })

    // The page opens by itself, from the project's folder, sandboxed.
    const drawer = await screen.findByRole('dialog', { name: 'index.html' })
    expect(within(drawer).getByText('Task #12 · done')).toBeInTheDocument()
    expect(within(drawer).getByText(`${folder}/index.html`)).toBeInTheDocument()
    const frame = await within(drawer).findByTitle('Page index.html')
    expect(frame).toHaveAttribute('src', pageUrl)
    // The file panel's frame: sandboxed, and a link to another site asks first.
    expect(frame).toHaveAttribute('sandbox', 'allow-scripts allow-forms')
    act(() => {
      const data = { type: 'loop-now:leave', url: 'https://example.com/more' }
      window.dispatchEvent(new MessageEvent('message', { data, source: (frame as HTMLIFrameElement).contentWindow }))
    })
    expect(await screen.findByRole('alertdialog', { name: 'Open example.com?' })).toHaveTextContent('https://example.com/more')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(within(drawer).getByRole('link', { name: 'Open in a new tab' })).toHaveAttribute('href', pageUrl)
    await user.click(within(drawer).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    const log = screen.getByRole('log')
    expect(within(log).getByText(/Your first project works/)).toBeInTheDocument()
    expect(log).not.toHaveTextContent('loop-now:first-run-done')

    const next = screen.getByRole('region', { name: 'Next steps' })
    expect(within(next).getByRole('link', { name: /Talk to lead/ })).toHaveAttribute('href', `/p/hello-world/agents/${lead.id}/chat`)
    expect(within(next).getByRole('link', { name: /Turn on remote access/ })).toHaveAttribute('href', '/settings/devices')
    expect(within(next).getByRole('link', { name: /Get the Chrome extension/ })).toHaveAttribute('href', '/settings/browser')
    await user.click(within(next).getByRole('button', { name: /New Agent/ }))
    expect(await screen.findByRole('dialog', { name: 'New Agent' })).toBeInTheDocument()
    expect(JSON.parse(window.localStorage.getItem('loop-now.firstRun')!)).toMatchObject({ done: true, pageShown: '00000000-0000-7000-8000-00000000c001' })
  })

  it("New Agent starts on the AI coding tool and model the Guide ran on, not the first tool in the list", async () => {
    window.localStorage.setItem('loop-now.firstRun', JSON.stringify({ done: true, pageShown: '00000000-0000-7000-8000-00000000c001' }))
    const ranOn = { runtime: 'claude-code', provider: 'claude-code', modelId: 'sonnet', thinkingLevel: null } as const
    const { user } = await renderChat({ messages: lastReply(undefined, ranOn), handlers: [http.get(apiUrl('/model-providers'), () => HttpResponse.json(withClaudeCode)), ...catalogHandlers, ...handlers] })
    const next = await screen.findByRole('region', { name: 'Next steps' })
    await user.click(within(next).getByRole('button', { name: /New Agent/ }))
    const dialog = await screen.findByRole('dialog', { name: 'New Agent' })
    await waitFor(async () => expect(await runnerTab(dialog, 'Claude Code')).toHaveAttribute('aria-selected', 'true'))
    expect(await within(dialog).findByRole('treeitem', { name: /Claude Sonnet \(latest\)/ })).toHaveAttribute('aria-selected', 'true')
  })

  it('does not open the page by itself a second time; its button opens it again', async () => {
    window.localStorage.setItem('loop-now.firstRun', JSON.stringify({ done: true, pageShown: '00000000-0000-7000-8000-00000000c001' }))
    const { user } = await renderChat({ messages: lastReply(), handlers })
    const next = await screen.findByRole('region', { name: 'Next steps' })
    expect(screen.queryByRole('dialog')).toBeNull()
    await user.click(within(next).getByRole('button', { name: 'Open index.html' }))
    expect(await screen.findByRole('dialog', { name: 'index.html' })).toBeInTheDocument()
  })

  it('says so when the project folder was moved away', async () => {
    const moved = http.get(apiUrl(`/projects/${hello.id}/local-directories`), () =>
      HttpResponse.json({ revision: 1, directories: [{ path: folder, note: null, status: 'missing' }] }),
    )
    await renderChat({ messages: lastReply(), handlers: [moved, ...handlers] })
    const drawer = await screen.findByRole('dialog', { name: 'index.html' })
    expect(await within(drawer).findByRole('alert')).toHaveTextContent('This page cannot be found')
    expect(within(drawer).queryByTitle('Page index.html')).toBeNull()
  })

  it('opens a page in a Windows folder', async () => {
    const windowsFolder = 'C:\\Users\\alex\\Loop Now\\hello-world'
    const windowsUrl = apiUrl(`/projects/${hello.id}/local-directories/raw/C%3A/Users/alex/Loop%20Now/hello-world/index.html`)
    const onWindows = [
      http.get(apiUrl(`/projects/${hello.id}/local-directories`), () => HttpResponse.json({ revision: 1, directories: [{ path: windowsFolder, note: null, status: 'ok' }] })),
      http.get(windowsUrl, () => new HttpResponse('<', { status: 206, headers: { 'content-type': 'text/html' } })),
    ]
    await renderChat({ messages: lastReply(), handlers: [...onWindows, ...handlers] })
    const drawer = await screen.findByRole('dialog', { name: 'index.html' })
    expect(within(drawer).getByText(`${windowsFolder}\\index.html`)).toBeInTheDocument()
    expect(await within(drawer).findByTitle('Page index.html')).toHaveAttribute('src', windowsUrl)
  })

  it("goes to the Manager's conversation while the project's Agents are still being read", async () => {
    window.localStorage.setItem('loop-now.firstRun', JSON.stringify({ done: true, pageShown: '00000000-0000-7000-8000-00000000c001' }))
    let release = () => {}
    const read = new Promise<void>((resolve) => (release = resolve))
    const slowAgents = http.get(apiUrl(`/projects/${hello.id}/agents`), async () => {
      await read
      return HttpResponse.json({ agents: [toListItem(lead)] })
    })
    await renderChat({ messages: lastReply(), handlers: [slowAgents, ...handlers] })
    const next = await screen.findByRole('region', { name: 'Next steps' })
    // The project names its Manager, so the button goes there before the Agent list (and the Manager's name) arrives.
    await waitFor(() => expect(within(next).getByRole('link', { name: /Talk to the Manager/ })).toHaveAttribute('href', `/p/hello-world/agents/${lead.id}/chat`))
    release()
    await waitFor(() => expect(within(next).getByRole('link', { name: /Talk to lead/ })).toHaveAttribute('href', `/p/hello-world/agents/${lead.id}/chat`))
  })

  it('waits for the projects before Talk to the Manager goes anywhere', async () => {
    window.localStorage.setItem('loop-now.firstRun', JSON.stringify({ done: true, pageShown: '00000000-0000-7000-8000-00000000c001' }))
    const guide = makeAgent({ id: '00000000-0000-7000-8000-00000000a009', scope: 'platform', projectId: null, name: 'Guide' })
    let release = () => {}
    const read = new Promise<void>((resolve) => (release = resolve))
    const slowProjects = http.get(projectsUrl, async () => {
      await read
      return HttpResponse.json({ projects: [defaultProject, hello] })
    })
    await renderChat({ agent: guide, path: agentPath({ kind: 'platform' }, guide.id, 'chat'), messages: lastReply(), handlers: [slowProjects, ...handlers] })
    const next = await screen.findByRole('region', { name: 'Next steps' })
    expect(within(next).queryByRole('link', { name: /Talk to/ })).toBeNull()
    expect(within(next).getByRole('button', { name: /Talk to the Manager/ })).toBeDisabled()
    release()
    await waitFor(() => expect(within(next).getByRole('link', { name: /Talk to lead/ })).toHaveAttribute('href', `/p/hello-world/agents/${lead.id}/chat`))
  })

  it('says so when the page is gone', async () => {
    await renderChat({ messages: lastReply(), handlers: [http.get(pageUrl, () => new HttpResponse(null, { status: 404 })), ...handlers] })
    const drawer = await screen.findByRole('dialog', { name: 'index.html' })
    expect(await within(drawer).findByRole('alert')).toHaveTextContent('This page cannot be found')
    expect(within(drawer).queryByTitle('Page index.html')).toBeNull()
  })
})
