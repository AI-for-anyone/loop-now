import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import type { Schemas } from '@/api/client'
import { apiUrl, makeAgent } from '@/test/api'
import { renderConfig } from '@/test/config'
import { acpCommandDefinition, acpRuntimeId, grokDefinition, runtimeDefinitions, withAllRuntimes, withFullOnlyPi } from '@/test/runtimes'
import { asksByOwnRules, canRunAgent, effectiveMode, runBlock } from '@/lib/permissions'

const claude = (overrides: Partial<Schemas['Agent']> = {}) => makeAgent({ model: { provider: 'claude-code', modelId: 'sonnet' }, runtime: 'claude-code', ...overrides })

// Records each PATCH of the Agent and answers with the Agent changed; reading the Agent again gives the changed one.
function patches(agent: Schemas['Agent']) {
  const bodies: Schemas['AgentUpdate'][] = []
  let current = agent
  const handler = http.patch(apiUrl(`/agents/${agent.id}`), async ({ request }) => {
    const body = (await request.json()) as Schemas['AgentUpdate']
    bodies.push(body)
    current = { ...current, ...body } as Schemas['Agent']
    return HttpResponse.json(current)
  })
  const read = http.get(apiUrl(`/agents/${agent.id}`), () => HttpResponse.json(current))
  return { bodies, handler, handlers: [handler, read] }
}

const work = () => screen.getByRole('region', { name: 'How it works' })
const permissions = () => screen.getByRole('region', { name: 'Permissions' })
const grok = (permissionMode: Schemas['PermissionMode']) => makeAgent({ model: { provider: 'grok-cli', modelId: 'grok-4' }, runtime: 'grok', permissionMode })
const allRuntimes = http.get(apiUrl('/runtime-definitions'), () => HttpResponse.json(withAllRuntimes()))

describe('How an Agent works (config page)', () => {
  it('the working folder is typed (or chosen) and saved on its own; unsaved folder edits guard leaving the page', async () => {
    const agent = claude()
    const api = patches(agent)
    const { user, router } = await renderConfig({ agent, handlers: api.handlers })
    const section = work()
    expect(within(section).getByText('None chosen: the workspace Loop Now gives it')).toBeInTheDocument()
    await user.type(within(section).getByLabelText('Working folder'), '/Users/me/code/app')
    // Unsaved folder edit triggers the leave guard when navigating away.
    await user.click(screen.getByRole('link', { name: 'Chat' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('You have unsaved changes')
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(router.state.location.pathname).toMatch(/\/config$/)

    await user.click(within(section).getByRole('button', { name: 'Save folder' }))
    await waitFor(() => expect(api.bodies).toEqual([{ workingDirectory: '/Users/me/code/app' }]))
    expect(await within(section).findByText('Saved')).toBeInTheDocument()
  })

  it('an Agent with a folder can go back to the workspace', async () => {
    const agent = claude({ workingDirectory: '/Users/me/code/app' })
    const api = patches(agent)
    const { user } = await renderConfig({ agent, handlers: api.handlers })
    expect(within(work()).getByLabelText('Working folder')).toHaveValue('/Users/me/code/app')
    await user.click(within(work()).getByRole('button', { name: "Use Loop Now's workspace again" }))
    await waitFor(() => expect(api.bodies).toEqual([{ workingDirectory: null }]))
  })

  it('“Use my own CLI configuration” saves at once and says in plain words what it turns on', async () => {
    const agent = claude()
    const api = patches(agent)
    const { user } = await renderConfig({ agent, handlers: api.handlers })
    const section = work()
    expect(within(section).getByText(/Off: Loop Now runs it with its own configuration/)).toBeInTheDocument()
    await user.click(within(section).getByRole('switch', { name: 'Use my own CLI configuration' }))
    await waitFor(() => expect(api.bodies).toEqual([{ useLocalConfig: true }]))
  })

  it('“Can use Chrome” is off by default, saves at once, and says what it risks and needs', async () => {
    const agent = claude()
    const api = patches(agent)
    const { user } = await renderConfig({ agent, handlers: api.handlers })
    const section = work()
    const chrome = within(section).getByRole('switch', { name: 'Can use Chrome' })
    expect(chrome).not.toBeChecked()
    expect(within(section).getByText('Off: it has no browser.')).toBeInTheDocument()
    expect(within(section).getByText(/It needs Chrome open with Loop Now’s Chrome extension/)).toBeInTheDocument()
    expect(within(section).getByRole('link', { name: 'Install the extension in Settings › Browser' })).toHaveAttribute('href', '/settings/browser')
    expect(within(section).queryByText(/Claude in Chrome|claude\.ai/)).toBeNull()
    await user.click(chrome)
    await waitFor(() => expect(api.bodies).toEqual([{ chromeAccess: true }]))
    expect(await within(section).findByText(/On: it works in your own Chrome; its tabs sit in the shared “Loop Now” tab group/)).toBeInTheDocument()
    expect(within(section).getByText('In your Chrome it has the sites you are signed in to, so it can act as you on them.')).toBeInTheDocument()
    expect(within(section).getByRole('switch', { name: 'Can use Chrome' })).toBeChecked()
  })

  it('a runtime that cannot use Chrome says so and keeps the switch off', async () => {
    const definitions = runtimeDefinitions()
    definitions.runtimes = definitions.runtimes.map((r) => (r.id === 'claude-code' ? { ...r, capabilities: { ...r.capabilities, chrome: false } } : r))
    await renderConfig({ agent: claude({ chromeAccess: true }), handlers: [http.get(apiUrl('/runtime-definitions'), () => HttpResponse.json(definitions))] })
    const section = work()
    expect(within(section).getByRole('switch', { name: 'Can use Chrome' })).toBeDisabled()
    expect(within(section).getByRole('switch', { name: 'Can use Chrome' })).not.toBeChecked()
    expect(within(section).getByText("Claude Code can't use Chrome.")).toBeInTheDocument()
  })

  it('“Can use Chrome” says that in full mode browser actions are not asked about', async () => {
    await renderConfig({ agent: claude({ chromeAccess: true }) })
    expect(within(work()).getByText('In full mode, browser actions are not asked about.')).toBeInTheDocument()
  })

  it('in a mode that asks, “Can use Chrome” says nothing about full mode', async () => {
    await renderConfig({ agent: claude({ chromeAccess: true, permissionMode: 'supervised' }) })
    expect(within(work()).getByRole('switch', { name: 'Can use Chrome' })).toBeChecked()
    expect(within(work()).queryByText(/not asked about/)).toBeNull()
  })

  it('an imported Agent says where it came from, and with its own configuration lists what that turns on', async () => {
    const agent = claude({ useLocalConfig: true, importedFrom: { cli: 'claude', sessionId: 's1', path: '/Users/me/.claude/projects/app/s1.jsonl', importedAt: '2026-11-25T08:00:00Z' } })
    await renderConfig({ agent })
    const section = work()
    expect(within(section).getByText(/Imported from a Claude Code conversation/)).toBeInTheDocument()
    expect(within(section).getByText('/Users/me/.claude/projects/app/s1.jsonl')).toBeInTheDocument()
    expect(within(section).getByRole('switch', { name: 'Use my own CLI configuration' })).toBeChecked()
    expect(within(section).getByText('Your plugins, skills and MCP servers')).toBeInTheDocument()
    expect(within(section).getByText(/the permission mode below is what holds it back/)).toBeInTheDocument()
  })

  it('the permission mode sits in the General tab as a compact picker and saves at once', async () => {
    const agent = claude()
    const api = patches(agent)
    const { user } = await renderConfig({ agent, handlers: api.handlers })
    const modes = within(permissions()).getByRole('radiogroup', { name: 'Permissions' })
    expect(within(modes).getAllByRole('radio').map((radio) => radio.textContent)).toEqual([
      'Supervised',
      'Auto-accept edits',
      'Auto',
      'Full access',
    ])
    expect(within(modes).getByRole('radio', { name: 'Full access' })).toBeChecked()
    await user.click(within(modes).getByRole('radio', { name: 'Supervised' }))
    await waitFor(() => expect(api.bodies).toEqual([{ permissionMode: 'supervised' }]))
  })

  it('a runtime without the chosen mode says it runs as Supervised', async () => {
    const agent = makeAgent({ model: { provider: acpRuntimeId, modelId: 'default' }, runtime: acpRuntimeId, permissionMode: 'accept_edits' })
    await renderConfig({ agent, handlers: [http.get(apiUrl('/runtime-definitions'), () => HttpResponse.json({ runtimes: [...withAllRuntimes().runtimes, acpCommandDefinition()] }))] })
    expect(await within(permissions()).findByText('Hermes has no “Auto-accept edits”; it runs as Supervised')).toBeInTheDocument()
  })

  it('a runtime that asks by its own rules says so in a mode other than Full access', async () => {
    await renderConfig({ agent: grok('supervised'), handlers: [allRuntimes] })
    expect(await within(permissions()).findByText('Grok decides by its own permission rules what to ask about, so some commands run without asking; to be asked about each one, use Claude Code or Codex')).toBeInTheDocument()
  })

  it('on Full access it says nothing of the sort', async () => {
    await renderConfig({ agent: grok('full'), handlers: [allRuntimes] })
    await within(permissions()).findByRole('radio', { name: 'Full access' })
    expect(within(permissions()).queryByText(/its own permission rules/)).toBeNull()
  })

  it('on Pi the folder, the local configuration, every permission mode and Chrome are offered', async () => {
    const agent = makeAgent()
    const api = patches(agent)
    const { user } = await renderConfig({ agent, handlers: api.handlers })
    const section = work()
    const folder = within(section).getByLabelText('Working folder')
    expect(folder).toBeEnabled()
    await user.type(folder, '/Users/me/code/app')
    // Nothing says Pi cannot work there any more.
    expect(within(section).queryByText(/Pi can't work in a chosen folder/)).toBeNull()
    await user.click(within(section).getByRole('button', { name: 'Save folder' }))
    await waitFor(() => expect(api.bodies).toEqual([{ workingDirectory: '/Users/me/code/app' }]))
    // Pi uses its own login, models and settings either way; the switch adds the rest of its configuration.
    expect(within(section).getByRole('switch', { name: 'Use my own CLI configuration' })).toBeEnabled()
    expect(within(section).getByText('Off: Pi still uses your own login, models and settings, but not your extensions, skills, prompt templates, themes or MCP servers.')).toBeInTheDocument()
    // Next to the switch, on or off: the person's own Pi extensions are not bound by the approvals.
    expect(within(section).getByRole('note')).toHaveTextContent("With this on, the Pi extensions you installed also run, and the approvals here don't bind them.")
    expect(within(section).getByRole('switch', { name: 'Can use Chrome' })).toBeEnabled()
    expect(within(section).queryByText("Pi can't use Chrome.")).toBeNull()
    const perms = permissions()
    for (const mode of ['Supervised', 'Auto-accept edits', 'Auto', 'Full access']) {
      expect(within(perms).getByRole('radio', { name: mode })).toBeEnabled()
    }
    expect(within(perms).queryByText(/never asks for approval/)).toBeNull()
  })

  it('a Pi Agent with its own configuration that asks before acting is told its Pi extensions are not bound by the approvals', async () => {
    await renderConfig({ agent: makeAgent({ useLocalConfig: true, permissionMode: 'auto' }) })
    const perms = permissions()
    expect(within(perms).getByRole('note')).toHaveTextContent('Your own Pi configuration is on: the Pi extensions you installed also run, and these approvals do not bind them')
    // Pi's Auto is Loop Now's rules and a short check by its own model, not a review of its own.
    expect(within(perms).getByText("Loop Now's rules let reading and edits in the working folder through and always ask about risky actions; anything else is first checked by the Agent's own model, one small extra model call")).toBeInTheDocument()
    expect(within(perms).queryByText("The CLI's own review approves routine actions and asks about the rest")).toBeNull()
    expect(within(work()).getByText("With this on, the Pi extensions you installed also run, and the approvals here don't bind them.")).toBeInTheDocument()
  })

  it('on Full access, or without its own configuration, the mode says nothing about Pi extensions', async () => {
    await renderConfig({ agent: makeAgent({ useLocalConfig: true, permissionMode: 'full' }) })
    expect(within(permissions()).queryByRole('note')).toBeNull()
  })

  it.each([
    ['Grok', makeAgent({ model: { provider: 'grok-cli', modelId: 'grok-4' }, runtime: 'grok' })],
    ['Antigravity', makeAgent({ model: { provider: 'antigravity-cli', modelId: 'gemini-4-neon' }, runtime: 'antigravity' })],
    ['Hermes', makeAgent({ model: { provider: acpRuntimeId, modelId: 'default' }, runtime: acpRuntimeId })],
  ])('on %s, which always runs with your own login and settings, the switch is on and locked and says so', async (name, agent) => {
    await renderConfig({ agent, handlers: [http.get(apiUrl('/runtime-definitions'), () => HttpResponse.json({ runtimes: [...withAllRuntimes().runtimes, acpCommandDefinition()] }))] })
    const section = work()
    const local = within(section).getByRole('switch', { name: 'Use my own CLI configuration' })
    expect(await within(section).findByText(`${name} always runs with your own login and settings on this computer; this switch does not change it.`)).toBeInTheDocument()
    expect(local).toBeChecked()
    expect(local).toBeDisabled()
    expect(within(section).queryByText(/no configuration of its own/)).toBeNull()
  })

  it('a Pi Agent with its own configuration on says what of Pi\'s it loads', async () => {
    await renderConfig({ agent: makeAgent({ useLocalConfig: true }) })
    const section = work()
    expect(within(section).getByRole('switch', { name: 'Use my own CLI configuration' })).toBeChecked()
    expect(within(section).getByText('Your Pi extensions, skills, prompt templates and themes')).toBeInTheDocument()
    expect(within(section).getByText('Your MCP servers, and the project files you trusted')).toBeInTheDocument()
  })
})

describe('The permission rules', () => {
  it('a runtime without a mode runs it as Supervised, never Full access', () => {
    expect(effectiveMode('accept_edits', acpCommandDefinition())).toBe('supervised')
    expect(effectiveMode('auto', acpCommandDefinition())).toBe('supervised')
    expect(effectiveMode('accept_edits', grokDefinition)).toBe('accept_edits')
    expect(effectiveMode('full', undefined)).toBe('full')
  })

  it('a runtime that asks by its own rules does so in every mode but Full access', () => {
    expect(asksByOwnRules('supervised', grokDefinition)).toBe(true)
    expect(asksByOwnRules('auto', acpCommandDefinition())).toBe(true)
    expect(asksByOwnRules('full', grokDefinition)).toBe(false)
    expect(asksByOwnRules('supervised', withAllRuntimes().runtimes[1])).toBe(false)
    expect(asksByOwnRules('supervised', undefined)).toBe(false)
  })

  it('an Agent asking before it acts cannot run on a runtime that cannot ask; a folder is fine everywhere', () => {
    const fullOnly = withFullOnlyPi().runtimes[0]
    expect(canRunAgent({ workingDirectory: null, permissionMode: 'full' }, fullOnly)).toBe(true)
    expect(canRunAgent({ workingDirectory: '/code/app', permissionMode: 'full' }, fullOnly)).toBe(true)
    expect(canRunAgent({ workingDirectory: null, permissionMode: 'supervised' }, fullOnly)).toBe(false)
    expect(canRunAgent({ workingDirectory: '/code/app', permissionMode: 'accept_edits' }, grokDefinition)).toBe(true)
    // Pi asks before acting since 2026-12-02: an Agent in any mode can run on it.
    expect(canRunAgent({ workingDirectory: '/code/app', permissionMode: 'auto' }, withAllRuntimes().runtimes[0])).toBe(true)
  })

  it('runBlock says why a runtime cannot run the Agent, going by its capabilities: Full access only, or no folder of its own', () => {
    const fullOnly = withFullOnlyPi().runtimes[0]
    const noFolder = { ...grokDefinition, capabilities: { ...grokDefinition.capabilities, workingDirectory: false } }
    expect(runBlock({ workingDirectory: null, permissionMode: 'auto' }, fullOnly)).toBe('full_access_only')
    expect(runBlock({ workingDirectory: null, permissionMode: 'full' }, fullOnly)).toBeNull()
    expect(runBlock({ workingDirectory: null, permissionMode: 'auto' }, withAllRuntimes().runtimes[0])).toBeNull()
    expect(runBlock({ workingDirectory: '/code/app', permissionMode: 'full' }, noFolder)).toBe('working_directory')
    expect(runBlock({ workingDirectory: null, permissionMode: 'supervised' }, noFolder)).toBeNull()
  })
})
