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
  extension: { connected: true, version: '0.1.0', bundledVersion: '0.1.0', chrome: '158.0.8127.107', connectedAt: '2026-12-02T03:00:00Z', source: 'folder' },
  storeUrl: null,
  nativeHost: { installed: false, browsers: [] },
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
    http.post(apiUrl('/browser/pairing-codes'), () => {
      calls.push('code')
      return HttpResponse.json({ code: calls.filter((c) => c === 'code').length === 1 ? 'K7QM-2XDA' : 'HR4T-9WPC', server: 'http://127.0.0.1:53157', expiresAt: '2026-12-02T06:30:00Z' }, { status: 201 })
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
    expect(within(extension).getByText('This computer, development copy')).toBeInTheDocument()
    const install = region('Install')
    // Not in the store yet: the development copy is the way for now.
    expect(within(install).getByText(/not in the Chrome Web Store yet/)).toBeInTheDocument()
    expect(within(install).queryByRole('link', { name: 'Open the Chrome Web Store' })).toBeNull()
    expect(within(install).getByText(/Loop Now did not tell Chrome where it is/)).toBeInTheDocument()
    expect(within(install).getByText('For development')).toBeInTheDocument()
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
    browserApi({ ...connected, extension: { connected: false, version: null, bundledVersion: '0.1.0', chrome: null, connectedAt: null, source: null }, tabs: [] })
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
    const install = await screen.findByRole('region', { name: 'Install' })
    await user.click(within(install).getByText('For development'))
    await user.click(await within(install).findByRole('button', { name: /Show in/ }))
    await waitFor(() => expect(calls).toEqual(['reveal']))
  })

  it('from the Chrome Web Store: a link to the listing, connected by itself, and no reload asked for another version', async () => {
    browserApi({
      ...connected,
      extension: { ...connected.extension, version: '0.3.1', bundledVersion: '0.3.0', source: 'nativeHost' },
      storeUrl: 'https://chromewebstore.google.com/detail/abcdefghijklmnopabcdefghijklmnop',
      nativeHost: { installed: true, browsers: ['Google Chrome', 'Microsoft Edge'] },
    })
    await open()
    const extension = await screen.findByRole('region', { name: 'Chrome extension' })
    expect(within(extension).getByText('This computer, found by itself')).toBeInTheDocument()
    expect(within(extension).getByText('0.3.1')).toBeInTheDocument()
    expect(within(extension).queryByText('Needs a reload')).toBeNull()
    const install = region('Install')
    const link = within(install).getByRole('link', { name: 'Open the Chrome Web Store' })
    expect(link).toHaveAttribute('href', 'https://chromewebstore.google.com/detail/abcdefghijklmnopabcdefghijklmnop')
    expect(link).toHaveAttribute('target', '_blank')
    expect(within(install).getByText(/Loop Now told Google Chrome, Microsoft Edge where it is/)).toBeInTheDocument()
    expect(within(install).getByText(/Not connecting by itself/)).toBeInTheDocument()
  })

  it('gets a pairing code with the address to enter in the extension, and a new one on request', async () => {
    const calls = browserApi({ ...connected, extension: { ...connected.extension, connected: false, version: null, source: null } })
    const { user } = await open()
    const install = await screen.findByRole('region', { name: 'Install' })
    await user.click(within(install).getByRole('button', { name: 'Get a code' }))
    expect(await within(install).findByText('K7QM-2XDA')).toBeInTheDocument()
    expect(within(install).getByText('http://127.0.0.1:53157')).toBeInTheDocument()
    expect(within(install).getByText(/Works once, until/)).toBeInTheDocument()
    await user.click(within(install).getByRole('button', { name: 'Get a new code' }))
    expect(await within(install).findByText('HR4T-9WPC')).toBeInTheDocument()
    expect(calls).toEqual(['code', 'code'])
  })

  it('at the remote door it says codes are made on the computer itself', async () => {
    context.door = 'remote'
    onTestFinished(() => {
      context.door = 'local'
    })
    browserApi(connected)
    await open()
    const install = await screen.findByRole('region', { name: 'Install' })
    expect(await within(install).findByText(/Codes are made only on the computer Loop Now runs on/)).toBeInTheDocument()
    expect(within(install).queryByRole('button', { name: 'Get a code' })).toBeNull()
  })

  it('Stop all the extension did not confirm says what to do, with the reason from the server, and reads the tabs again at once', async () => {
    browserApi(connected)
    const reason = 'this older version (before 0.3.1) sends it only once its tabs stop changing for a moment'
    // The extension closed one of the tabs but did not confirm: the next read of the tabs has the other one only.
    let stopped = false
    server.use(
      http.get(apiUrl('/browser'), () => HttpResponse.json(stopped ? { ...connected, tabs: connected.tabs.slice(0, 1) } : connected)),
      http.post(apiUrl('/browser/stop'), () => {
        stopped = true
        return HttpResponse.json(errorBody('browser_stop_unconfirmed', reason), { status: 502 })
      }),
    )
    const { user } = await open()
    const tabs = await screen.findByRole('region', { name: 'Open tabs · 2' })
    await user.click(within(tabs).getByRole('button', { name: 'Stop all' }))
    expect(await within(tabs).findByRole('alert')).toHaveTextContent(
      `Chrome didn't confirm that everything stopped. Click Stop all again, or close the Loop Now tab group in Chrome: ${reason}`,
    )
    // Read again at once, not at the next refresh 3 s later.
    const after = await screen.findByRole('region', { name: 'Open tabs · 1' }, { timeout: 1500 })
    expect(within(after).queryByText('Console')).toBeNull()
    expect(within(after).getByRole('alert')).toBeInTheDocument()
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
