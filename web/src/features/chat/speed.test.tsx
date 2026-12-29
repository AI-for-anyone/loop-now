import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse, type HttpHandler } from 'msw'
import { afterEach, describe, expect, it } from 'vitest'
import type { Schemas } from '@/api/client'
import { apiUrl, errorBody, makeAgent, makeMessage, makeRun } from '@/test/api'
import { renderChat } from '@/test/chat'
import { cliCommand, platformCommands } from '@/test/commands'
import { claudeCodeProvider, providers } from '@/test/config'
import { withCodex } from '@/test/runtimes'
import { resetChatDraftsForTest } from './draft-store'

const fast = { id: 'priority' as const, description: '2x speed, increased usage' }
const model = (id: string, name: string, overrides: Partial<Schemas['Model']> = {}): Schemas['Model'] => ({ id, name, reasoning: true, thinkingLevels: ['low', 'medium', 'high'], defaultThinkingLevel: 'medium', contextWindow: 200000, maxTokens: 64000, input: ['text'], ...overrides })
const codexModels = [
  model('sol', 'GPT Sol', { serviceTiers: [fast, { id: 'ultrafast', description: null }], defaultServiceTier: 'priority' }),
  model('astra', 'GPT Astra', { serviceTiers: [fast], defaultServiceTier: 'priority' }),
  model('flat', 'GPT Flat', { thinkingLevels: ['off'], defaultThinkingLevel: 'off', serviceTiers: [fast], defaultServiceTier: 'default' }),
  model('old', 'GPT Old'),
]
const codexAgent = (overrides: Partial<Schemas['Agent']> = {}) => makeAgent({ model: { provider: 'codex-cli', modelId: 'sol' }, runtime: 'codex', thinkingLevel: 'high', serviceTier: null, ...overrides })

async function setup(agent: Schemas['Agent'], options: { patch?: () => Response; models?: () => Response; handlers?: HttpHandler[] } = {}) {
  const bodies: Schemas['AgentUpdate'][] = []
  const messages: string[] = []
  let current = agent
  const view = await renderChat({
    agent,
    handlers: [
      ...(options.handlers ?? []),
      http.get(apiUrl('/runtime-definitions'), () => HttpResponse.json(withCodex())),
      http.get(apiUrl('/model-providers'), () => HttpResponse.json({ providers: [...providers.providers, claudeCodeProvider, { id: 'codex-cli', name: 'Codex', runtime: 'codex', modelCount: 4 }] })),
      http.get(apiUrl('/model-providers/codex-cli/models'), () => options.models?.() ?? HttpResponse.json({ providerId: 'codex-cli', models: codexModels })),
      http.get(apiUrl('/model-providers/:providerId/models'), ({ params }) => HttpResponse.json({ providerId: String(params.providerId), models: [model('haiku', 'Claude Haiku')] })),
      http.get(apiUrl(`/agents/${agent.id}/commands`), () => HttpResponse.json({ runtime: agent.runtime, capturedAt: '2026-12-28T08:00:00Z', commands: [...platformCommands(), cliCommand('review', { origin: 'builtin' })] })),
      http.get(apiUrl(`/agents/${agent.id}`), () => HttpResponse.json(current)),
      http.patch(apiUrl(`/agents/${agent.id}`), async ({ request }) => {
        const body = (await request.json()) as Schemas['AgentUpdate']
        bodies.push(body)
        if (options.patch) return options.patch()
        current = { ...current, ...body, configVersion: current.configVersion + 1 }
        return HttpResponse.json(current)
      }),
      http.post(apiUrl(`/agents/${agent.id}/messages`), async ({ request }) => {
        const body = (await request.json()) as Schemas['SendMessageInput']
        messages.push(body.text)
        const run = makeRun({ status: 'starting', endedAt: null })
        return HttpResponse.json({ run, message: makeMessage({ text: body.text, run }) }, { status: 202 })
      }),
    ],
  })
  return { ...view, bodies, messages, input: screen.getByRole('textbox', { name: 'Message' }) }
}

const thinkingBtn = () => screen.getByRole('button', { name: /^(Thinking|Speed): / })
const speeds = (menu: HTMLElement) => within(within(menu).getByRole('radiogroup', { name: 'Speed' })).getAllByRole('radio')
const mark = () => document.querySelector('[data-speed-mark]')

afterEach(() => resetChatDraftsForTest())

describe('the speed in the thinking menu', () => {
  it('with none chosen, marks the speed of the Codex settings; a click saves another one and the flash follows', async () => {
    const { user, bodies } = await setup(codexAgent())
    await waitFor(() => expect(thinkingBtn()).toHaveAccessibleName('Thinking: High, speed: Fast. Open to change'))
    expect(mark()).not.toBeNull()
    await user.click(thinkingBtn())
    const menu = await screen.findByRole('dialog', { name: 'Thinking' })
    expect(speeds(menu).map((option) => [option.textContent, option.getAttribute('aria-checked')])).toEqual([['Standard', 'false'], ['Fast', 'true'], ['Ultrafast', 'false']])
    expect([...menu.querySelectorAll('[data-speed-note]')].map((note) => note.textContent)).toEqual(['Fast: 2x speed, increased usage'])
    await user.click(speeds(menu)[0])
    await waitFor(() => expect(bodies).toEqual([{ serviceTier: 'default' }]))
    await waitFor(() => expect(thinkingBtn()).toHaveAccessibleName('Thinking: High, speed: Standard. Open to change'))
    expect(mark()).toBeNull()
    expect(await screen.findByText('Changed; applies from the next message')).toBeInTheDocument()
  })

  it('a model with speeds but no levels has a menu with the speed only', async () => {
    const { user } = await setup(codexAgent({ model: { provider: 'codex-cli', modelId: 'flat' }, thinkingLevel: null }))
    await waitFor(() => expect(thinkingBtn()).toHaveAccessibleName('Speed: Standard. Open to change'))
    await user.click(thinkingBtn())
    const menu = await screen.findByRole('dialog', { name: 'Speed' })
    expect(within(menu).getAllByRole('radiogroup')).toHaveLength(1)
    expect(speeds(menu).map((option) => option.textContent)).toEqual(['Standard', 'Fast'])
  })

  it('a model that lists no speeds shows none', async () => {
    const { user } = await setup(codexAgent({ model: { provider: 'codex-cli', modelId: 'old' } }))
    await waitFor(() => expect(thinkingBtn()).toHaveAccessibleName('Thinking: High. Open to change'))
    await user.click(thinkingBtn())
    expect(within(await screen.findByRole('dialog', { name: 'Thinking' })).queryByRole('radiogroup', { name: 'Speed' })).toBeNull()
  })

  it.each([
    ['ultrafast', { model: { provider: 'codex-cli', modelId: 'astra' }, thinkingLevel: 'high', serviceTier: null }],
    ['default', { model: { provider: 'codex-cli', modelId: 'astra' }, thinkingLevel: 'high' }],
  ] as const)('changing to a model without Ultrafast, from %s: only a speed the new model lacks is cleared', async (serviceTier, body) => {
    const { user, bodies } = await setup(codexAgent({ serviceTier }))
    await user.click(screen.getByRole('button', { name: /^Model: / }))
    await user.click(await within(await screen.findByRole('dialog', { name: 'Model' })).findByRole('treeitem', { name: /Astra/ }))
    await waitFor(() => expect(bodies).toEqual([body]))
  })
})

describe('/fast in the input box', () => {
  it.each([
    ['/fast', null, 'default'],
    ['/fast', 'default', 'priority'],
    ['/fast', 'ultrafast', 'priority'],
    ['/fast on', null, 'priority'],
    ['/FAST', null, null],
    ['/fast off', 'ultrafast', 'default'],
  ] as const)('%s at %s saves %s', async (text, from, to) => {
    const { user, input, bodies, messages } = await setup(codexAgent({ serviceTier: from }))
    await user.type(input, `${text} `)
    await user.keyboard('{Enter}')
    if (to === null) {
      // Commands are written in lower case, as Loop Now's own are.
      await waitFor(() => expect(messages).toHaveLength(1))
      expect(bodies).toEqual([])
      return
    }
    await waitFor(() => expect(bodies).toEqual([{ serviceTier: to }]))
    await waitFor(() => expect(input).toHaveValue(''))
    expect(await screen.findByText('Changed; applies from the next message')).toBeInTheDocument()
    expect(messages).toEqual([])
  })

  it('switches back and forth, each time from the speed just saved', async () => {
    const { user, input, bodies } = await setup(codexAgent())
    for (const count of [1, 2, 3]) {
      await user.type(input, '/fast {Enter}')
      await waitFor(() => expect(bodies).toHaveLength(count))
      await waitFor(() => expect(input).toHaveValue(''))
    }
    expect(bodies.map((body) => body.serviceTier)).toEqual(['default', 'priority', 'default'])
  })

  it('anything else after it is refused with one line, and the text stays', async () => {
    const { user, input, bodies, messages } = await setup(codexAgent())
    await user.type(input, '/fast maybe{Enter}')
    expect(await screen.findByRole('alert')).toHaveTextContent('/fast takes only on or off, or nothing')
    expect(input).toHaveValue('/fast maybe')
    expect([bodies, messages]).toEqual([[], []])
  })

  it('a save that fails says why and keeps the text', async () => {
    const { user, input } = await setup(codexAgent(), { patch: () => HttpResponse.json(errorBody('validation_failed', 'serviceTier: no such speed', { fields: [{ field: 'serviceTier', message: 'no such speed' }] }), { status: 422 }) })
    await user.type(input, '/fast off{Enter}')
    expect(await screen.findByRole('alert')).toHaveTextContent('no such speed')
    expect(input).toHaveValue('/fast off')
  })

  it('stands at the end of the Codex commands in the "/" menu', async () => {
    const { user, input } = await setup(codexAgent())
    await waitFor(() => expect(mark()).not.toBeNull())
    await user.type(input, '/')
    const group = await screen.findByRole('group', { name: 'Codex commands' })
    expect(within(group).getAllByRole('option').map((option) => option.querySelector('code')?.textContent)).toEqual(['/review', '/fast'])
  })

  it('when the Codex models cannot be read, it says so instead of sending the text to the model', async () => {
    const { user, input, messages } = await setup(codexAgent(), { models: () => HttpResponse.json(errorBody('not_found', 'Codex is not installed'), { status: 404 }) })
    await user.type(input, '/fast{Enter}')
    await user.keyboard('{Enter}')
    expect(await screen.findByText(/Codex is not installed/)).toBeInTheDocument()
    expect(messages).toEqual([])
    expect(input).toHaveValue('/fast')
  })

  it('is not Loop Now\'s on another CLI: not in the menu, and the text goes to the Agent', async () => {
    const { user, input, bodies, messages } = await setup(makeAgent({ model: { provider: 'claude-code', modelId: 'haiku' }, runtime: 'claude-code', thinkingLevel: null }))
    await waitFor(() => expect(thinkingBtn()).toHaveAccessibleName('Thinking: Medium. Open to change'))
    await user.type(input, '/')
    await screen.findByRole('group', { name: 'Claude Code commands' })
    expect(screen.queryByText('/fast')).toBeNull()
    await user.type(input, 'fast {Enter}')
    await waitFor(() => expect(messages).toEqual(['/fast ']))
    expect(bodies).toEqual([])
  })
})
