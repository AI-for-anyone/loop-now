import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { routes } from '@/app/routes'
import { defaultAgentsPath, makeAgent } from '@/test/api'
import { openInboxStream } from '@/test/inbox'
import { renderRoutes } from '@/test/render'
import { server } from '@/test/server'
import { baseHandlers } from '@/test/shell'
import type { DesktopBridge } from './desktop'

// Before "Restart and Update" interrupts working Agents, the desktop shell asks in the console page rather than in a native dialog: the
// page's dialog focuses Cancel, so Return and Escape both keep everything running, and only a click on "Restart and Update" restarts.
const agent = makeAgent({ name: 'Reviewer' })

const question = (id: string) => ({
  id,
  message: 'Restart and update to version 0.4.1?',
  detail: '1 Agent is working. Restarting interrupts them. Loop Now opens again after the update.',
  cancel: 'Cancel',
  confirm: 'Restart and Update',
})

function desktopAsking() {
  let push: ((value: unknown) => void) | undefined
  const listening = vi.fn<(on: boolean) => void>()
  const answerUpdateQuestion = vi.fn<(id: string, restart: boolean) => void>()
  const bridge: DesktopBridge = {
    notify: vi.fn(),
    setBadge: vi.fn(),
    onNavigate: () => () => undefined,
    onUpdateQuestion: (listener) => {
      push = listener
      listening(true)
      return () => {
        push = undefined
        listening(false)
      }
    },
    answerUpdateQuestion,
  }
  window.loopNowDesktop = bridge
  return { answerUpdateQuestion, listening, ask: (value: unknown) => act(() => push?.(value)) }
}

async function start() {
  server.use(...baseHandlers([agent]))
  renderRoutes(routes, defaultAgentsPath)
  await openInboxStream(0)
  await screen.findByRole('navigation', { name: 'Main navigation' })
}

afterEach(() => {
  delete window.loopNowDesktop
})

describe('The question before Restart and Update', () => {
  it('shows what the restart interrupts with Cancel focused; Return answers Cancel', async () => {
    const { answerUpdateQuestion, listening, ask } = desktopAsking()
    await start()
    expect(listening).toHaveBeenLastCalledWith(true)
    ask(question('q1'))
    const dialog = await screen.findByRole('alertdialog', { name: 'Restart and update to version 0.4.1?' })
    expect(dialog).toHaveTextContent('1 Agent is working. Restarting interrupts them.')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus())
    await userEvent.setup().keyboard('{Enter}')
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(answerUpdateQuestion.mock.calls).toEqual([['q1', false]])
  })

  it('Escape answers Cancel', async () => {
    const { answerUpdateQuestion, ask } = desktopAsking()
    await start()
    ask(question('q2'))
    await screen.findByRole('alertdialog')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus())
    await userEvent.setup().keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(answerUpdateQuestion.mock.calls).toEqual([['q2', false]])
  })

  it('a click on Cancel answers Cancel; only a click on "Restart and Update" restarts', async () => {
    const { answerUpdateQuestion, ask } = desktopAsking()
    await start()
    const user = userEvent.setup()
    ask(question('q3'))
    await user.click(await screen.findByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    ask(question('q4'))
    await user.click(await screen.findByRole('button', { name: 'Restart and Update' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(answerUpdateQuestion.mock.calls).toEqual([
      ['q3', false],
      ['q4', true],
    ])
  })

  it('closes without answering when the shell stops waiting, and ignores malformed questions', async () => {
    const { answerUpdateQuestion, ask } = desktopAsking()
    await start()
    ask({ id: 'q5', message: 'no buttons' })
    expect(screen.queryByRole('alertdialog')).toBeNull()
    ask(question('q6'))
    await screen.findByRole('alertdialog')
    ask({ id: 'q6', closed: true })
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(answerUpdateQuestion).not.toHaveBeenCalled()
  })
})
