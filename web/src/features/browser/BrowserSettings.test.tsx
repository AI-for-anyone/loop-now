import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it, onTestFinished } from 'vitest'
import type { Schemas } from '@/api/client'
import { routes } from '@/app/routes'
import { apiUrl, context, errorBody } from '@/test/api'
import { renderRoutes } from '@/test/render'
import { server } from '@/test/server'
import { baseHandlers } from '@/test/shell'

const connected: Schemas['BrowserState'] = {
  extension: { connected: true, version: '0.1.0', bundledVersion: '0.1.0', chrome: '158.0.8127.107', connectedAt: '2026-12-02T03:00:00Z' },
  folder: '/Users/me/Library/Application Support/Loop Now/default/browser-extension',
  agents: [
    { agentId: '01a234ee-0000-7000-8000-000000000001', projectId: null, name: 'publisher', runtime: 'claude-code' },
    { agentId: '01a234ee-0000-7000-8000-000000000002', projectId: null, name: 'verifier', runtime: 'codex' },
  ],
  tabs: [
    { tabId: 41, title: 'Creator studio', url: 'https://creator.example/publish', agentId: '01a234ee-0000-7000-8000-000000000001', agentName: 'publisher', taskId: null, taskNumber: null, openedAt: '2026-12-02T06:02:00Z', handedOver: false },
    { tabId: 42, title: 'Console', url: 'http://localhost:5198/', agentId: '01a234ee-0000-7000-8000-000000000002', agentName: 'verifier', taskId: '01a234ee-0000-7000-8000-0000000000aa', taskNumber: 81, openedAt: '2026-12-02T05:30:00Z', handedOver: false },
  ],
  siteGrants: [{ id: '01a234ee-0000-7000-8000-0000000000ff', agentId: '01a234ee-0000-7000-8000-000000000001', agentName: 'publisher', site: 'creator.example', createdAt: '2026-12-02T06:05:00Z' }],
}

function browserApi(initial: Schemas['BrowserState']) {
  const calls: string[] = []
  let state = initial
  server.use(
    http.get(apiUrl('/browser'), () => HttpResponse.json(state)),
    http.post(apiUrl('/browser/stop'), () => {
      calls.push('stop')
      state = { ...state, tabs: [] }
      return HttpResponse.json(state)
    }),
    http.delete(apiUrl('/browser/tabs/:tabId'), ({ params }) => {
      calls.push(`close ${String(params.tabId)}`)
      state = { ...state, tabs: state.tabs.filter((tab) => String(tab.tabId) !== String(params.tabId)) }
      return new HttpResponse(null, { status: 204 })
    }),
    http.post(apiUrl('/browser/tabs/:tabId/take-back'), ({ params }) => {
      calls.push(`take back ${String(params.tabId)}`)
      state = { ...state, tabs: state.tabs.filter((tab) => String(tab.tabId) !== String(params.tabId)) }
      return new HttpResponse(null, { status: 204 })
    }),
    http.delete(apiUrl('/browser/site-grants/:grantId'), ({ params }) => {
      calls.push(`revoke ${String(params.grantId)}`)
      state = { ...state, siteGrants: [] }
      return new HttpResponse(null, { status: 204 })
    }),
    http.post(apiUrl('/browser/extension-folder/reveal'), () => {
      calls.push('reveal')
      return new HttpResponse(null, { status: 204 })
    }),
    ...baseHandlers([]),
  )
  return calls
}

const open = async () => {
  const view = renderRoutes(routes, '/settings/browser')
  await screen.findByRole('heading', { level: 1, name: 'Global settings' })
  return { ...view, user: userEvent.setup() }
}

const region = (name: RegExp | string) => screen.getByRole('region', { name })

describe('Settings › Browser', () => {
  it('shows the connected extension, the install steps, the Agents that can use Chrome and their tabs', async () => {
    browserApi(connected)
    await open()
    const extension = await screen.findByRole('region', { name: 'Chrome extension' })
    expect(within(extension).getByText('Connected')).toBeInTheDocument()
    expect(within(extension).getByText('Google Chrome 158.0.8127.107')).toBeInTheDocument()
    expect(within(extension).getByText('This computer, 127.0.0.1 only')).toBeInTheDocument()
    const install = region('First install')
    expect(within(install).getByText('chrome://extensions')).toBeInTheDocument()
    expect(within(install).getByText(connected.folder!)).toBeInTheDocument()
    // Reveal needs this computer's own dialog support (the local door on a Mac); a plain browser test has none.
    expect(within(install).queryByRole('button', { name: /Show in/ })).toBeNull()
    const agents = region('Agents that can use the browser · 2')
    expect(within(agents).getByText('publisher')).toBeInTheDocument()
    expect(within(agents).getByText(/they can act as you there/)).toBeInTheDocument()
    const tabs = region('Open tabs · 2')
    expect(within(tabs).getByText('Creator studio')).toBeInTheDocument()
    expect(within(tabs).getByText('verifier · task #81')).toBeInTheDocument()
    expect(region('Allowed on these sites · 1')).toHaveTextContent('creator.example')
  })

  it('closes one tab, stops all, and revokes a site', async () => {
    const calls = browserApi(connected)
    const { user } = await open()
    const tabs = await screen.findByRole('region', { name: 'Open tabs · 2' })
    await user.click(within(tabs).getByRole('button', { name: 'Close tab: Creator studio' }))
    await waitFor(() => expect(calls).toEqual(['close 41']))
    await user.click(await screen.findByRole('button', { name: 'Stop all' }))
    await waitFor(() => expect(calls).toEqual(['close 41', 'stop']))
    expect(await screen.findByText('No Agent tabs are open.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Revoke publisher on creator.example' }))
    await waitFor(() => expect(calls).toContain('revoke 01a234ee-0000-7000-8000-0000000000ff'))
  })

  it('a tab the person handed over says so and is taken back, not closed', async () => {
    const mail: Schemas['BrowserTab'] = { tabId: 43, title: 'Inbox', url: 'https://mail.example/', agentId: '01a234ee-0000-7000-8000-000000000001', agentName: 'publisher', taskId: null, taskNumber: null, openedAt: '2026-12-02T06:10:00Z', handedOver: true }
    const calls = browserApi({ ...connected, tabs: [mail, ...connected.tabs] })
    const { user } = await open()
    const tabs = await screen.findByRole('region', { name: 'Open tabs · 3' })
    const row = within(tabs).getByText('Inbox').closest('tr')!
    expect(within(row).getByText('Handed over by you')).toBeInTheDocument()
    expect(within(row).queryByRole('button', { name: /Close tab/ })).toBeNull()
    expect(within(tabs).getAllByText('Handed over by you')).toHaveLength(1)
    await user.click(within(row).getByRole('button', { name: 'Take back tab: Inbox' }))
    await waitFor(() => expect(calls).toEqual(['take back 43']))
    expect(await screen.findByRole('region', { name: 'Open tabs · 2' })).toBeInTheDocument()
  })

  it('without the extension it says so and how to install; an older copy asks for a reload', async () => {
    browserApi({ ...connected, extension: { connected: false, version: null, bundledVersion: '0.1.0', chrome: null, connectedAt: null }, tabs: [] })
    await open()
    expect(await screen.findByText('Not connected')).toBeInTheDocument()
    expect(screen.getByText(/The extension is not connected: Chrome is closed/)).toBeInTheDocument()
    // An action waiting for an approval has no tab yet; Stop all still ends it.
    expect(screen.getByRole('button', { name: 'Stop all' })).toBeEnabled()
  })

  it('Stop all works with no tab open, for an action still waiting for its approval', async () => {
    const calls = browserApi({ ...connected, tabs: [] })
    const { user } = await open()
    expect(await screen.findByText('No Agent tabs are open.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Stop all' }))
    await waitFor(() => expect(calls).toEqual(['stop']))
  })

  it('an older extension in Chrome asks for a reload', async () => {
    browserApi({ ...connected, extension: { ...connected.extension, version: '0.0.9' } })
    await open()
    expect(await screen.findByText('Needs a reload')).toBeInTheDocument()
    expect(screen.getByText(/The extension in Chrome is 0.0.9; this Loop Now comes with 0.1.0/)).toBeInTheDocument()
  })

  it('on this computer the folder can be shown in the file manager', async () => {
    context.pathPicker = true
    onTestFinished(() => {
      context.pathPicker = false
    })
    const calls = browserApi(connected)
    const { user } = await open()
    const install = await screen.findByRole('region', { name: 'First install' })
    await user.click(await within(install).findByRole('button', { name: /Show in/ }))
    await waitFor(() => expect(calls).toEqual(['reveal']))
  })

  it('a refused close says why', async () => {
    browserApi(connected)
    server.use(http.delete(apiUrl('/browser/tabs/:tabId'), () => HttpResponse.json(errorBody('browser_not_connected', 'not connected'), { status: 409 })))
    const { user } = await open()
    const tabs = await screen.findByRole('region', { name: 'Open tabs · 2' })
    await user.click(within(tabs).getByRole('button', { name: 'Close tab: Console' }))
    expect(await within(tabs).findByRole('alert')).toHaveTextContent(/Chrome extension is not connected/)
  })
})
