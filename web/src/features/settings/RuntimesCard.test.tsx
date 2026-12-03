import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import type { Schemas } from '@/api/client'
import { t } from '@/i18n'
import { apiUrl, errorBody } from '@/test/api'
import { renderWithQuery } from '@/test/render'
import { acpStatus, codexStatus, runtimeDefinitions, runtimeList, runtimeStatus, withAllRuntimes, withCodex } from '@/test/runtimes'
import { server } from '@/test/server'
import { RuntimesCard } from './RuntimesCard'

// Agent runtimes in global settings (GET /runtimes).
function setup(list: Schemas['RuntimeList'] | (() => Response)) {
  const queries: string[] = []
  server.use(
    http.get(apiUrl('/runtimes'), ({ request }) => {
      queries.push(new URL(request.url).search)
      return typeof list === 'function' ? list() : HttpResponse.json(list)
    }),
  )
  renderWithQuery(<RuntimesCard />)
  return { user: userEvent.setup(), queries }
}
const claude = () => screen.findByRole('region', { name: 'Claude Code' })
const notFound = { available: false, version: null, binaryPath: null, unavailableReason: 'not_found', login: null } as const

describe('Agent runtimes in global settings', () => {
  it('Pi and Claude Code each show version, path, login, and check time, with no warning when available and logged in', async () => {
    setup(runtimeList())
    const cc = await claude()
    const pi = screen.getByRole('region', { name: 'Pi' })
    expect(pi).toHaveTextContent('PiVersion 1.5.2ReadyLogged in')
    expect(pi).toHaveTextContent('Path/usr/local/bin/pi')
    expect(within(pi).queryByRole('note')).toBeNull()
    expect(cc).toHaveTextContent('Claude CodeVersion 2.1.0ReadyLogged in')
    expect(cc).toHaveTextContent('Path/usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js')
    expect(cc).toHaveTextContent('Loginclaude.ai · max subscription')
    expect(cc).toHaveTextContent(`Checked ${t.chat.time('2026-11-11T08:00:00Z')}`)
    expect(within(cc).queryByRole('note')).toBeNull()
  })

  it('claude not found: marked not installed, as in the runner picker, with a note to install it and the commands that install it and log it in', async () => {
    setup(runtimeList(notFound))
    const cc = await claude()
    expect(cc).toHaveTextContent(/^Claude CodeNot installed/)
    expect(within(cc).getByText('curl -fsSL https://claude.ai/install.sh | bash')).toBeInTheDocument()
    expect(within(cc).getAllByRole('button', { name: 'Copy' })).toHaveLength(2)
    expect(within(cc).getByRole('note')).toHaveTextContent(/^claude wasn't found on this computer: install Claude Code and make sure claude runs in a terminal\.$/)
    expect(cc).not.toHaveTextContent('Path')
  })

  it('version cannot be read: a note to make sure claude runs normally in a terminal', async () => {
    setup(runtimeList({ available: false, version: null, unavailableReason: 'version_failed', login: null }))
    expect(within(await claude()).getByRole('note')).toHaveTextContent('Running claude --version failed: make sure claude runs normally in a terminal.')
  })

  it('not logged in: marked logged out, with a note to run claude in a terminal on this computer and log in, and the login command', async () => {
    setup(runtimeList({ login: { state: 'logged_out', authMethod: null, subscriptionType: null } }))
    const cc = await claude()
    expect(cc).toHaveTextContent(/^Claude CodeVersion 2\.1\.0Logged out/)
    expect(cc).not.toHaveTextContent('Ready')
    expect(within(cc).getByText('Log in: run this in a terminal on this computer and follow the prompts')).toBeInTheDocument()
    expect(within(cc).getByRole('note')).toHaveTextContent('Claude Code isn\'t logged in on this computer: run claude in a terminal there and log in.')
    expect(cc).not.toHaveTextContent('Loginclaude')
  })

  it('login status cannot be determined while it lists models: not treated as an error, only a note that a failed run reports the real error', async () => {
    server.use(http.get(apiUrl('/model-providers'), () => HttpResponse.json({ providers: [{ id: 'claude-code', name: 'Claude Code', runtime: 'claude-code', modelCount: 4 }] })))
    setup(runtimeList({ login: { state: 'unknown', authMethod: null, subscriptionType: null } }))
    const cc = await claude()
    expect(cc).toHaveTextContent('ReadyLogin status unknown')
    expect(within(cc).queryByRole('note')).toBeNull()
    expect(cc).toHaveTextContent('The login status can\'t be determined; if a run fails, the error says why.')
  })

  it('“Check again” bypasses the server cache (refresh=true) and shows the new result', async () => {
    let current = runtimeList(notFound)
    const { user, queries } = setup(() => HttpResponse.json(current))
    expect(within(await claude()).getByRole('note')).toBeInTheDocument()
    current = runtimeList()
    await user.click(screen.getByRole('button', { name: 'Check again' }))
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'Claude Code' })).queryByRole('note')).toBeNull())
    expect(queries).toEqual(['', '?refresh=true'])
    expect(screen.getByRole('region', { name: 'Claude Code' })).toHaveTextContent('Logged in')
  })

  it('Pi not installed or not logged in: its own words, naming pi and how it logs in to a provider', async () => {
    setup(runtimeList({}, notFound))
    const pi = await screen.findByRole('region', { name: 'Pi' })
    expect(pi).toHaveTextContent(/^PiNot installed/)
    expect(within(pi).getByRole('note')).toHaveTextContent(/^pi wasn't found on this computer: install Pi and make sure pi runs in a terminal\.$/)
  })

  it('Pi logged out: a note to log it in to a provider with pi auth login', async () => {
    setup(runtimeList({}, { login: { state: 'logged_out', authMethod: null, subscriptionType: null } }))
    const pi = await screen.findByRole('region', { name: 'Pi' })
    expect(pi).toHaveTextContent(/^PiVersion 1\.5\.2Logged out/)
    expect(within(pi).getByRole('note')).toHaveTextContent("Pi isn't logged in to any provider on this computer: run pi auth login followed by a provider, such as anthropic, in a terminal there.")
  })

  it('Pi too old: says which version it needs and which one this computer has', async () => {
    setup(runtimeList({}, { available: false, unavailableReason: 'version_unsupported', version: '1.2.0', login: null }))
    const pi = await screen.findByRole('region', { name: 'Pi' })
    await waitFor(() => expect(within(pi).getByRole('note')).toHaveTextContent('Pi on this computer is version 1.2.0; it needs 1.5.1 or later. Update it, then check again.'))
  })

  it('Codex too old: says which version it needs and which one this computer has; its login method is named in words', async () => {
    server.use(http.get(apiUrl('/runtime-definitions'), () => HttpResponse.json(withCodex())))
    setup({ runtimes: [...runtimeList().runtimes, codexStatus({ available: false, unavailableReason: 'version_unsupported', version: '0.150.0', login: null })] })
    const codex = await screen.findByRole('region', { name: 'Codex' })
    await waitFor(() => expect(within(codex).getByRole('note')).toHaveTextContent('Codex on this computer is version 0.150.0; it needs 0.167.0 or later. Update it, then check again.'))
  })

  it('Codex has a sentence of its own, and its own words for being missing or logged out', async () => {
    server.use(http.get(apiUrl('/runtime-definitions'), () => HttpResponse.json(withCodex())))
    setup({ runtimes: [...runtimeList().runtimes, codexStatus({ login: { state: 'logged_out', authMethod: null, subscriptionType: null } })] })
    expect(await screen.findByText(/Codex uses the codex installed on this computer and your login there \(a ChatGPT account or an API key\)/)).toBeInTheDocument()
    const codex = await screen.findByRole('region', { name: 'Codex' })
    expect(within(codex).getByRole('note')).toHaveTextContent("Codex isn't logged in on this computer: run codex login in a terminal there, with a ChatGPT account or an API key.")
  })

  it('Grok and Antigravity each have a sentence of their own, naming their command', async () => {
    server.use(http.get(apiUrl('/runtime-definitions'), () => HttpResponse.json(withAllRuntimes())))
    setup({ runtimes: [...runtimeList().runtimes, codexStatus(), acpStatus('grok', { available: false, unavailableReason: 'not_found', version: null, binaryPath: null, login: null }), acpStatus('antigravity')] })
    expect(await screen.findByText(/Grok uses the grok installed on this computer/)).toHaveTextContent(/Antigravity uses the agy installed on this computer and your login there/)
    const grok = await screen.findByRole('region', { name: 'Grok' })
    expect(within(grok).getByRole('note')).toHaveTextContent("grok wasn't found on this computer: install the Grok CLI and make sure grok runs in a terminal.")
  })

  it('Codex that cannot tell its login and lists no models: the words of the runner picker, that the models could not be read and the usual cause is not being logged in, with codex login', async () => {
    server.use(
      http.get(apiUrl('/runtime-definitions'), () => HttpResponse.json(withCodex())),
      http.get(apiUrl('/model-providers'), () => HttpResponse.json({ providers: [{ id: 'codex-cli', name: 'Codex', runtime: 'codex', modelCount: 0 }] })),
    )
    setup({ runtimes: [...runtimeList().runtimes, codexStatus({ login: { state: 'unknown', authMethod: null, subscriptionType: null } })] })
    const codex = await screen.findByRole('region', { name: 'Codex' })
    await waitFor(() => expect(codex).toHaveTextContent(/^CodexVersion 0\.170\.0Logged out\?/))
    expect(within(codex).getByRole('note')).toHaveTextContent("Couldn't read the models of Codex on this computer. The usual cause is that it isn't logged in: log in to it in a terminal there, then check again.")
    expect(within(codex).getByText('codex login')).toBeInTheDocument()
    expect(codex).not.toHaveTextContent("The login status can't be determined")
  })

  it('Codex logged in with a ChatGPT account says so in words', async () => {
    server.use(http.get(apiUrl('/runtime-definitions'), () => HttpResponse.json(withCodex())))
    setup({ runtimes: [...runtimeList().runtimes, codexStatus()] })
    const codex = await screen.findByRole('region', { name: 'Codex' })
    expect(codex).toHaveTextContent('LoginChatGPT account')
  })

  it('shows the reason when the runtimes cannot be read', async () => {
    setup(() => HttpResponse.json(errorBody('internal_error', 'boom'), { status: 500 }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Internal server error')
  })
})

// A runtime the contract does not have, defined like Claude Code (installed here, its own login) but with no wording of its own.
const acme = (status: Partial<Schemas['RuntimeStatus']> = {}) => ({
  definition: { ...runtimeDefinitions().runtimes[1], id: 'acme', name: 'Acme CLI', providers: ['acme'] } as unknown as Schemas['RuntimeDefinition'],
  status: { ...runtimeStatus('claude-code'), id: 'acme', binaryPath: '/usr/local/bin/acme', ...status } as unknown as Schemas['RuntimeStatus'],
})

describe('describing the runtimes from their definitions', () => {
  it('one sentence per runtime in the order of the definitions: Pi and Claude Code in their own words, nothing built in', async () => {
    setup(runtimeList())
    await claude()
    expect(screen.getByText(/^Pi uses the pi installed/)).toHaveTextContent(/^Pi uses the pi installed on this computer and its own login and settings \(~\/\.pi\); the platform doesn't read or store its login\. Claude Code uses the claude installed on this computer and your login there; the platform doesn't read or store its login\.$/)
    expect(screen.queryByText(/ships with the platform|built in/i)).toBeNull()
  })

  it('a runtime without wording of its own is described and warned about by its name and capabilities', async () => {
    const extra = acme(notFound)
    server.use(http.get(apiUrl('/runtime-definitions'), () => HttpResponse.json({ runtimes: [...runtimeDefinitions().runtimes, extra.definition] })))
    setup({ runtimes: [...runtimeList().runtimes, extra.status] })
    const card = await screen.findByRole('region', { name: 'Acme CLI' })
    expect(screen.getByText(/^Pi uses the pi installed/)).toHaveTextContent(/ Acme CLI uses its installation and your login on this computer; the platform doesn't read or store its login\.$/)
    expect(within(card).getByRole('note')).toHaveTextContent(/^Acme CLI wasn't found on this computer: install it and make sure it runs in a terminal\.$/)
  })

  it('until the definitions are read, a runtime goes by its id and there is no description', async () => {
    server.use(http.get(apiUrl('/runtime-definitions'), () => HttpResponse.json(errorBody('internal_error', 'boom'), { status: 500 })))
    setup(runtimeList())
    expect(await screen.findByRole('region', { name: 'claude-code' })).toHaveTextContent(/^claude-codeVersion 2\.1\.0/)
    expect(screen.queryByText(/ships with the platform/)).toBeNull()
  })
})
