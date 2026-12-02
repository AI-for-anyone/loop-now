import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it, vi } from 'vitest'
import type { Schemas } from '@/api/client'
import { apiUrl, errorBody, makeMessage, makeRun } from '@/test/api'
import { renderWithQuery } from '@/test/render'
import { claudeCodeList, cliCommand, cliSkill, commandList, platformCommands } from '@/test/commands'
import { runtimeDefinitions } from '@/test/runtimes'
import { server } from '@/test/server'
import { Composer } from './Composer'
import { applyCommand, commandText, matchCommands, slashToken } from './slash-commands'

const command = cliCommand
// A Claude Code Agent whose CLI has run: its commands (one with an argument hint) and Skills follow Loop Now's.
const list: Schemas['AgentCommandList'] = {
  runtime: 'claude-code',
  capturedAt: '2026-11-10T08:00:00Z',
  commands: [
    ...platformCommands(),
    command('review', { description: 'Review the current changes', argumentHint: '[target]', origin: 'builtin' }),
    cliSkill('loop-now:loopctl', { description: 'Manage Agents <b>and tasks</b> with loopctl', origin: 'loop_now' }),
    command('summarize', { description: 'Write the conversation up as a summary', origin: 'project' }),
  ],
}

// The chat page's input: record how many times the command list is read and which messages are sent.
function setup(commands: () => Response = () => HttpResponse.json(list)) {
  let reads = 0
  const sent: Schemas['SendMessageInput'][] = []
  server.use(
    http.get(apiUrl('/agents/agent-1/commands'), () => { reads += 1; return commands() }),
    http.post(apiUrl('/agents/agent-1/messages'), async ({ request }) => {
      const body = (await request.json()) as Schemas['SendMessageInput']
      sent.push(body)
      const run = makeRun({ status: 'starting', endedAt: null })
      return HttpResponse.json({ run, message: makeMessage({ text: body.text, run }) }, { status: 202 })
    }),
  )
  renderWithQuery(<Composer agentId="agent-1" agentName="dev-helper" busy={false} disabled={false} maxMessageBytes={4096} onSent={() => {}} />)
  return { user: userEvent.setup(), input: screen.getByRole('textbox', { name: 'Message' }), sent, reads: () => reads }
}

const options = () => within(screen.getByRole('listbox', { name: 'Commands' })).getAllByRole('option')
const labels = () => options().map((option) => option.querySelector('code')?.textContent)

describe('the "/" command menu of the input box', () => {
  it('reads the command list only once "/" is typed; three groups under their headers, each row the command, its hint, its description and, for the CLI\'s commands and Skills, where it comes from; the input points at the selected item', async () => {
    const { user, input, reads } = setup()
    await user.type(input, 'Hello')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(reads()).toBe(0)
    await user.clear(input)
    await user.type(input, '/')
    await waitFor(() => expect(labels()).toEqual(['/session', '/new', '/compact', '/reload', '/copy', '/export', '/resume', '/review', '/summarize', '/loop-now:loopctl']))
    expect(reads()).toBe(1)
    const listbox = screen.getByRole('listbox', { name: 'Commands' })
    expect(within(listbox).getAllByRole('group').map((group) => group.getAttribute('aria-label'))).toEqual(['Loop Now commands', 'Claude Code commands', 'Skills'])
    expect(within(within(listbox).getByRole('group', { name: 'Skills' })).getAllByRole('option')).toHaveLength(1)
    expect(options()[2]).toHaveTextContent(/^\/compact\[instructions\]Compact the current context/)
    expect(options()[7]).toHaveTextContent(/^\/review\[target\]Review the current changesBuilt-in$/)
    expect(options()[8]).toHaveTextContent(/^\/summarizeWrite the conversation up as a summaryProject$/)
    expect(options()[9]).toHaveTextContent(/^\/loop-now:loopctlManage Agents <b>and tasks<\/b> with loopctlLoop Now$/)
    expect(options()[0]).toHaveAttribute('aria-selected', 'true')
    expect(input).toHaveAttribute('aria-activedescendant', options()[0].id)
    expect(input).toHaveAttribute('aria-controls', screen.getByRole('listbox').id)
    expect(input).toHaveFocus()
  })

  // Compact menu (approved mockup .local-build/slash-menu-compact): one line per command, the group named once in a small-caps header,
  // no label on Loop Now's own commands, the CLI's source in a small chip at the right end; the list scrolls inside the menu.
  it('each command is one line: name, hint, cut description, and a source chip only for the CLI\'s commands and Skills; groups under small-caps headers', async () => {
    const { user, input } = setup()
    await user.type(input, '/')
    await waitFor(() => expect(options()).toHaveLength(10))
    const listbox = screen.getByRole('listbox', { name: 'Commands' })
    const panel = listbox.closest<HTMLElement>('[data-radix-popper-content-wrapper] > *')!
    expect(panel).toHaveClass('rounded-card', 'border', 'border-hairline-strong', 'bg-surface-elevated', 'shadow-floating')
    // The list scrolls inside the menu; the key hints stay below it, after a hairline.
    expect(listbox.parentElement).toHaveClass('overflow-y-auto')
    expect(panel.lastElementChild).toHaveClass('border-t', 'border-hairline')
    for (const option of options()) {
      expect(option).toHaveClass('flex', 'h-[30px]', 'whitespace-nowrap', 'overflow-hidden', 'aria-selected:bg-surface-active')
      expect(option.querySelector('[data-command-description]')).toHaveClass('min-w-0', 'flex-1', 'truncate')
    }
    // Loop Now's own commands carry no label: their header says where they come from.
    for (const option of options().slice(0, 7)) expect(option.querySelector('[data-command-origin]')).toBeNull()
    expect(options()[7].querySelector('[data-command-origin]')).toHaveTextContent('Built-in')
    expect(options()[7].querySelector('[data-command-origin]')).toHaveClass('border', 'border-hairline', 'text-ink-500')
    expect(options()[9].querySelector('[data-command-origin]')).toHaveTextContent('Loop Now')
    expect(options()[7].querySelector('[data-command-hint]')).toHaveClass('font-mono', 'text-ink-500')
    const headers = [...listbox.querySelectorAll('[role="group"] > p')]
    expect(headers.map((header) => header.textContent)).toEqual(['Loop Now commands', 'Claude Code commands', 'Skills'])
    for (const header of headers) expect(header).toHaveClass('uppercase')
  })

  it('a description cut short shows in full as the row\'s tooltip; one that fits has none', async () => {
    const { user, input } = setup()
    await user.type(input, '/')
    await waitFor(() => expect(options()).toHaveLength(10))
    const [cut, fits] = [options()[2], options()[3]]
    const description = cut.querySelector<HTMLElement>('[data-command-description]')!
    Object.defineProperty(description, 'scrollWidth', { configurable: true, value: 400 })
    Object.defineProperty(description, 'clientWidth', { configurable: true, value: 120 })
    await user.hover(cut)
    expect(cut).toHaveAttribute('title', 'Compact the current context; instructions are optional guidance for this compaction')
    await user.hover(fits)
    expect(fits).not.toHaveAttribute('title')
  })

  it('a row that slides under a resting pointer (the menu growing as the list loads) does not take the selection; moving the pointer does', async () => {
    const { user, input } = setup()
    await user.type(input, '/')
    await waitFor(() => expect(options()).toHaveLength(10))
    fireEvent.mouseOver(options()[1])
    expect(options()[0]).toHaveAttribute('aria-selected', 'true')
    fireEvent.mouseMove(options()[1])
    expect(options()[1]).toHaveAttribute('aria-selected', 'true')
  })

  it('arrow keys scroll the selected command into view, bringing its group header along when it is the first of its group', async () => {
    const scrolled: Element[] = []
    vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) { scrolled.push(this) })
    const { user, input } = setup()
    await user.type(input, '/')
    await waitFor(() => expect(options()).toHaveLength(10))
    await user.keyboard('{ArrowDown}')
    expect(scrolled).toEqual([options()[1]])
    scrolled.length = 0
    for (let step = 0; step < 6; step++) await user.keyboard('{ArrowDown}')
    expect(options()[7]).toHaveAttribute('aria-selected', 'true')
    const header = within(screen.getByRole('listbox')).getByRole('group', { name: 'Claude Code commands' }).querySelector('p')!
    expect(scrolled.slice(-2)).toEqual([header, options()[7]])
  })

  it('filters across the groups by the first word: the group with the best match first, within a group those starting with it, then names starting with it, then names or descriptions containing it', async () => {
    const { user, input } = setup()
    await user.type(input, '/sum')
    await waitFor(() => expect(labels()).toEqual(['/summarize', '/resume']))
    expect(within(screen.getByRole('listbox')).getAllByRole('group').map((group) => group.getAttribute('aria-label'))).toEqual(['Claude Code commands', 'Loop Now commands'])
    await user.clear(input)
    await user.type(input, '/conversation')
    await waitFor(() => expect(labels()).toEqual(['/summarize']))
    await user.clear(input)
    await user.type(input, '/rev')
    await waitFor(() => expect(labels()).toEqual(['/review']))
    await user.clear(input)
    await user.type(input, '/loop')
    await waitFor(() => expect(labels()).toEqual(['/loop-now:loopctl']))
    await user.clear(input)
    await user.type(input, '/nothing')
    expect(await screen.findByRole('status')).toHaveTextContent('No matching commands.')
  })

  it('arrow keys move, Enter fills in the command and a space without sending; then type arguments and Enter sends the text as typed', async () => {
    const { user, input, sent } = setup()
    await user.type(input, '/loop')
    await waitFor(() => expect(options()).toHaveLength(1))
    await user.keyboard('{Enter}')
    expect(input).toHaveValue('/loop-now:loopctl ')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(sent).toEqual([])
    await user.type(input, 'list tasks')
    await user.keyboard('{Enter}')
    await waitFor(() => expect(sent).toEqual([{ text: '/loop-now:loopctl list tasks' }]))
  })

  it('Tab and click fill in the same way; with arguments already typed only the first word is replaced', async () => {
    const { user, input } = setup()
    await user.type(input, '/summ')
    await waitFor(() => expect(options()).toHaveLength(1))
    await user.keyboard('{Tab}')
    expect(input).toHaveValue('/summarize ')
    await user.clear(input)
    await user.type(input, '/rev second part')
    expect(screen.queryByRole('listbox')).toBeNull()
    await user.keyboard('{Home}{ArrowRight}{ArrowRight}')
    await waitFor(() => expect(labels()).toEqual(['/review']))
    await user.click(options()[0])
    expect(input).toHaveValue('/review second part')
    expect(input).toHaveFocus()
  })

  it('a Skill the CLI takes with a dollar sign is written $<name>; "$" opens the menu too, and "/" finds it by name', async () => {
    const codex = commandList([...platformCommands(), cliSkill('imagegen', { description: 'Make images', origin: 'builtin' }, true)], { runtime: 'codex', capturedAt: '2026-11-10T08:00:00Z' })
    const { user, input, sent } = setup(() => HttpResponse.json(codex))
    await user.type(input, '/imagegen')
    await waitFor(() => expect(labels()).toEqual(['$imagegen']))
    expect(within(screen.getByRole('listbox')).getByRole('group', { name: 'Skills' })).toBeInTheDocument()
    await user.keyboard('{Enter}')
    expect(input).toHaveValue('$imagegen ')
    await user.clear(input)
    await user.type(input, '$ima')
    await waitFor(() => expect(labels()).toEqual(['$imagegen']))
    await user.keyboard('{Enter}')
    await user.type(input, 'a cat{Enter}')
    await waitFor(() => expect(sent).toEqual([{ text: '$imagegen a cat' }]))
  })

  it('Esc closes the menu and Enter sends the text as typed; changing the first word opens it again', async () => {
    const { user, input, sent } = setup()
    await user.type(input, '/rev')
    await waitFor(() => expect(options()).toHaveLength(1))
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('listbox')).toBeNull()
    await user.type(input, 'i')
    await waitFor(() => expect(labels()).toEqual(['/review']))
    await user.keyboard('{Escape}{Enter}')
    await waitFor(() => expect(sent).toEqual([{ text: '/revi' }]))
  })

  it('the Agent has never run (capturedAt is null): says the CLI\'s list appears after one run, Enter sends as usual', async () => {
    const { user, input, sent } = setup(() => HttpResponse.json(commandList()))
    await user.type(input, '/foo')
    expect(await screen.findByRole('status')).toHaveTextContent("The CLI's own commands and Skills appear after the Agent has run once.")
    expect(screen.queryByRole('listbox')).toBeNull()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(sent).toEqual([{ text: '/foo' }]))
  })

  it.each([
    ['lists commands of its own but the Agent has never run', 'own-commands', /^The CLI's own commands and Skills appear after the Agent has run once\.$/],
    ['lists no commands of its own', 'no-commands', /^No matching commands\. No Commands does not list commands of its own\.$/],
  ])('with no match, what is said follows whether the runtime %s, not which runtime it is', async (_, runtime, said) => {
    // Two runtimes the contract does not have: one that lists its own commands, one that does not.
    const [pi, claudeCode] = runtimeDefinitions().runtimes
    const own = { ...pi, id: 'own-commands', name: 'Own Commands', isDefault: false } as unknown as Schemas['RuntimeDefinition']
    const none = { ...claudeCode, id: 'no-commands', name: 'No Commands', capabilities: { ...claudeCode.capabilities, nativeCommands: false } } as unknown as Schemas['RuntimeDefinition']
    server.use(http.get(apiUrl('/runtime-definitions'), () => HttpResponse.json({ runtimes: [pi, claudeCode, own, none] })))
    const { user, input } = setup(() => HttpResponse.json(commandList(platformCommands(), { runtime: runtime as Schemas['AgentRuntime'] })))
    await user.type(input, '/zzz')
    expect(await screen.findByRole('status')).toHaveTextContent(said)
  })

  it('when the runtime definitions cannot be read, says so instead of guessing', async () => {
    server.use(http.get(apiUrl('/runtime-definitions'), () => HttpResponse.json(errorBody('internal_error', 'boom'), { status: 500 })))
    const { user, input } = setup()
    await user.type(input, '/zzz')
    expect(await screen.findByRole('status')).toHaveTextContent("Couldn't load the command list: Internal server error")
  })

  it('an Agent whose CLI commands were read but nothing matches: only says nothing matches', async () => {
    const { user, input } = setup()
    await user.type(input, '/zzz')
    expect(await screen.findByRole('status')).toHaveTextContent(/^No matching commands\.$/)
  })

  it('when the command list cannot be read it says why and does not block sending', async () => {
    const { user, input, sent } = setup(() => HttpResponse.json(errorBody('internal_error', 'boom'), { status: 500 }))
    await user.type(input, '/review')
    expect(await screen.findByRole('status')).toHaveTextContent(/^Couldn't load the command list: Internal server error/)
    await user.keyboard('{Enter}')
    await waitFor(() => expect(sent).toEqual([{ text: '/review' }]))
  })

  it('a Claude Code Agent whose CLI has not run: usable Loop Now commands as usual; /compact, /export and /resume named in one footer line, by reason, the full reason on hover', async () => {
    const { user, input, sent } = setup(() => HttpResponse.json(claudeCodeList()))
    await user.type(input, '/')
    await waitFor(() => expect(labels()).toEqual(['/session', '/new', '/reload', '/copy']))
    const blocked = screen.getByRole('group', { name: 'Not available now' })
    expect(blocked).toHaveTextContent(/^\/compact no session yet; \/export · \/resume not supported by this CLI$/)
    expect(within(blocked).getByText('/compact')).toHaveAttribute('title', 'No session yet. Send a message first')
    expect(within(blocked).getByText('/export')).toHaveAttribute('title', "This Agent runs on Claude Code, which doesn't support this command")
    expect(within(blocked).getByText('not supported by this CLI')).toHaveAttribute('title', "This Agent runs on Claude Code, which doesn't support this command")
    expect(within(blocked).queryByRole('option')).toBeNull()
    // The line sits in the footer, beside the key hints, not as a section of the list.
    expect(blocked.closest('[data-command-footer]')).toHaveTextContent('↑↓ to choose · Enter or Tab to fill in · Esc to close')
    await user.clear(input)
    await user.type(input, '/review')
    expect(await screen.findByRole('status')).toHaveTextContent("The CLI's own commands and Skills appear after the Agent has run once.")
    expect(screen.queryByRole('listbox')).toBeNull()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(sent).toEqual([{ text: '/review' }]))
  })

  // Verify visit 1: at 390px the footer wrapped to two or three lines (key hints beside the unavailable line, or a long English reason),
  // leaving room for only 9 commands. The footer stays one line: in a narrow menu the key hints give way while commands are named there,
  // and the unavailable line is cut with an ellipsis, its full text in the tooltip.
  it('the footer stays one line: the unavailable line is cut rather than wrapped, and the key hints give way to it in a narrow menu', async () => {
    const { user, input } = setup(() => HttpResponse.json(claudeCodeList()))
    await user.type(input, '/')
    await waitFor(() => expect(labels()).toEqual(['/session', '/new', '/reload', '/copy']))
    const footer = screen.getByRole('group', { name: 'Not available now' }).closest<HTMLElement>('[data-command-footer]')!
    expect(footer).toHaveClass('flex-nowrap', 'whitespace-nowrap')
    const blocked = screen.getByRole('group', { name: 'Not available now' })
    expect(blocked).toHaveClass('min-w-0', 'truncate')
    expect(blocked).toHaveAttribute('title', "/compact: No session yet. Send a message first\n/export · /resume: This Agent runs on Claude Code, which doesn't support this command")
    expect(within(footer).getByText('↑↓ to choose · Enter or Tab to fill in · Esc to close')).toHaveClass('shrink-0', '@max-[640px]:hidden')
    // With nothing unavailable the key hints keep their place at any width.
    await user.clear(input)
    await user.type(input, '/cop')
    await waitFor(() => expect(labels()).toEqual(['/copy']))
    expect(screen.queryByRole('group', { name: 'Not available now' })).toBeNull()
    expect(screen.getByText('↑↓ to choose · Enter or Tab to fill in · Esc to close')).not.toHaveClass('@max-[640px]:hidden')
  })

  it('Loop Now command descriptions use the server\'s Chinese and English text, picked by UI language; filtering uses that text too', async () => {
    const [session] = platformCommands()
    const ping = { ...session, name: 'ping', invocation: '/ping', argumentHint: '[host]', description: { 'zh-CN': '测一下网络', 'en-US': 'Check the network' } } // check-english: zh (LocalizedText: the Chinese entry is part of the data)
    const { user, input } = setup(() => HttpResponse.json(commandList([session, ping])))
    await user.type(input, '/network')
    await waitFor(() => expect(labels()).toEqual(['/ping']))
    expect(options()[0]).toHaveTextContent(/^\/ping\[host\]Check the network$/)
    expect(options()[0]).not.toHaveTextContent('测一下网络') // check-english: zh (the zh-CN half of the two-language description must not show)
  })

  it('commands follow only the server\'s list: unlisted ones are not shown, extra ones are shown as is (no description, none written)', async () => {
    const [session] = platformCommands()
    const ping = { ...session, name: 'ping', invocation: '/ping', argumentHint: '[host]', description: null }
    const { user, input } = setup(() => HttpResponse.json(commandList([session, ping, command('plain')])))
    await user.type(input, '/')
    await waitFor(() => expect(labels()).toEqual(['/session', '/ping', '/plain']))
    expect(options()[0]).toHaveTextContent(/^\/sessionShow the current session, model, and process$/)
    // When the server gives no description (null), none is shown, and the console does not fill one in with its own text; a CLI
    // command whose origin is not known has no label.
    expect(options()[1]).toHaveTextContent(/^\/ping\[host\]$/)
    expect(options()[2]).toHaveTextContent(/^\/plain$/)
    await user.keyboard('{ArrowDown}{Enter}')
    expect(input).toHaveValue('/ping')
  })

  it('unavailable commands are named in the footer and cannot be chosen; arrow keys and Enter move only among available commands', async () => {
    const commands = platformCommands({ compact: { available: false, unavailableReason: 'session_none' }, export: { available: false, unavailableReason: 'session_missing' } })
    const { user, input } = setup(() => HttpResponse.json(commandList(commands)))
    await user.type(input, '/')
    await waitFor(() => expect(labels()).toEqual(['/session', '/new', '/reload', '/copy', '/resume']))
    const blocked = screen.getByRole('group', { name: 'Not available now' })
    expect(blocked).toHaveTextContent(/^\/compact no session yet; \/export session not found$/)
    expect(within(blocked).getByText('/export')).toHaveAttribute('title', "The session can't be found. Run /new or /resume first")
    // Clicking an unavailable command does not fill it into the input.
    await user.click(within(blocked).getByText('/compact'))
    expect(input).toHaveValue('/')
    await user.keyboard('{ArrowDown}{ArrowDown}')
    expect(options()[2]).toHaveAttribute('aria-selected', 'true')
    expect(labels()[2]).toBe('/reload')
    // When only unavailable commands match, there is nothing to choose; Enter sends as usual and the server explains why it won't work.
    await user.clear(input)
    await user.type(input, '/comp')
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull())
    expect(screen.getByRole('group', { name: 'Not available now' })).toHaveTextContent(/^\/compact no session yet$/)
    expect(input).not.toHaveAttribute('aria-activedescendant')
    // No command can be chosen: the footer no longer says “↑↓ to choose · Enter or Tab to fill in” and instead tells the person that
    // Enter sends the text as typed; screen readers read it too.
    expect(screen.queryByText('↑↓ to choose · Enter or Tab to fill in · Esc to close')).toBeNull()
    expect(screen.getByRole('status')).toHaveTextContent('None of the matching commands can be used now; Enter sends the text as typed')
  })

  it('only a leading "/" or "$" counts: no menu with a space before it, when not at the start, or when the caret leaves the first word', async () => {
    const { user, input } = setup()
    await user.type(input, ' /review')
    expect(screen.queryByRole('listbox')).toBeNull()
    await user.clear(input)
    await user.type(input, 'see /review')
    expect(screen.queryByRole('listbox')).toBeNull()
    await user.clear(input)
    await user.type(input, '/review src')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
  })
})

describe('completion rules', () => {
  it('slashToken: the leading "/" or "$" word, with the caret inside it or right after it', () => {
    expect(slashToken('/re', 3)).toBe('/re')
    expect(slashToken('/re arg', 2)).toBe('/re')
    expect(slashToken('/re arg', 4)).toBeNull()
    expect(slashToken('$img', 4)).toBe('$img')
    expect(slashToken(' /re', 4)).toBeNull()
    expect(slashToken('', 0)).toBeNull()
  })

  it('applyCommand: replaces the first word with the invocation, keeps the whitespace and text after it; adds a space when no whitespace follows', () => {
    expect(applyCommand('/re', command('review'))).toEqual({ text: '/review ', caret: 8 })
    expect(applyCommand('/re\nsecond line', command('review'))).toEqual({ text: '/review\nsecond line', caret: 8 })
    expect(applyCommand('/im', cliSkill('imagegen', {}, true))).toEqual({ text: '$imagegen ', caret: 10 })
  })

  it('commandText is the invocation the server gives; the groups keep their order whatever the rank', () => {
    expect(commandText(cliSkill('imagegen', {}, true))).toBe('$imagegen')
    const skill = cliSkill('session-notes')
    const platform = platformCommands()[0]
    expect(matchCommands([skill, command('sessions'), platform], '/se')).toEqual([platform, command('sessions'), skill])
  })

  it('matchCommands: case-insensitive, keeps the original order within a tier', () => {
    expect(matchCommands(list.commands, '/REV').map((item) => item.name)).toEqual(['review'])
    expect(matchCommands(list.commands, '/RE').slice(0, 2).map((item) => item.name)).toEqual(['reload', 'resume'])
    expect(matchCommands(list.commands, '/loop').map((item) => item.name)).toEqual(['loop-now:loopctl'])
  })
})
