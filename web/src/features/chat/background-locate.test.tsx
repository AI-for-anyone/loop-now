import { screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Schemas } from '@/api/client'
import { makeBackgroundTask, makeMessage, makeRun, makeStatus } from '@/test/api'
import { renderChat } from '@/test/chat'
import { resetThemeForTest, setSkin } from '@/theme/store'

const NOW = new Date('2026-10-12T08:02:00Z')

function snapshot(agentId: string, status: Partial<Schemas['AgentStatus']> = {}) {
  return { status: makeStatus(agentId, status), currentText: null, queuedRuns: [], queueItems: [] }
}
function turn(text: string, reply: string, run: Schemas['Run']) {
  return [makeMessage({ text, run }), makeMessage({ role: 'assistant', text: reply, run })]
}
const tool = (toolCallId: string, toolName: string): Schemas['ToolEvent'] => ({ toolCallId, toolName, state: 'succeeded', at: '2026-10-12T08:00:00Z' })
const reply = (runId: string) => document.querySelector<HTMLElement>(`[data-run-id="${runId}"]`)!
const log = () => screen.getByRole('log')

// A reply (#2 of three) that started a background command which still runs, and the chat with the running list under the message box.
async function chatWithTask(tasks = 1) {
  const run = makeRun({ tools: Array.from({ length: tasks }, (_, i) => tool(`toolu_dev${i}`, 'Bash')) })
  const running = Array.from({ length: tasks }, (_, i) => makeBackgroundTask({ label: `npm run dev:${i}`, toolCallId: `toolu_dev${i}`, runId: run.id, startedAt: '2026-10-12T08:00:37Z' }))
  run.backgroundTasks = running
  const chat = await renderChat({ messages: [...turn('First', 'One.', makeRun()), ...turn('Start the dev server', 'It is running.', run), ...turn('Third', 'Three.', makeRun())] })
  await chat.emit('snapshot', snapshot(chat.agent.id, { backgroundTasks: running }))
  return { ...chat, run, running }
}

async function goToReply(user: Awaited<ReturnType<typeof chatWithTask>>['user'], task: Schemas['BackgroundTask']) {
  await user.click(await screen.findByRole('button', { name: /background tasks? (is|are) running/ }))
  const row = document.querySelector<HTMLElement>(`[data-background-task="${task.id}"]`)!
  await user.click(within(row).getByRole('link', { name: 'Go to reply #2' }))
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
})
afterEach(() => {
  vi.useRealTimers()
  resetThemeForTest()
  vi.restoreAllMocks()
})

describe('Going to the reply that started a background task', () => {
  it.each(['mono', 'plate'] as const)('%s: marks that task in the reply, moves focus to it, and neither tints the turn nor opens its run log', async (skin) => {
    setSkin(skin)
    const { user, router, run, running } = await chatWithTask()
    await goToReply(user, running[0])

    const chip = within(reply(run.id)).getByRole('button', { name: 'Bash Running in the background: npm run dev:0' })
    await waitFor(() => expect(chip).toHaveAttribute('data-located-task'))
    // The panel closed and focus went on to the task, not back to the mark.
    await waitFor(() => expect(chip).toHaveFocus())
    expect(screen.queryByRole('dialog', { name: 'Background tasks' })).toBeNull()
    expect(document.querySelector('[data-located]')).toBeNull()
    expect(within(reply(run.id)).getByRole('button', { name: /^Run log/ })).toHaveAttribute('aria-expanded', 'false')
    // The reply was already on the page: no locating view around it, and the address is the chat's again.
    expect(screen.queryByText('Viewing the located reply')).toBeNull()
    await waitFor(() => expect(router.state.location.hash).toBe(''))
    // The mark is short.
    await waitFor(() => expect(chip).not.toHaveAttribute('data-located-task'), { timeout: 4000 })
  })

  it('on the quiet tool line, marks the group the task is in', async () => {
    const { user, run, running } = await chatWithTask(2)
    await goToReply(user, running[1])
    const group = within(reply(run.id)).getByRole('button', { name: 'Bash Running in the background, 2 tasks' })
    await waitFor(() => expect(group).toHaveAttribute('data-located-task'))
  })

  it('scrolls the conversation so the task shows in the middle of it', async () => {
    const { user, run, running } = await chatWithTask()
    // The conversation area: 600 px tall, scrolled to 4,000 of 6,000; the reply starts 2,000 px above the area's top and its task is
    // 300 px above it (a long reply).
    const area = log()
    let top = 4000
    vi.spyOn(area, 'clientHeight', 'get').mockReturnValue(600)
    vi.spyOn(area, 'scrollHeight', 'get').mockReturnValue(6000)
    vi.spyOn(area, 'scrollTop', 'get').mockImplementation(() => top)
    vi.spyOn(area, 'scrollTop', 'set').mockImplementation((value: number) => {
      top = Math.max(0, Math.min(value, 5400))
    })
    const rect = (y: number, height: number) => ({ top: y, bottom: y + height, height, left: 0, right: 100, width: 100, x: 0, y, toJSON: () => ({}) }) as DOMRect
    vi.spyOn(area, 'getBoundingClientRect').mockReturnValue(rect(0, 600))
    vi.spyOn(reply(run.id), 'getBoundingClientRect').mockReturnValue(rect(-2000, 1720))
    const chip = within(reply(run.id)).getByRole('button', { name: /^Bash Running/ })
    vi.spyOn(chip, 'getBoundingClientRect').mockReturnValue(rect(-300, 20))
    top = 4000

    await goToReply(user, running[0])
    await waitFor(() => expect(chip).toHaveAttribute('data-located-task'))
    // The chip's middle (4,000 - 300 + 10) at the middle of the area (300).
    expect(top).toBe(4000 - 300 + 10 - 300)
  })
})
