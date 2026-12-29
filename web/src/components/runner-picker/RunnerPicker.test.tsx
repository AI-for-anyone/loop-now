import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { Schemas } from '@/api/client'
import { apiUrl } from '@/test/api'
import { chooseModel, chooseRunner, modelOptions, modelSearch, runnerTab } from '@/test/model-picker'
import { renderWithQuery } from '@/test/render'
import { acpCommand, acpCommandDefinition, acpCommandStatus, acpDefaultModel, acpRuntimeId, codexStatus, runtimeDefinitions, runtimeList, withCodex } from '@/test/runtimes'
import { server } from '@/test/server'
import { chooseThinking, thinkingChoice, thinkingOptions } from '@/test/thinking'
import { resetThemeForTest, setSkin } from '@/theme/store'
import { RunnerPicker, type RunnerChoice, type RunnerLead } from './RunnerPicker'
import { RuntimeMark } from './RuntimeMark'

type Provider = Schemas['ModelProvider']
type Model = Schemas['Model']

const model = (id: string, name: string, levels: Schemas['ThinkingLevel'][] = ['minimal', 'low', 'medium', 'high']): Model => ({ id, name, reasoning: levels.length > 0, thinkingLevels: levels, defaultThinkingLevel: levels.length ? 'medium' : undefined, contextWindow: 200000, maxTokens: 64000, input: ['text'] })
const provider = (id: string, overrides: Partial<Provider> = {}): Provider => ({ id, name: null, runtime: 'pi', modelCount: 2, ...overrides })
const claudeLevels: Schemas['ThinkingLevel'][] = ['low', 'medium', 'high', 'xhigh', 'max']

const catalog: Record<string, Model[]> = {
  'claude-code': [model('opus', 'Claude Opus (latest)', claudeLevels), model('haiku', 'Claude Haiku (latest)', claudeLevels)],
  anthropic: [model('claude-sonnet-4-5', 'Claude Sonnet 4.5'), model('claude-haiku-4-5', 'Claude Haiku 4.5')],
  openrouter: [model('openai/gpt-5', 'OpenAI: GPT-5'), model('anthropic/claude-sonnet-4.5', 'Anthropic: Claude Sonnet 4.5')],
}

// The catalog as the server gives it: Pi's providers are whatever the Pi on this computer has; models with include=models.
function useCatalog(statuses: Schemas['RuntimeList'] = runtimeList(), extra: Provider[] = []) {
  const asked: URLSearchParams[] = []
  server.use(
    http.get(apiUrl('/runtimes'), () => HttpResponse.json(statuses)),
    http.get(apiUrl('/model-providers'), ({ request }) => {
      const query = new URL(request.url).searchParams
      asked.push(query)
      const list = [provider('anthropic'), provider('openrouter'), provider('claude-code', { runtime: 'claude-code' }), ...extra].map((p) => ({
        ...p,
        ...(query.get('include') === 'models' ? { models: catalog[p.id] } : {}),
      }))
      return HttpResponse.json({ providers: list })
    }),
    http.get(apiUrl('/model-providers/:providerId/models'), ({ params }) => HttpResponse.json({ providerId: String(params.providerId), models: catalog[String(params.providerId)] ?? [] })),
  )
  return asked
}

function Picker({ initial = null, level = null, onChoose = () => {}, offers, lead }: { initial?: Schemas['ModelRef'] | null; level?: Schemas['ThinkingLevel'] | null; onChoose?: (choice: RunnerChoice) => void; offers?: (definition: Schemas['RuntimeDefinition']) => boolean; lead?: (choose: () => void) => RunnerLead }) {
  const [value, setValue] = useState(initial)
  const [thinking, setThinking] = useState(level)
  return (
    <div>
      <RunnerPicker
        value={value}
        thinkingLevel={thinking}
        offers={offers}
        lead={lead?.(() => {
          setValue(null)
          setThinking(null)
        })}
        onChoose={(choice) => {
          onChoose(choice)
          setValue(choice.model)
          setThinking(choice.thinkingLevel)
        }}
        onThinkingChange={setThinking}
      />
      <output data-testid="value">{value ? `${value.provider}/${value.modelId} ${thinking ?? 'default'}` : 'none'}</output>
    </div>
  )
}

const shown = () => screen.getByTestId('value').textContent

describe('runner picker', () => {
  it('lists every runtime as a CLI on this computer, in the server order, each with its state and version', async () => {
    useCatalog()
    renderWithQuery(<Picker />)
    const rail = await screen.findByRole('tablist', { name: 'Runtimes' })
    await vi.waitFor(() => expect(within(rail).getAllByRole('tab').map((tab) => tab.getAttribute('aria-label'))).toEqual(['Pi, Ready', 'Claude Code, Ready']))
    expect(await runnerTab(document.body, 'Pi')).toHaveTextContent('1.5.2')
    expect(screen.queryByText('Built in')).toBeNull()
    // With nothing chosen yet, the first runtime is looked at: Pi lists its providers; one runtime with one provider lists its models.
    expect(await runnerTab(document.body, 'Pi')).toHaveAttribute('aria-selected', 'true')
    expect(await screen.findByRole('treeitem', { name: 'anthropic' })).toBeInTheDocument()
    await chooseRunner(userEvent.setup(), document.body, 'Claude Code')
    expect(await modelOptions(document.body)).toEqual(['Claude Opus (latest) (opus)', 'Claude Haiku (latest) (haiku)'])
    // Its foot line says whose login it runs on, as for any CLI.
    expect(await screen.findByText("Uses the Claude Code installed on this computer and your login there. The platform doesn't store login details.")).toBeInTheDocument()
  })

  it('Pi not installed: it is marked so, and shows the command that installs it, then the one that logs it in', async () => {
    useCatalog(runtimeList({}, { available: false, unavailableReason: 'not_found', login: null, version: null, binaryPath: null }))
    const user = userEvent.setup()
    renderWithQuery(<Picker />)
    const tab = await runnerTab(document.body, 'Pi')
    await vi.waitFor(() => expect(tab).toHaveAccessibleName('Pi, Not installed'))
    // A runtime that cannot run goes after those that can.
    expect(within(screen.getByRole('tablist')).getAllByRole('tab').at(-1)).toBe(tab)
    await user.click(tab)
    const panel = screen.getByRole('tabpanel')
    expect(within(panel).getByRole('heading', { name: 'Set up Pi first' })).toBeInTheDocument()
    expect(within(panel).getByText("pi wasn't found on this computer: install Pi and make sure pi runs in a terminal.")).toBeInTheDocument()
    expect(within(panel).getByText('Install it: run this in a terminal on this computer')).toBeInTheDocument()
    expect(within(panel).getByText('curl -fsSL https://pi.dev/install.sh | sh')).toBeInTheDocument()
    expect(within(panel).getByText('Log in: run this in a terminal on this computer and follow the prompts')).toBeInTheDocument()
    expect(within(panel).getByText('pi auth login <provider>')).toBeInTheDocument()
    // The part in angle brackets is the person's to fill in.
    expect(within(panel).getByText(/Replace the part in angle brackets/)).toBeInTheDocument()
    expect(within(panel).getByRole('link', { name: 'Setup guide from the vendor' })).toHaveAttribute('href', 'https://pi.dev')
    expect(within(panel).queryByRole('tree')).toBeNull()
    // Each command has its own copy button.
    expect(within(panel).getAllByRole('button', { name: 'Copy' })).toHaveLength(2)
  })

  it('Pi too old says which version it needs and offers its installer to update it', async () => {
    useCatalog(runtimeList({}, { available: false, unavailableReason: 'version_unsupported', version: '1.2.0', login: null }))
    const user = userEvent.setup()
    renderWithQuery(<Picker />)
    const tab = await runnerTab(document.body, 'Pi')
    await vi.waitFor(() => expect(tab).toHaveAccessibleName('Pi, Too old'))
    await user.click(tab)
    const panel = screen.getByRole('tabpanel')
    expect(within(panel).getByText('Pi on this computer is version 1.2.0; it needs 1.5.1 or later. Update it, then check again.')).toBeInTheDocument()
    expect(within(panel).getByText('curl -fsSL https://pi.dev/install.sh | sh')).toBeInTheDocument()
    expect(within(panel).queryByText('pi auth login <provider>')).toBeNull()
  })

  it('a CLI that is not installed moves down, shows the install command, and offers no models to choose', async () => {
    useCatalog(runtimeList({ available: false, unavailableReason: 'not_found', login: null, version: null, binaryPath: null }))
    renderWithQuery(<Picker initial={{ provider: 'anthropic', modelId: 'claude-sonnet-4-5' }} />)
    await screen.findByText('Claude Sonnet 4.5')
    const tab = await runnerTab(document.body, 'Claude Code')
    expect(tab).toHaveAccessibleName('Claude Code, Not installed')
    expect(within(screen.getByRole('tablist')).getAllByRole('tab').at(-1)).toBe(tab)
    await userEvent.click(tab)
    const panel = screen.getByRole('tabpanel')
    expect(within(panel).getByRole('heading', { name: 'Set up Claude Code first' })).toBeInTheDocument()
    expect(within(panel).getByText('curl -fsSL https://claude.ai/install.sh | bash')).toBeInTheDocument()
    // After installing, it is logged in.
    expect(within(panel).getByText('claude')).toBeInTheDocument()
    expect(within(panel).getByRole('link', { name: 'Setup guide from the vendor' })).toHaveAttribute('href', 'https://docs.anthropic.com/en/docs/claude-code/setup')
    expect(within(panel).queryByRole('tree')).toBeNull()
    expect(shown()).toBe('anthropic/claude-sonnet-4-5 default')
  })

  it('with nothing chosen yet, the first runtime that can run is looked at, not one that needs setting up', async () => {
    useCatalog(runtimeList({ available: false, unavailableReason: 'not_found', login: null, version: null, binaryPath: null }))
    renderWithQuery(<Picker />)
    expect(await runnerTab(document.body, 'Claude Code')).toHaveAccessibleName('Claude Code, Not installed')
    await vi.waitFor(async () => expect(await runnerTab(document.body, 'Pi')).toHaveAttribute('aria-selected', 'true'))
  })

  it('a CLI older than its runtime supports says which version it needs, offers the update command, and cannot be chosen', async () => {
    useCatalog({ runtimes: [...runtimeList().runtimes, codexStatus({ available: false, unavailableReason: 'version_unsupported', version: '0.150.0', login: null })] })
    server.use(http.get(apiUrl('/runtime-definitions'), () => HttpResponse.json(withCodex())))
    const user = userEvent.setup()
    renderWithQuery(<Picker />)
    const tab = await runnerTab(document.body, 'Codex')
    await vi.waitFor(() => expect(tab).toHaveAccessibleName('Codex, Too old'))
    await user.click(tab)
    const panel = screen.getByRole('tabpanel')
    expect(within(panel).getByText('Codex on this computer is version 0.150.0; it needs 0.167.0 or later. Update it, then check again.')).toBeInTheDocument()
    expect(within(panel).getByText('Update it: run this in a terminal on this computer')).toBeInTheDocument()
    expect(within(panel).getByText('npm install -g @openai/codex')).toBeInTheDocument()
    expect(within(panel).queryByRole('tree')).toBeNull()
  })

  it('a CLI that is logged out shows the login command; checking again reads the status without the cache', async () => {
    useCatalog(runtimeList({ login: { state: 'logged_out', authMethod: null, subscriptionType: null } }))
    const refreshed = vi.fn()
    server.use(http.get(apiUrl('/runtimes'), ({ request }) => {
      if (new URL(request.url).searchParams.get('refresh') === 'true') refreshed()
      return HttpResponse.json(runtimeList({ login: { state: 'logged_out', authMethod: null, subscriptionType: null } }))
    }))
    const user = userEvent.setup()
    renderWithQuery(<Picker />)
    await chooseRunner(user, document.body, 'Claude Code')
    expect(await runnerTab(document.body, 'Claude Code')).toHaveAccessibleName('Claude Code, Logged out')
    expect(within(screen.getByRole('tabpanel')).getByText('claude')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Check again' }))
    expect(refreshed).toHaveBeenCalledTimes(1)
  })

  it('a CLI that cannot tell its login and lists no models says the models could not be read, most likely for want of a login, with the login command and checking again', async () => {
    const unknown = { state: 'unknown', authMethod: null, subscriptionType: null } as const
    useCatalog({ runtimes: [...runtimeList().runtimes, codexStatus({ login: unknown })] }, [provider('codex-cli', { name: 'Codex', runtime: 'codex', modelCount: 0 })])
    server.use(http.get(apiUrl('/runtime-definitions'), () => HttpResponse.json(withCodex())))
    const user = userEvent.setup()
    renderWithQuery(<Picker />)
    const tab = await runnerTab(document.body, 'Codex')
    await vi.waitFor(() => expect(tab).toHaveAccessibleName('Codex, Logged out?'))
    // It goes after those that can run.
    expect(within(screen.getByRole('tablist')).getAllByRole('tab').at(-1)).toBe(tab)
    await user.click(tab)
    const panel = screen.getByRole('tabpanel')
    expect(within(panel).getByRole('heading', { name: 'Set up Codex first' })).toBeInTheDocument()
    expect(within(panel).getByText("Couldn't read the models of Codex on this computer. The usual cause is that it isn't logged in: log in to it in a terminal there, then check again.")).toBeInTheDocument()
    expect(within(panel).getByText('codex login')).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: 'Copy' })).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: 'Check again' })).toBeInTheDocument()
    expect(within(panel).queryByText('No matching models')).toBeNull()
    expect(within(panel).queryByRole('tree')).toBeNull()
  })

  it('a CLI that cannot tell its login but lists models can be chosen as usual', async () => {
    const unknown = { state: 'unknown', authMethod: null, subscriptionType: null } as const
    useCatalog(runtimeList({ login: unknown }))
    const user = userEvent.setup()
    renderWithQuery(<Picker />)
    await chooseRunner(user, document.body, 'Claude Code')
    expect(await runnerTab(document.body, 'Claude Code')).toHaveAccessibleName('Claude Code, Ready')
    expect(await modelOptions(document.body)).toEqual(['Claude Opus (latest) (opus)', 'Claude Haiku (latest) (haiku)'])
  })

  it('with no runtime ready, the one closest to usable is looked at first: logged out before not installed', async () => {
    const missing = { available: false, unavailableReason: 'not_found', login: null, version: null, binaryPath: null } as const
    useCatalog({ runtimes: [...runtimeList(missing, missing).runtimes, codexStatus({ login: { state: 'logged_out', authMethod: null, subscriptionType: null } })] }, [provider('codex-cli', { name: 'Codex', runtime: 'codex', modelCount: 3 })])
    server.use(http.get(apiUrl('/runtime-definitions'), () => HttpResponse.json(withCodex())))
    renderWithQuery(<Picker />)
    const tab = await runnerTab(document.body, 'Codex')
    await vi.waitFor(() => expect(tab).toHaveAttribute('aria-selected', 'true'))
    expect(within(screen.getByRole('tablist')).getAllByRole('tab').map((entry) => entry.getAttribute('aria-label'))).toEqual(['Codex, Logged out', 'Pi, Not installed', 'Claude Code, Not installed'])
    expect(within(screen.getByRole('tabpanel')).getByText("Codex isn't logged in on this computer: run codex login in a terminal there, with a ChatGPT account or an API key.")).toBeInTheDocument()
  })

  it('choosing a CLI model chooses its runtime, and keeps the thinking level the new model has', async () => {
    useCatalog()
    const onChoose = vi.fn()
    const user = userEvent.setup()
    renderWithQuery(<Picker initial={{ provider: 'anthropic', modelId: 'claude-sonnet-4-5' }} level="high" onChoose={onChoose} />)
    await chooseModel(user, document.body, 'haiku', { runtime: 'Claude Code' })
    expect(onChoose).toHaveBeenLastCalledWith({ model: { provider: 'claude-code', modelId: 'haiku' }, thinkingLevel: 'high', listed: expect.objectContaining({ id: 'haiku' }) })
    // The rail now marks Claude Code as the one in use.
    expect(await runnerTab(document.body, 'Claude Code')).toHaveAccessibleName('Claude Code, Ready, Current')
    expect(thinkingOptions(document.body)).toEqual(['Default (Medium)', 'Max', 'Extra high', 'High', 'Medium', 'Low'])
    expect(thinkingChoice(document.body)).toBe('High')
  })

  it('a level the new model lacks goes back to the default', async () => {
    useCatalog()
    const onChoose = vi.fn()
    const user = userEvent.setup()
    renderWithQuery(<Picker initial={{ provider: 'claude-code', modelId: 'opus' }} level="max" onChoose={onChoose} />)
    await chooseModel(user, document.body, 'claude-haiku-4-5', { runtime: 'Pi', provider: 'anthropic' })
    expect(onChoose).toHaveBeenLastCalledWith({ model: { provider: 'anthropic', modelId: 'claude-haiku-4-5' }, thinkingLevel: null, listed: expect.objectContaining({ id: 'claude-haiku-4-5' }) })
  })

  it('under Pi the providers are those the catalog lists for it: the one in use leads, the rest in catalog order, with no headings', async () => {
    const asked = useCatalog()
    renderWithQuery(<Picker initial={{ provider: 'openrouter', modelId: 'openai/gpt-5' }} />)
    const tree = await screen.findByRole('tree')
    await within(tree).findByText('OpenAI: GPT-5')
    const providers = within(tree).getAllByRole('treeitem').filter((row) => row.hasAttribute('aria-expanded'))
    expect(providers.map((row) => row.getAttribute('aria-label')?.split(',')[0])).toEqual(['openrouter', 'anthropic'])
    // The provider in use is open; the others are closed until opened.
    expect(providers.map((row) => row.getAttribute('aria-expanded'))).toEqual(['true', 'false'])
    // The catalog is the same for everyone: it is read with no Agent, project or scope.
    expect(asked.every((query) => !query.has('agentId') && !query.has('projectId') && !query.has('scope'))).toBe(true)
  })

  it('a search looks through every provider of Pi at once', async () => {
    useCatalog()
    const user = userEvent.setup()
    renderWithQuery(<Picker initial={{ provider: 'anthropic', modelId: 'claude-haiku-4-5' }} />)
    await screen.findByText('Claude Haiku 4.5')
    await user.type(modelSearch(document.body), 'sonnet 4.5')
    expect(await modelOptions(document.body)).toEqual(['Claude Sonnet 4.5 (claude-sonnet-4-5)', 'Anthropic: Claude Sonnet 4.5 (anthropic/claude-sonnet-4.5)'])
    expect(screen.getAllByText('1 of 2 models')).toHaveLength(2)
  })

  it('works from the keyboard: arrows through the list, Enter chooses, left goes back to the runtimes, up and down move between them, right returns to the list', async () => {
    useCatalog()
    const user = userEvent.setup()
    renderWithQuery(<Picker initial={{ provider: 'claude-code', modelId: 'opus' }} />)
    await screen.findByText('Claude Haiku (latest)')
    await user.click(modelSearch(document.body))
    await user.keyboard('{ArrowDown}{Enter}')
    expect(shown()).toBe('claude-code/haiku default')
    await user.keyboard('{ArrowLeft}')
    expect(await runnerTab(document.body, 'Claude Code')).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(await runnerTab(document.body, 'Pi')).toHaveFocus()
    expect(await runnerTab(document.body, 'Pi')).toHaveAttribute('aria-selected', 'true')
    // Right goes on to the models' search box.
    await user.keyboard('{ArrowRight}')
    expect(modelSearch(document.body)).toHaveFocus()
  })

  it('lays out runtimes as a vertical left rail with wrapping fallback and never scrolls horizontally', async () => {
    useCatalog()
    renderWithQuery(<Picker />)
    const rail = await screen.findByRole('tablist', { name: 'Runtimes' })
    expect(rail).toHaveAttribute('aria-orientation', 'vertical')
    expect(rail.className).not.toContain('overflow-x-auto')
    expect(rail.className).toContain('flex-wrap')
    expect(rail.className).toContain('sm:flex-col')
  })

  it('Claude Code lists the names that follow the newest version and the versions that stay, each under its heading; arrows pass the headings, and a search leaves out one with nothing under it', async () => {
    useCatalog()
    const following = (id: string, name: string, version: string): Model => ({ ...model(id, `${name} (latest)`, claudeLevels), followsLatest: { now: { id: `claude-${id}-${version.replace('.', '-')}`, name: `${name} ${version}` } } })
    const listed = [following('opus', 'Claude Opus', '5.6'), following('haiku', 'Claude Haiku', '5.5'), model('claude-opus-5-6', 'Claude Opus 5.6', claudeLevels), model('claude-opus-5-5', 'Claude Opus 5.5', claudeLevels)]
    server.use(http.get(apiUrl('/model-providers/claude-code/models'), () => HttpResponse.json({ providerId: 'claude-code', models: listed })))
    const user = userEvent.setup()
    renderWithQuery(<Picker initial={{ provider: 'claude-code', modelId: 'haiku' }} />)
    const latest = await screen.findByRole('group', { name: 'Latest moves to new versions by itself' })
    const versions = screen.getByRole('group', { name: 'Fixed version stays on the one you pick' })
    expect(within(latest).getAllByRole('treeitem').map((row) => row.textContent)).toEqual(['Claude Opusnow 5.6200K', 'Claude Haikunow 5.5200K'])
    // A version's id is not repeated beside its name; it is in the tooltip.
    expect(within(versions).getAllByRole('treeitem').map((row) => row.textContent)).toEqual(['Claude Opus 5.6200K', 'Claude Opus 5.5200K'])
    expect(within(versions).getAllByRole('treeitem')[1]).toHaveAttribute('title', 'Claude Opus 5.5 (claude-opus-5-5)')

    const search = modelSearch(document.body)
    await user.click(search)
    await user.keyboard('{ArrowDown}{Enter}')
    expect(shown()).toBe('claude-code/claude-opus-5-6 default')
    await user.keyboard('{ArrowUp}{Enter}')
    expect(shown()).toBe('claude-code/haiku default')
    await user.type(search, '5.5')
    expect(screen.queryByRole('group', { name: /^Latest/ })).toBeNull()
    await user.keyboard('{Enter}')
    expect(shown()).toBe('claude-code/claude-opus-5-5 default')
  })

  it('right at the end of the search goes to the chosen thinking level, not to Default', async () => {
    useCatalog()
    const user = userEvent.setup()
    renderWithQuery(<Picker initial={{ provider: 'claude-code', modelId: 'haiku' }} level="high" />)
    await screen.findByText('Claude Haiku (latest)')
    await vi.waitFor(() => expect(screen.getByRole('radio', { name: 'High' })).toBeEnabled())
    await user.click(modelSearch(document.body))
    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('radio', { name: 'High' })).toHaveFocus()
  })

  it('Enter with nothing listed does nothing (it does not submit the form around the picker)', async () => {
    useCatalog()
    const submitted = vi.fn((event: React.FormEvent) => event.preventDefault())
    const user = userEvent.setup()
    renderWithQuery(<form onSubmit={submitted}><Picker initial={{ provider: 'claude-code', modelId: 'haiku' }} /><button type="submit">Create</button></form>)
    await screen.findByText('Claude Haiku (latest)')
    await user.type(modelSearch(document.body), 'no-such-model{Enter}')
    expect(submitted).not.toHaveBeenCalled()
    expect(shown()).toBe('claude-code/haiku default')
  })

  it('choosing a model leaves the providers where they were, so the row under the pointer stays the same', async () => {
    useCatalog()
    const user = userEvent.setup()
    renderWithQuery(<Picker initial={{ provider: 'anthropic', modelId: 'claude-sonnet-4-5' }} />)
    await screen.findByText('Claude Sonnet 4.5')
    const order = () => screen.getAllByRole('treeitem').filter((row) => row.hasAttribute('aria-expanded')).map((row) => row.getAttribute('aria-label')?.split(',')[0])
    const before = order()
    await chooseModel(user, document.body, 'openai/gpt-5', { provider: 'openrouter' })
    expect(shown()).toBe('openrouter/openai/gpt-5 default')
    expect(order()).toEqual(before)
  })

  it('a model in use whose provider left the catalog is named once, and nothing claims the catalog failed', async () => {
    useCatalog()
    server.use(http.get(apiUrl('/model-providers/gone/models'), () => HttpResponse.json({ error: { code: 'not_found', message: 'no such provider' } }, { status: 404 })))
    renderWithQuery(<Picker initial={{ provider: 'gone', modelId: 'old-model' }} />)
    expect(await screen.findByText("gone / old-model, used now, isn't in the model catalog")).toBeInTheDocument()
    // It runs on the default runtime, which is looked at first; its providers list fine, and so does Claude Code's.
    expect(await runnerTab(document.body, 'Pi')).toHaveAttribute('aria-selected', 'true')
    await screen.findByRole('treeitem', { name: 'anthropic' })
    expect(screen.queryByText(/Couldn't load the model catalog/)).toBeNull()
    await chooseRunner(userEvent.setup(), document.body, 'Claude Code')
    await screen.findByText('Claude Haiku (latest)')
    expect(screen.queryByText(/Couldn't load the model catalog/)).toBeNull()
    expect(screen.queryByText(/^In use:/)).toBeNull()
    expect(screen.queryByText('Pick a model first')).toBeNull()
  })

  it('a model whose level comes with it (Antigravity: one level, off) leaves the ruler empty with a note, and a context size of 0 (Codex) is not shown', async () => {
    useCatalog()
    catalog['claude-code'] = [...catalog['claude-code'], { ...model('fixed-high', 'Fixed High', ['off']), reasoning: true, defaultThinkingLevel: 'off', contextWindow: 0, maxTokens: 0 }]
    renderWithQuery(<Picker initial={{ provider: 'claude-code', modelId: 'fixed-high' }} />)
    const row = await screen.findByRole('treeitem', { name: 'Fixed High (fixed-high)' })
    expect(row).not.toHaveTextContent(/\b0\b/)
    expect(await screen.findByText("This model's thinking level is fixed: it comes with the model")).toBeInTheDocument()
    expect(screen.queryByRole('radiogroup', { name: 'Thinking level' })).toBeNull()
    catalog['claude-code'] = catalog['claude-code'].filter((entry) => entry.id !== 'fixed-high')
  })

  it('a local ACP command a person added is a runtime of its own: its mark is its initial, its one model has no level, and choosing it drops the level', async () => {
    const definitions = runtimeDefinitions()
    server.use(http.get(apiUrl('/runtime-definitions'), () => HttpResponse.json({ runtimes: [...definitions.runtimes, acpCommandDefinition()] })))
    useCatalog({ runtimes: [...runtimeList().runtimes, acpCommandStatus()] }, [provider(acpRuntimeId, { runtime: acpRuntimeId, modelCount: 1 })])
    catalog[acpRuntimeId] = [acpDefaultModel]
    const user = userEvent.setup()
    renderWithQuery(<Picker initial={{ provider: 'anthropic', modelId: 'claude-sonnet-4-5' }} level="off" />)
    const tab = await runnerTab(document.body, 'Hermes')
    expect(tab).toHaveTextContent(/^H/)
    await chooseModel(user, document.body, 'default', { runtime: 'Hermes' })
    expect(shown()).toBe(`${acpRuntimeId}/default default`)
    expect(await screen.findByText('The program sets its own thinking level')).toBeInTheDocument()
    expect(screen.queryByRole('radiogroup', { name: 'Thinking level' })).toBeNull()
    delete catalog[acpRuntimeId]
  })

  it('an added command whose program is missing says what to check in its own words, links to where it is edited, and its foot line says it was added', async () => {
    const definitions = runtimeDefinitions()
    server.use(
      http.get(apiUrl('/runtime-definitions'), () => HttpResponse.json({ runtimes: [...definitions.runtimes, acpCommandDefinition(), acpCommandDefinition('9b8f0c1d-2e3a-4b5c-8d6e-7f8091a2b3c4', 'Athena')] })),
      http.get(apiUrl('/acp-commands'), () => HttpResponse.json({ commands: [acpCommand()] })),
    )
    const found = acpCommandStatus('9b8f0c1d-2e3a-4b5c-8d6e-7f8091a2b3c4')
    useCatalog({ runtimes: [...runtimeList().runtimes, acpCommandStatus(undefined, { available: false, binaryPath: null, unavailableReason: 'not_found', login: null }), found] }, [provider(found.id, { runtime: found.id, modelCount: 1 })])
    const user = userEvent.setup()
    renderWithQuery(<Picker />)
    // Its stamp says the program can't be found, not that something isn't installed.
    expect(await runnerTab(document.body, 'Hermes')).toHaveAccessibleName(/^Hermes, Not found/)
    expect(await runnerTab(document.body, 'Hermes')).toHaveTextContent('Not found')
    await chooseRunner(user, document.body, 'Hermes')
    expect(await screen.findByText("hermes wasn't found on this computer: check the command is spelled right and runs in a terminal, or give its absolute path.")).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Edit this command in Global settings' })).toHaveAttribute('href', '/settings/runtimes#settings-runtimes')
    await chooseRunner(user, document.body, 'Athena')
    expect(await screen.findByText('Athena is an ACP command you added in Global settings; it uses its own settings and login on this computer.')).toBeInTheDocument()
  })

  it('the thinking level is a ruler of the chosen model’s levels', async () => {
    useCatalog()
    const user = userEvent.setup()
    renderWithQuery(<Picker initial={{ provider: 'claude-code', modelId: 'haiku' }} />)
    await screen.findByText('Claude Haiku (latest)')
    await vi.waitFor(() => expect(thinkingOptions(document.body)).toEqual(['Default (Medium)', 'Max', 'Extra high', 'High', 'Medium', 'Low']))
    await chooseThinking(user, document.body, 'Extra high')
    expect(shown()).toBe('claude-code/haiku xhigh')
  })
  describe('a first entry that is not a runtime, and only some runtimes (who writes with AI)', () => {
    // Every runtime but the default one (Pi), as for who writes with AI.
    const local = (definition: Schemas['RuntimeDefinition']) => !definition.isDefault
    const automatic = (choose: () => void): RunnerLead => ({
      name: 'Automatic',
      mark: <span>A</span>,
      state: <span>Claude Code now</span>,
      stateText: 'Claude Code now',
      panel: (
        <button type="button" onClick={choose}>
          Use automatic
        </button>
      ),
      thinkingNote: 'Picked with the CLI',
    })

    it('offers only the runtimes asked for, with the first entry ahead of them; with nothing chosen it is in use and looked at', async () => {
      useCatalog()
      renderWithQuery(<Picker offers={local} lead={automatic} />)
      const rail = await screen.findByRole('tablist', { name: 'Runtimes' })
      await vi.waitFor(() => expect(within(rail).getAllByRole('tab').map((tab) => tab.getAttribute('aria-label'))).toEqual(['Automatic, Claude Code now, Current', 'Claude Code, Ready']))
      expect(within(rail).getAllByRole('tab')[0]).toHaveAttribute('aria-selected', 'true')
      const panel = screen.getByRole('tabpanel')
      expect(panel).toHaveAccessibleName('Automatic, Claude Code now, Current')
      expect(within(panel).getByRole('button', { name: 'Use automatic' })).toBeInTheDocument()
      expect(within(panel).queryByRole('tree')).toBeNull()
      expect(screen.getByText('Picked with the CLI')).toBeInTheDocument()
    })

    it('arrow keys go from the first entry to the runtimes; choosing a model leaves it, and its own button comes back to it', async () => {
      useCatalog()
      const user = userEvent.setup()
      renderWithQuery(<Picker offers={local} lead={automatic} />)
      const first = await runnerTab(document.body, 'Automatic')
      first.focus()
      await user.keyboard('{ArrowDown}')
      expect(await runnerTab(document.body, 'Claude Code')).toHaveFocus()
      await chooseModel(user, document.body, 'haiku')
      expect(shown()).toBe('claude-code/haiku default')
      expect(await runnerTab(document.body, 'Automatic')).toHaveAccessibleName('Automatic, Claude Code now')
      expect(await runnerTab(document.body, 'Claude Code')).toHaveAccessibleName('Claude Code, Ready, Current')
      await user.keyboard('{ArrowUp}')
      expect(await runnerTab(document.body, 'Automatic')).toHaveFocus()
      await user.click(screen.getByRole('button', { name: 'Use automatic' }))
      expect(shown()).toBe('none')
      expect(await runnerTab(document.body, 'Automatic')).toHaveAccessibleName('Automatic, Claude Code now, Current')
      expect(await runnerTab(document.body, 'Automatic')).toHaveAttribute('aria-selected', 'true')
    })

    it('Right arrow on the first entry goes into its panel', async () => {
      useCatalog()
      const user = userEvent.setup()
      renderWithQuery(<Picker offers={local} lead={automatic} initial={{ provider: 'claude-code', modelId: 'opus' }} />)
      await vi.waitFor(async () => expect(await runnerTab(document.body, 'Claude Code')).toHaveAttribute('aria-selected', 'true'))
      const first = await runnerTab(document.body, 'Automatic')
      await user.click(first)
      await user.keyboard('{ArrowRight}')
      expect(screen.getByRole('button', { name: 'Use automatic' })).toHaveFocus()
    })

    it('with a model chosen, its runtime is looked at first, not the first entry', async () => {
      useCatalog()
      renderWithQuery(<Picker offers={local} lead={automatic} initial={{ provider: 'claude-code', modelId: 'opus' }} />)
      // The first entry is there before the runtimes have been read.
      await vi.waitFor(async () => expect(await runnerTab(document.body, 'Claude Code')).toHaveAttribute('aria-selected', 'true'))
      expect(await screen.findByRole('tree')).toBeInTheDocument()
    })
  })

  describe('runtime mark skin rendering', () => {
    it('renders unified ink-framed runtime logos across mono and plate themes', () => {
      const definitions = runtimeDefinitions().runtimes
      const [pi, claude] = definitions
      try {
        for (const skin of ['mono', 'plate'] as const) {
          setSkin(skin)
          const view = renderWithQuery(
            <>
              <RuntimeMark runtime={pi} />
              <RuntimeMark runtime={claude} />
            </>,
          )
          expect(view.container.innerHTML).not.toContain('mix-blend-mode: multiply')
          expect(view.container.querySelector('[data-logo="pi"]')).not.toBeNull()
          expect(view.container.querySelector('[data-logo="claude"]')).not.toBeNull()
          view.unmount()
        }
      } finally {
        window.localStorage.clear()
        resetThemeForTest()
      }
    })
  })
})
