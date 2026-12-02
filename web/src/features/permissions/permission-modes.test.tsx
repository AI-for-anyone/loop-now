import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import { routes } from '@/app/routes'
import type { Schemas } from '@/api/client'
import { apiUrl, makeAgent } from '@/test/api'
import { renderChat } from '@/test/chat'
import { catalogHandlers, renderConfig, withClaudeCode } from '@/test/config'
import { chooseModel, runnerTab } from '@/test/model-picker'
import { renderRoutes } from '@/test/render'
import { server } from '@/test/server'
import { baseHandlers } from '@/test/shell'
import { withAllRuntimes, withFullOnlyPi } from '@/test/runtimes'

const claude = (overrides: Partial<Schemas['Agent']> = {}) => makeAgent({ model: { provider: 'claude-code', modelId: 'sonnet' }, runtime: 'claude-code', ...overrides })

function patches(agent: Schemas['Agent']) {
  const bodies: Schemas['AgentUpdate'][] = []
  return { bodies, handler: http.patch(apiUrl(`/agents/${agent.id}`), async ({ request }) => {
    const body = (await request.json()) as Schemas['AgentUpdate']
    bodies.push(body)
    return HttpResponse.json({ ...agent, ...body })
  }) }
}

const openPermissions = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(await screen.findByRole('button', { name: /^Permissions: / }))
  return screen.findByRole('dialog', { name: 'Permissions' })
}

const openHarness = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(await screen.findByRole('button', { name: /^Harness: / }))
  return screen.findByRole('dialog', { name: 'Harness' })
}

describe('The permission mode in the message box', () => {
  it('is chosen in its own independent Permissions menu and saved at once', async () => {
    const agent = claude()
    const api = patches(agent)
    const { user } = await renderChat({ agent, handlers: [api.handler, ...catalogHandlers] })
    expect(await screen.findByRole('button', { name: /^Permissions: / })).toHaveAccessibleName(/Full access/)
    const menu = await openPermissions(user)
    const modes = within(menu).getByRole('radiogroup', { name: 'Permissions' })
    expect(within(modes).getByRole('radio', { name: /Full access/ })).toHaveAttribute('aria-checked', 'true')
    expect(within(menu).getByText('Asks before running commands and changing files')).toBeInTheDocument()
    await user.click(within(modes).getByRole('radio', { name: /^Supervised/ }))
    await waitFor(() => expect(api.bodies).toEqual([{ permissionMode: 'supervised' }]))
    await waitFor(() => expect(screen.getByRole('button', { name: /^Permissions: / })).toHaveAccessibleName(/Supervised/))
  })

  it('on a runtime that asks by its own rules, the mode menu says some commands run without asking', async () => {
    const agent = makeAgent({ model: { provider: 'grok-cli', modelId: 'grok-4' }, runtime: 'grok', permissionMode: 'supervised' })
    const { user } = await renderChat({ agent, handlers: [http.get(apiUrl('/runtime-definitions'), () => HttpResponse.json(withAllRuntimes())), ...catalogHandlers] })
    const menu = await openPermissions(user)
    expect(await within(menu).findByText('Grok decides by its own permission rules what to ask about, so some commands run without asking; to be asked about each one, use Claude Code or Codex')).toBeInTheDocument()
  })

  it('an Agent with its own folder on Full access is offered Pi as who runs it, as every other runtime', async () => {
    const agent = claude({ workingDirectory: '/Users/me/code/app' })
    const { user } = await renderChat({ agent, handlers: catalogHandlers })
    const menu = await openHarness(user)
    const options = await within(menu).findAllByRole('option')
    expect(options.map((opt) => opt.textContent)).toContainEqual(expect.stringMatching(/^Pi/))
    expect(options.map((opt) => opt.textContent)).toContainEqual(expect.stringMatching(/^Claude Code/))
  })

  // Pi asks before acting since 2026-12-02 (“Pi 需要auto模式，或者每一步都接受”): an Agent in any mode can move to it and keeps its mode.
  it('an Agent that asks before acting sees Pi as any other runtime', async () => {
    const { user } = await renderChat({ agent: claude({ permissionMode: 'auto' }), handlers: catalogHandlers })
    const menu = await openHarness(user)
    const pi = await within(menu).findByRole('option', { name: /^Pi/ })
    expect(pi).not.toHaveTextContent('Full access only')
    expect(pi).not.toHaveAttribute('title', 'Pi only runs in Full access')
  })

  it('a Pi Agent has every mode, its Auto said in Pi\'s own words, and with its own configuration a note on its Pi extensions', async () => {
    const { user } = await renderChat({ agent: makeAgent({ permissionMode: 'auto', useLocalConfig: true }), handlers: catalogHandlers })
    const perms = await openPermissions(user)
    for (const radio of within(perms).getAllByRole('radio')) expect(radio).toBeEnabled()
    expect(within(perms).getByText("Loop Now's rules let reading and edits in the working folder through and always ask about risky actions; anything else is first checked by the Agent's own model, one small extra model call")).toBeInTheDocument()
    expect(within(perms).getByText('Your own Pi configuration is on: the Pi extensions you installed also run, and these approvals do not bind them')).toBeInTheDocument()
  })

  // The person looked for Pi and it wasn't there (“这里没有pi”): a runtime the Agent can't use as it is set up is listed greyed with
  // the reason, and picking it offers the fix in place. No runtime runs only in Full access since Pi asks (2026-12-02); these use a Pi
  // that does, as before.
  const fullOnly = http.get(apiUrl('/runtime-definitions'), () => HttpResponse.json(withFullOnlyPi()))

  it('an Agent that asks before acting sees a runtime that runs only in Full access greyed with the reason instead of not at all', async () => {
    const { user } = await renderChat({ agent: claude({ permissionMode: 'auto' }), handlers: [fullOnly, ...catalogHandlers] })
    const menu = await openHarness(user)
    const pi = await within(menu).findByRole('option', { name: /^Pi/ })
    expect(pi).toHaveTextContent(/^PiFull access only$/)
    expect(pi).toHaveAttribute('title', 'Pi only runs in Full access')
    expect(within(menu).getByRole('option', { name: /^Claude Code/ })).not.toHaveTextContent('Full access only')
  })

  it('picking the greyed runtime asks first; confirming switches to Full access and it together, in one save with the model', async () => {
    const agent = claude({ permissionMode: 'auto' })
    const api = patches(agent)
    const { user } = await renderChat({ agent, handlers: [fullOnly, api.handler, ...catalogHandlers] })
    const menu = await openHarness(user)
    await user.click(await within(menu).findByRole('option', { name: /^Pi/ }))
    expect(within(menu).getByText('Pi only runs in Full access', { selector: 'p' })).toBeInTheDocument()
    expect(within(menu).getByText('Using Pi changes this Agent\'s permissions from “Auto” to “Full access”: it runs commands and changes files without asking.')).toBeInTheDocument()
    expect(api.bodies).toEqual([])
    await user.click(within(menu).getByRole('button', { name: 'Switch to Full access and use Pi' }))
    const models = await screen.findByRole('dialog', { name: 'Model' })
    expect(within(models).getByText('Pick a model: Full access and Pi apply together')).toBeInTheDocument()
    expect(api.bodies).toEqual([])
    await user.click(await within(models).findByRole('treeitem', { name: 'Claude Sonnet 5.5 (claude-sonnet-5-5)' }))
    await waitFor(() => expect(api.bodies).toEqual([{ model: { provider: 'anthropic', modelId: 'claude-sonnet-5-5' }, thinkingLevel: null, permissionMode: 'full' }]))
    await waitFor(() => expect(screen.getByRole('button', { name: /^Permissions: / })).toHaveAccessibleName(/Full access/))
  })

  it('cancelling the question changes nothing, and leaving the model list without a model drops the switch', async () => {
    const agent = claude({ permissionMode: 'supervised' })
    const api = patches(agent)
    const { user } = await renderChat({ agent, handlers: [fullOnly, api.handler, http.get(apiUrl('/model-providers'), () => HttpResponse.json(withClaudeCode)), ...catalogHandlers] })
    let menu = await openHarness(user)
    await user.click(await within(menu).findByRole('option', { name: /^Pi/ }))
    await user.click(within(menu).getByRole('button', { name: 'Cancel' }))
    expect(within(menu).queryByRole('button', { name: 'Switch to Full access and use Pi' })).toBeNull()
    expect(within(menu).getByRole('option', { name: /^Claude Code/ })).toHaveAttribute('aria-selected', 'true')
    // Confirmed, then the model list closed without a model: nothing is saved, and the next model chosen does not carry Full access.
    await user.click(within(menu).getByRole('option', { name: /^Pi/ }))
    await user.click(within(menu).getByRole('button', { name: 'Switch to Full access and use Pi' }))
    await screen.findByRole('dialog', { name: 'Model' })
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Model' })).toBeNull())
    await user.click(screen.getByRole('button', { name: /^Model: / }))
    const models = await screen.findByRole('dialog', { name: 'Model' })
    await user.click(await within(models).findByRole('treeitem', { name: 'Claude Opus (latest) (opus)' }))
    await waitFor(() => expect(api.bodies).toEqual([{ model: { provider: 'claude-code', modelId: 'opus' }, thinkingLevel: null }]))
    expect(screen.getByRole('button', { name: /^Permissions: / })).toHaveAccessibleName(/Supervised/)
    menu = await openHarness(user)
    expect(await within(menu).findByRole('option', { name: /^Pi/ })).toHaveTextContent('Full access only')
  })

  it('an Agent on Full access with no folder still is', async () => {
    const { user } = await renderChat({ agent: claude(), handlers: catalogHandlers })
    const menu = await openHarness(user)
    expect((await within(menu).findAllByRole('option')).map((opt) => opt.textContent)).toContainEqual(expect.stringMatching(/^Pi/))
  })
})

describe('Who runs the Agent on its config page', () => {
  const region = (name: string) => screen.getByRole('region', { name })
  const openRunner = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(within(region('Basics')).getByRole('button', { name: /^Runs on/ }))
    return screen.findByRole('dialog', { name: 'Runs on' })
  }

  const fullOnly = http.get(apiUrl('/runtime-definitions'), () => HttpResponse.json(withFullOnlyPi()))

  it('lists Pi for an Agent that asks before acting as any other runtime', async () => {
    const agent = claude({ permissionMode: 'auto' })
    const { user } = await renderConfig({ agent, handlers: [http.get(apiUrl('/model-providers'), () => HttpResponse.json(withClaudeCode))] })
    const picker = await openRunner(user)
    const tab = await runnerTab(picker, 'Pi')
    expect(tab).not.toHaveAccessibleName(/Full access only/)
    expect(tab).not.toHaveTextContent('Full access only')
  })

  it('lists a runtime that runs only in Full access greyed with the reason for an Agent that asks before acting; confirming lets its models be chosen, and saving sends Full access with the model', async () => {
    const agent = claude({ permissionMode: 'auto' })
    const api = patches(agent)
    const { user } = await renderConfig({ agent, handlers: [fullOnly, api.handler, http.get(apiUrl('/model-providers'), () => HttpResponse.json(withClaudeCode))] })
    const picker = await openRunner(user)
    const tab = await runnerTab(picker, 'Pi')
    expect(tab).toHaveAccessibleName('Pi, Full access only')
    expect(tab).toHaveTextContent('Full access only')
    await user.click(tab)
    expect(within(picker).getByText('Pi only runs in Full access', { selector: 'p' })).toBeInTheDocument()
    expect(within(picker).queryAllByRole('treeitem')).toEqual([])
    await user.click(within(picker).getByRole('button', { name: 'Switch to Full access and use Pi' }))
    await chooseModel(user, picker, 'claude-haiku-5-5', { provider: 'anthropic' })
    await user.click(within(picker).getByRole('button', { name: 'Done' }))
    expect(within(region('Basics')).getByText('Saving also switches this Agent to Full access')).toHaveAttribute('role', 'note')
    expect(api.bodies).toEqual([])
    await user.click(within(region('Basics')).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(api.bodies).toEqual([{ model: { provider: 'anthropic', modelId: 'claude-haiku-5-5' }, permissionMode: 'full' }]))
  })

  it('cancelling goes back to the runtime in use and changes nothing; a model of another runtime does not carry Full access', async () => {
    const agent = claude({ permissionMode: 'supervised' })
    const api = patches(agent)
    const { user } = await renderConfig({ agent, handlers: [fullOnly, api.handler, http.get(apiUrl('/model-providers'), () => HttpResponse.json(withClaudeCode))] })
    const picker = await openRunner(user)
    await user.click(await runnerTab(picker, 'Pi'))
    await user.click(within(picker).getByRole('button', { name: 'Cancel' }))
    expect(await runnerTab(picker, 'Claude Code')).toHaveAttribute('aria-selected', 'true')
    expect(within(picker).queryByRole('button', { name: 'Switch to Full access and use Pi' })).toBeNull()
    expect(within(region('Basics')).queryByText('Unsaved')).toBeNull()
    // Confirmed for Pi, but a Claude Code model chosen in the end: the save carries only the model.
    await user.click(await runnerTab(picker, 'Pi'))
    await user.click(within(picker).getByRole('button', { name: 'Switch to Full access and use Pi' }))
    await chooseModel(user, picker, 'opus', { runtime: 'Claude Code' })
    await user.click(within(picker).getByRole('button', { name: 'Done' }))
    expect(within(region('Basics')).queryByText('Saving also switches this Agent to Full access')).toBeNull()
    await user.click(within(region('Basics')).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(api.bodies).toEqual([{ model: { provider: 'claude-code', modelId: 'opus' } }]))
  })
})

describe('The default for new Agents (Settings)', () => {
  it('starts on Full access and is saved at once', async () => {
    const bodies: Schemas['PermissionSettings'][] = []
    server.use(
      ...baseHandlers([]),
      http.put(apiUrl('/permission-settings'), async ({ request }) => {
        const body = (await request.json()) as Schemas['PermissionSettings']
        bodies.push(body)
        return HttpResponse.json(body)
      }),
    )
    const user = userEvent.setup()
    renderRoutes(routes, '/settings')
    const section = await screen.findByRole('region', { name: 'Permissions for new Agents' })
    const modes = await within(section).findByRole('radiogroup', { name: 'Permissions for new Agents' })
    expect(within(modes).getByRole('radio', { name: /Full access/ })).toBeChecked()
    await user.click(within(modes).getByRole('radio', { name: /^Supervised/ }))
    await waitFor(() => expect(bodies).toEqual([{ defaultMode: 'supervised' }]))
    expect(await within(section).findByText('Saved')).toBeInTheDocument()
  })
})
