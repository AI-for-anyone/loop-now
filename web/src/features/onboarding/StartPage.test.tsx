import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import { routes } from '@/app/routes'
import type { Schemas } from '@/api/client'
import { apiUrl, errorBody, makeAgent, makeMessage, makeMessagePage, makeRun, makeStatus, platformAgentsUrl, toListItem } from '@/test/api'
import { emptySelections } from '@/test/project-credentials'
import { renderRoutes } from '@/test/render'
import { acpStatus, codexStatus, runtimeStatus, withAllRuntimes } from '@/test/runtimes'
import { server } from '@/test/server'
import { baseHandlers } from '@/test/shell'
import { makeAgentOverview, renderOverview } from '@/test/overview'

const missing = { available: false, version: null, binaryPath: null, unavailableReason: 'not_found', login: null } as const
const loggedOut = { state: 'logged_out', authMethod: null, subscriptionType: null } as const
const model = (id: string, name: string): Schemas['Model'] => ({ id, name, reasoning: true, thinkingLevels: ['low', 'medium', 'high'], defaultThinkingLevel: 'medium', contextWindow: 1, maxTokens: 1, input: ['text'] })
const guideId = '00000000-0000-7000-8000-00000000a001'

// A computer where Codex is installed but logged out, Pi, Grok and Antigravity are not installed, and Claude Code is installed and
// logged in (claude: 'ready') or not installed until it is checked again (claude: 'later'). Records the Agents created and the
// messages sent.
function backend({ claude = 'ready', taken = [] as string[] }: { claude?: 'ready' | 'later'; taken?: string[] } = {}) {
  let claudeReady = claude === 'ready'
  const created: Schemas['AgentCreate'][] = []
  const sent: { agentId: string; text: string }[] = []
  const platform: Schemas['Agent'][] = []
  const guide = (body: Schemas['AgentCreate']) => makeAgent({ id: guideId, scope: 'platform', projectId: null, name: body.name, model: body.model, runtime: 'claude-code', permissionMode: body.permissionMode ?? 'full', prompt: body.prompt ?? '' })
  server.use(
    http.get(apiUrl('/runtime-definitions'), () => HttpResponse.json(withAllRuntimes())),
    http.get(apiUrl('/runtimes'), ({ request }) => {
      if (new URL(request.url).searchParams.get('refresh') === 'true') claudeReady = true
      const claudeCode = claudeReady ? runtimeStatus('claude-code', { version: '2.1.333' }) : runtimeStatus('claude-code', missing)
      return HttpResponse.json({ runtimes: [runtimeStatus('pi', missing), claudeCode, codexStatus({ login: loggedOut }), acpStatus('grok', missing), acpStatus('antigravity', missing)] })
    }),
    http.get(apiUrl('/model-providers'), () => HttpResponse.json({ providers: [{ id: 'claude-code', name: 'Claude Code', runtime: 'claude-code', modelCount: 4 }] })),
    http.get(apiUrl('/model-providers/claude-code/models'), () =>
      HttpResponse.json({ providerId: 'claude-code', models: [model('fable', 'Claude Fable'), model('opus', 'Claude Opus'), model('sonnet', 'Claude Sonnet'), model('haiku', 'Claude Haiku')] }),
    ),
    http.get(platformAgentsUrl, () => HttpResponse.json({ agents: platform.map((agent) => toListItem(agent)) })),
    http.post(platformAgentsUrl, async ({ request }) => {
      const body = (await request.json()) as Schemas['AgentCreate']
      created.push(body)
      if (taken.includes(body.name)) return HttpResponse.json(errorBody('name_conflict', 'The name is taken'), { status: 409 })
      platform.push(guide(body))
      return HttpResponse.json(platform.at(-1), { status: 201 })
    }),
    http.post(apiUrl(`/agents/${guideId}/messages`), async ({ request }) => {
      const { text } = (await request.json()) as Schemas['SendMessageInput']
      sent.push({ agentId: guideId, text })
      const run = makeRun({ status: 'queued' })
      return HttpResponse.json({ message: makeMessage({ text, run }), run }, { status: 201 })
    }),
    http.get(apiUrl(`/agents/${guideId}`), () => HttpResponse.json(platform[0])),
    http.get(apiUrl(`/agents/${guideId}/status`), () => HttpResponse.json(makeStatus(guideId))),
    http.get(apiUrl(`/agents/${guideId}/messages`), () => HttpResponse.json(makeMessagePage([]))),
    http.get(apiUrl(`/agents/${guideId}/credential-selections`), () => HttpResponse.json(emptySelections(platform[0]))),
    http.get(apiUrl(`/agents/${guideId}/skills`), () => HttpResponse.json({ skills: [] })),
    ...baseHandlers([]),
  )
  return { created, sent, platform, guide }
}

const composer = () => screen.findByRole('textbox', { name: 'Your first message to Guide' })

describe('The first run', () => {
  it('without a ready AI coding tool starts there: commands to install and log in, Next once one is ready', async () => {
    backend({ claude: 'later' })
    const user = userEvent.setup()
    renderRoutes(routes, '/start')
    expect(await screen.findByRole('heading', { name: 'First, get an AI coding tool ready' })).toBeInTheDocument()
    const steps = screen.getByRole('list', { name: 'Two steps to get started' })
    expect(within(steps).getByText('AI coding tool').closest('[aria-current]')).toHaveAttribute('aria-current', 'step')

    // Claude Code and Codex each have a row; the tools not installed share one; the first one's commands are open.
    const claude = screen.getByRole('button', { name: 'How to install Claude Code and log in' })
    expect(claude).toHaveAttribute('aria-expanded', 'true')
    expect(claude).toHaveTextContent('Not found on this computer')
    expect(screen.getByText('curl -fsSL https://claude.ai/install.sh | bash')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'How to install Codex and log in' })).toHaveTextContent('v0.170.0 · installed, not logged in yet')
    expect(screen.getByRole('button', { name: /Also works with Pi, Grok, Antigravity/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled()

    // Installed and logged in in a terminal, then checked again.
    await user.click(screen.getByRole('button', { name: 'Check again' }))
    expect(await screen.findByText('Claude Code is ready.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Next' }))
    expect(await screen.findByRole('heading', { name: 'Start with one sentence' })).toBeInTheDocument()
    expect(within(steps).getByRole('button', { name: 'Claude Code ready' })).toBeInTheDocument()
  })

  it('with a ready tool goes straight to the message box: Tab fills in the grey sentence, Enter sends it to a new Guide', async () => {
    const { created, sent } = backend()
    const user = userEvent.setup()
    const { router } = renderRoutes(routes, '/start')
    const box = await composer()
    expect(screen.queryByRole('heading', { name: 'First, get an AI coding tool ready' })).toBeNull()
    expect(box).toHaveAttribute('placeholder', 'Set up my first project and run a hello world')
    // The sentence is an example to read, so it has the color of quiet text, not of a mark.
    expect(screen.getByText(/^Set up my first project and run a hello world/)).toHaveClass('text-ink-500')
    // Preselected: the ready tool with the first run's model, asking before acting.
    expect(await screen.findByRole('button', { name: /^Guide's AI coding tool and model: Claude Code · Sonnet/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Whether Guide asks before acting: Supervised/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()

    box.focus()
    await user.keyboard('{Tab}')
    expect(box).toHaveValue('Set up my first project and run a hello world')
    expect(box).toHaveFocus()
    await user.keyboard('{Enter}')

    await waitFor(() => expect(router.state.location.pathname).toBe(`/platform/agents/${guideId}/chat`))
    expect(created).toHaveLength(1)
    expect(created[0]).toMatchObject({ name: 'Guide', model: { provider: 'claude-code', modelId: 'sonnet' }, permissionMode: 'supervised' })
    // The Guide's Prompt carries its own model and mode for the Manager it creates, and no name it does not know.
    expect(created[0].prompt).toContain('--provider claude-code --model sonnet --permission-mode supervised')
    expect(created[0].prompt).toContain('“Hello, world”')
    expect(created[0].prompt).toContain('<!-- loop-now:first-run-done project="hello-world" page="index.html" task="<number>" -->')
    expect(sent).toEqual([{ agentId: guideId, text: 'Set up my first project and run a hello world' }])
    expect(JSON.parse(window.localStorage.getItem('loop-now.firstRun')!)).toMatchObject({ guideId })
  })

  it("greets the signed-in person by their exact name, even with quotes in it, in the hello world task's JSON", async () => {
    const { created } = backend()
    const name = 'Alex "AJ" Lee'
    server.use(
      http.get(apiUrl('/relay-account'), () =>
        HttpResponse.json({ relayUrl: 'https://relay.loop-now.app', signedIn: true, accountId: 'c73ac00f-1d2e-4f5a-8b9c-0d1e2f3a4b5c', account: { email: null, name }, signedInAt: '2026-11-29T10:00:00Z', signIn: null, error: null }),
      ),
    )
    const user = userEvent.setup()
    renderRoutes(routes, '/start')
    const box = await composer()
    box.focus()
    await user.keyboard('{Tab}')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled())
    // The account is read while the page opens; send once it is in.
    await waitFor(async () => expect(await fetch(apiUrl('/relay-account')).then((r) => r.json())).toMatchObject({ signedIn: true }))
    await user.keyboard('{Enter}')
    await waitFor(() => expect(created).toHaveLength(1))
    const line = created[0].prompt!.split('\n').find((candidate) => candidate.trimStart().startsWith('{"title": "hello world"'))
    const task = JSON.parse(line!)
    expect(task.workflow.steps[0].prompt).toContain(`Hello, ${name}`)
  })

  it('Shift+Enter starts a new line, and Tab moves on once something is typed', async () => {
    const { created } = backend()
    const user = userEvent.setup()
    renderRoutes(routes, '/start')
    const box = await composer()
    await user.type(box, 'Build me a todo app{Shift>}{Enter}{/Shift}today')
    expect(box).toHaveValue('Build me a todo app\ntoday')
    await user.keyboard('{Tab}')
    expect(box).not.toHaveFocus()
    expect(created).toHaveLength(0)
  })

  it('when the name Guide is taken, the new Guide is Guide 2', async () => {
    const { created } = backend({ taken: ['Guide'] })
    const user = userEvent.setup()
    const { router } = renderRoutes(routes, '/start')
    await user.type(await composer(), 'Hello{Enter}')
    await waitFor(() => expect(router.state.location.pathname).toBe(`/platform/agents/${guideId}/chat`))
    expect(created.map((body) => body.name)).toEqual(['Guide', 'Guide 2'])
  })

  it('once the Guide exists, Get started opens its conversation instead of making another', async () => {
    const api = backend()
    api.platform.push(api.guide({ name: 'Guide', model: { provider: 'claude-code', modelId: 'sonnet' } }))
    window.localStorage.setItem('loop-now.firstRun', JSON.stringify({ guideId }))
    const { router } = renderRoutes(routes, '/start')
    await waitFor(() => expect(router.state.location.pathname).toBe(`/platform/agents/${guideId}/chat`))
    expect(api.created).toHaveLength(0)
  })

  it('Not now goes to the overview, which then stays there', async () => {
    backend()
    const user = userEvent.setup()
    const { router } = renderRoutes(routes, '/start')
    await composer()
    await user.click(screen.getByRole('button', { name: 'Not now' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/'))
    expect(JSON.parse(window.localStorage.getItem('loop-now.firstRun')!)).toMatchObject({ skipped: true })
  })
})

describe('Where the first run opens from', () => {
  it('a console with no Agents opens it by itself, once per session', async () => {
    backend()
    const { snapshot, router } = await renderOverview()
    await snapshot([])
    await waitFor(() => expect(router.state.location.pathname).toBe('/start'))
    expect(window.sessionStorage.getItem('loop-now.firstRunShown')).toBe('1')
  })

  it('in the same session the overview no longer sends the person back to it', async () => {
    window.sessionStorage.setItem('loop-now.firstRunShown', '1')
    backend()
    const { snapshot, router } = await renderOverview()
    await snapshot([])
    expect(await screen.findByRole('link', { name: 'Get started' })).toHaveAttribute('href', '/start')
    expect(router.state.location.pathname).toBe('/')
  })

  it('a console with Agents stays on the overview', async () => {
    backend()
    const { snapshot, router } = await renderOverview()
    await snapshot([makeAgentOverview()])
    await screen.findByRole('region', { name: 'Run status' })
    expect(router.state.location.pathname).toBe('/')
  })
})
