import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, expect, it, vi } from 'vitest'
import { Composer, KeyHint } from './Composer'
import { resetChatDraftsForTest } from './draft-store'
import { apiUrl, makeMessage, makeRun } from '@/test/api'
import { renderWithQuery } from '@/test/render'
import { server } from '@/test/server'
import type { Schemas } from '@/api/client'
import { WithDrawing } from '@/test/shown-drawing'

afterEach(() => resetChatDraftsForTest())

it('sleep uses the idle busy=false send path, without requiring whenBusy or asking first', async () => {
  const sent: Schemas['SendMessageInput'][] = [], onSent = vi.fn()
  const run = makeRun({ status: 'starting', endedAt: null })
  server.use(http.post(apiUrl('/agents/sleep-agent/messages'), async ({ request }) => {
    const body = await request.json() as Schemas['SendMessageInput']; sent.push(body)
    return HttpResponse.json({ run, message: makeMessage({ text: body.text, run }) }, { status: 202 })
  }))
  renderWithQuery(<Composer agentId="sleep-agent" agentName="dev-helper" busy={false} disabled={false} maxMessageBytes={4096} onSent={onSent} />)
  await userEvent.type(screen.getByRole('textbox', { name: 'Message' }), 'New work')
  await userEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(sent).toEqual([{ text: 'New work' }]))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(onSent).toHaveBeenCalledTimes(1)
})

it.each([
  { name: 'tells which drawing is shown beside the conversation', open: true, more: { shownDrawingId: 'drawing-1' } },
  { name: 'tells of no drawing while the panel is hidden', open: false, more: {} },
])('a message $name', async ({ open, more }) => {
  const sent: Schemas['SendMessageInput'][] = []
  const run = makeRun({ status: 'starting', endedAt: null })
  server.use(http.post(apiUrl('/agents/drawing-agent/messages'), async ({ request }) => {
    const body = await request.json() as Schemas['SendMessageInput']; sent.push(body)
    return HttpResponse.json({ run, message: makeMessage({ text: body.text, run }) }, { status: 202 })
  }))
  renderWithQuery(<WithDrawing drawingId="drawing-1" open={open}><Composer agentId="drawing-agent" agentName="dev-helper" busy={false} disabled={false} maxMessageBytes={4096} onSent={() => {}} /></WithDrawing>)
  await userEvent.type(screen.getByRole('textbox', { name: 'Message' }), 'Move this box')
  await userEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(sent).toEqual([{ text: 'Move this box', ...more }]))
})

it('when an idle send races with a real busy state, does not ask and sends again with queue right away', async () => {
  const onSent = vi.fn()
  const sent: Schemas['SendMessageInput'][] = []
  server.use(http.post(apiUrl('/agents/sleep-agent/messages'), async ({ request }) => {
    const body = await request.json() as Schemas['SendMessageInput']; sent.push(body)
    if (!body.whenBusy) return HttpResponse.json({ error: { code: 'agent_busy', message: 'The Agent is replying; interrupt it or queue the message', details: { currentRunId: makeRun().id, queued: { interrupt: 0, normal: 1 } } } }, { status: 409 })
    const run = makeRun({ status: 'queued', whenBusy: body.whenBusy })
    return HttpResponse.json({ run, message: makeMessage({ text: body.text, run }) }, { status: 202 })
  }))
  renderWithQuery(<Composer agentId="sleep-agent" agentName="dev-helper" busy={false} disabled={false} maxMessageBytes={4096} onSent={onSent} />)
  await userEvent.type(screen.getByRole('textbox', { name: 'Message' }), 'Keep this work')
  await userEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(sent).toEqual([{ text: 'Keep this work' }, { text: 'Keep this work', whenBusy: 'queue' }]))
  await waitFor(() => expect(onSent).toHaveBeenCalledTimes(1))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(screen.getByLabelText('Message')).toHaveValue('')
})

it('a send error while busy is not retried; keeps the text and shows the error', async () => {
  const sent: Schemas['SendMessageInput'][] = []
  server.use(http.post(apiUrl('/agents/sleep-agent/messages'), async ({ request }) => {
    sent.push(await request.json() as Schemas['SendMessageInput'])
    return HttpResponse.json({ error: { code: 'internal_error', message: 'Something went wrong' } }, { status: 500 })
  }))
  renderWithQuery(<Composer agentId="sleep-agent" agentName="dev-helper" busy disabled={false} maxMessageBytes={4096} onSent={() => {}} />)
  await userEvent.type(screen.getByRole('textbox', { name: 'Message' }), 'Work while busy')
  await userEvent.click(screen.getByRole('button', { name: 'Queue' }))
  expect(await screen.findByText(/Internal server error/)).toBeInTheDocument()
  expect(sent).toEqual([{ text: 'Work while busy', whenBusy: 'queue' }])
  expect(screen.getByLabelText('Message')).toHaveValue('Work while busy')
})

it('when busy, Enter queues and ⌘/Ctrl+Enter sends as an interrupt; when an idle send finds the Agent busy, sends again as the chosen interrupt', async () => {
  const sent: Schemas['SendMessageInput'][] = []
  server.use(http.post(apiUrl('/agents/sleep-agent/messages'), async ({ request }) => {
    const body = await request.json() as Schemas['SendMessageInput']; sent.push(body)
    if (!body.whenBusy) return HttpResponse.json({ error: { code: 'agent_busy', message: 'The Agent is replying; interrupt it or queue the message', details: { currentRunId: makeRun().id, queued: { interrupt: 0, normal: 0 } } } }, { status: 409 })
    const run = makeRun({ status: 'queued', whenBusy: body.whenBusy })
    return HttpResponse.json({ run, message: makeMessage({ text: body.text, run }) }, { status: 202 })
  }))
  const view = renderWithQuery(<Composer agentId="sleep-agent" agentName="dev-helper" busy disabled={false} maxMessageBytes={4096} onSent={() => {}} />)
  const box = screen.getByRole('textbox', { name: 'Message' })
  await userEvent.type(box, 'Queue this after{Enter}')
  await waitFor(() => expect(sent).toEqual([{ text: 'Queue this after', whenBusy: 'queue' }]))
  await waitFor(() => expect(box).toHaveValue(''))
  await userEvent.type(box, 'Handle this first{Meta>}{Enter}{/Meta}')
  await waitFor(() => expect(sent.at(-1)).toEqual({ text: 'Handle this first', whenBusy: 'interrupt' }))
  await waitFor(() => expect(box).toHaveValue(''))
  await userEvent.type(box, 'Ctrl works too{Control>}{Enter}{/Control}')
  await waitFor(() => expect(sent.at(-1)).toEqual({ text: 'Ctrl works too', whenBusy: 'interrupt' }))

  view.rerender(<Composer agentId="sleep-agent" agentName="dev-helper" busy={false} disabled={false} maxMessageBytes={4096} onSent={() => {}} />)
  await waitFor(() => expect(box).toHaveValue(''))
  await userEvent.type(box, 'Thought it was idle{Meta>}{Enter}{/Meta}')
  await waitFor(() => expect(sent.slice(-2)).toEqual([{ text: 'Thought it was idle' }, { text: 'Thought it was idle', whenBusy: 'interrupt' }]))
})

// Unified floating composer card centered with the conversation stream.
const mountBar = (busy = false) => renderWithQuery(<Composer agentId="bar-agent" agentName="dev-helper" busy={busy} disabled={false} maxMessageBytes={4096} onSent={() => {}} stop={busy ? { onStop: () => {}, pending: false, retry: false } : undefined} />)

it('the composer dock floats cleanly on surface-canvas centered in a max-w-[960px] column', () => {
  mountBar()
  const bar = screen.getByRole('textbox', { name: 'Message' }).closest('[data-chat-bar]')
  expect(bar).toHaveClass('bg-surface-canvas')
  expect(bar).not.toHaveClass('border-t')
  expect(bar?.querySelector('[data-chat-bar-inner]')).toHaveClass('mx-auto', 'max-w-[960px]')
})

it('the unified card uses surface-elevated with hairline-strong border and subtle focus-within; the send button uses CTA tokens', () => {
  mountBar()
  const editor = screen.getByRole('textbox', { name: 'Message' })
  expect(editor.closest('[data-chat-input]')).toHaveClass('bg-surface-elevated', 'border', 'border-hairline-strong', 'rounded-2xl', 'focus-within:border-riso-blue/50')
  expect(screen.getByRole('button', { name: 'Send' })).toHaveClass('size-7', 'rounded-full', 'bg-cta-bg', 'text-cta-fg')
})

it('when idle the placeholder is “Message <Agent>” and keyboard hints stay in button tooltips instead of a permanent footer strip', () => {
  mountBar()
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveAttribute('placeholder', 'Message dev-helper')
  expect(screen.getByRole('button', { name: 'Send' })).toHaveAttribute('title', 'Send (Enter)')
  expect(screen.queryByText('new line')).toBeNull()
})

it('when busy with an empty input, shows the compact Stop button inside the toolbar without a permanent key-hint footer', () => {
  mountBar(true)
  expect(screen.queryByText('new line')).toBeNull()
  const stop = screen.getByRole('button', { name: 'Stop the current reply' })
  expect(stop).toHaveClass('size-7', 'rounded-full', 'bg-red', 'text-white')
  expect(screen.queryByRole('button', { name: 'Queue' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Interrupt and send' })).toBeNull()
})

it('when busy with a typed draft, keeps the Stop button visible and renders an explicit clickable Interrupt button beside Queue', async () => {
  const sent: Schemas['SendMessageInput'][] = []
  const onStop = vi.fn()
  server.use(http.post(apiUrl('/agents/busy-agent/messages'), async ({ request }) => {
    const body = await request.json() as Schemas['SendMessageInput']
    sent.push(body)
    const run = makeRun({ status: 'queued', whenBusy: body.whenBusy })
    return HttpResponse.json({ run, message: makeMessage({ text: body.text, run }) }, { status: 202 })
  }))
  renderWithQuery(
    <Composer
      agentId="busy-agent"
      agentName="dev-helper"
      busy
      disabled={false}
      maxMessageBytes={4096}
      onSent={() => {}}
      stop={{ onStop, pending: false, retry: false }}
    />,
  )
  const box = screen.getByRole('textbox', { name: 'Message' })
  await userEvent.type(box, 'Urgent fix')
  const stopButton = screen.getByRole('button', { name: 'Stop the current reply' })
  const interruptButton = screen.getByRole('button', { name: 'Interrupt and send' })
  const queueButton = screen.getByRole('button', { name: 'Queue' })
  expect(stopButton).toBeEnabled()
  expect(interruptButton).toBeEnabled()
  expect(queueButton).toBeEnabled()

  await userEvent.click(stopButton)
  expect(onStop).toHaveBeenCalledTimes(1)

  await userEvent.click(interruptButton)
  await waitFor(() => expect(sent).toEqual([{ text: 'Urgent fix', whenBusy: 'interrupt' }]))
  await waitFor(() => expect(box).toHaveValue(''))
})

it('preserves per-Agent draft text across unmount/remount and Agent switches, and clears it after sending', async () => {
  server.use(http.post(apiUrl('/agents/agent-a/messages'), async ({ request }) => {
    const body = await request.json() as Schemas['SendMessageInput']
    const run = makeRun({ status: 'starting', endedAt: null })
    return HttpResponse.json({ run, message: makeMessage({ text: body.text, run }) }, { status: 202 })
  }))
  const first = renderWithQuery(<Composer agentId="agent-a" agentName="alpha" busy={false} disabled={false} maxMessageBytes={4096} onSent={() => {}} />)
  await userEvent.type(screen.getByRole('textbox', { name: 'Message' }), 'Half typed for A')
  first.unmount()

  const second = renderWithQuery(<Composer agentId="agent-b" agentName="beta" busy={false} disabled={false} maxMessageBytes={4096} onSent={() => {}} />)
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('')
  await userEvent.type(screen.getByRole('textbox', { name: 'Message' }), 'Draft for B')
  second.unmount()

  const backToA = renderWithQuery(<Composer agentId="agent-a" agentName="alpha" busy={false} disabled={false} maxMessageBytes={4096} onSent={() => {}} />)
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Half typed for A')
  await userEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue(''))
  backToA.unmount()

  renderWithQuery(<Composer agentId="agent-a" agentName="alpha" busy={false} disabled={false} maxMessageBytes={4096} onSent={() => {}} />)
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('')
})

it('the queue tray docks directly on top of the unified composer card with no hardcoded side offsets', () => {
  renderWithQuery(<Composer agentId="bar-agent" agentName="dev-helper" busy disabled={false} maxMessageBytes={4096} imageLimits={{ maxCount: 4, maxImageBytes: 1024, maxTotalBytes: 4096 }} onSent={() => {}} queue={<section aria-label="A queued message">Queued · 1</section>} />)
  const slot = screen.getByRole('region', { name: 'A queued message' }).parentElement!
  expect(slot).not.toHaveClass('sm:pl-[50px]', 'sm:pr-[57px]')
  expect(slot.nextElementSibling).toContainElement(screen.getByRole('textbox', { name: 'Message' }))
})

it('switching Agents while a send is in flight clears only the sending Agent draft and keeps the new Agent draft intact', async () => {
  let release = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  server.use(
    http.post(apiUrl('/agents/agent-a/messages'), async ({ request }) => {
      const body = (await request.json()) as Schemas['SendMessageInput']
      await held
      const run = makeRun({ status: 'starting', endedAt: null })
      return HttpResponse.json({ run, message: makeMessage({ text: body.text, run }) }, { status: 202 })
    }),
  )
  const view = renderWithQuery(<Composer agentId="agent-a" agentName="alpha" busy={false} disabled={false} maxMessageBytes={4096} onSent={() => {}} />)
  await userEvent.type(screen.getByRole('textbox', { name: 'Message' }), 'Sending for A')
  await userEvent.click(screen.getByRole('button', { name: 'Send' }))

  // Switch to Agent B while Agent A's send request is still pending.
  view.rerender(<Composer agentId="agent-b" agentName="beta" busy={false} disabled={false} maxMessageBytes={4096} onSent={() => {}} />)
  await userEvent.type(screen.getByRole('textbox', { name: 'Message' }), 'Draft for B')

  release()
  await waitFor(() => {
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Draft for B')
  })

  // Switching back to Agent A confirms its sent draft was cleared.
  view.rerender(<Composer agentId="agent-a" agentName="alpha" busy={false} disabled={false} maxMessageBytes={4096} onSent={() => {}} />)
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('')
})

it('the key hints used elsewhere (the task node input) stay centered with secondary text and semantic surface-control keys', () => {
  renderWithQuery(<KeyHint />)
  const hint = screen.getByText('to queue', { selector: 'span' }).closest('p')!
  expect(hint).toHaveClass('justify-center', 'text-ink-500')
  expect(hint.querySelector('kbd')).toHaveClass('bg-surface-control', 'border-hairline-strong', 'font-mono')
  // The key names are also written as before (that they differ from the input area's Chinese “回车” (Enter) is checked in
  // src/zh-CN/features/chat/Composer.zh.test.tsx).
  expect(hint).toHaveTextContent('Enterto queue·Ctrl Enterto interrupt')
})

it('the input text is 15.5px on desktop and 16px on narrow screens (a smaller size makes iOS zoom the page on focus)', () => {
  mountBar()
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveClass('text-[15.5px]', 'max-nav:text-base')
})

it('keeps the single-line editor compact without leaking Textarea default py-3 and caps auto-resize height', async () => {
  const prevInnerHeight = window.innerHeight
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 500 })
  try {
    mountBar()
    const editor = screen.getByRole('textbox', { name: 'Message' })
    expect(editor).toHaveClass('min-h-[32px]', 'pt-2', 'pb-0.5', 'overflow-y-hidden')
    expect(editor).toHaveClass('[scrollbar-width:thin]', '[scrollbar-color:var(--scrollbar-thumb)_transparent]')
    expect(editor.parentElement).toHaveClass('overflow-hidden', 'rounded-t-[15px]')
    expect(editor).not.toHaveClass('py-3', 'min-h-16', 'overflow-y-auto')
    expect(editor.style.overflowY).toBe('hidden')
    // Simulate content that fits within the 130px cap: stays non-scrolling.
    let scrollHeight = 80
    Object.defineProperty(editor, 'scrollHeight', { configurable: true, get: () => scrollHeight })
    await userEvent.type(editor, 'a')
    expect(editor.style.height).toBe('80px')
    expect(editor.style.overflowY).toBe('hidden')
    // Simulate tall content and confirm height stays capped to 26% of a 500px viewport (130px) with scrolling enabled.
    scrollHeight = 400
    await userEvent.type(editor, 'b')
    expect(editor.style.height).toBe('130px')
    expect(editor.style.overflowY).toBe('auto')
    // Shrinking back below the cap hides vertical overflow again.
    scrollHeight = 55
    await userEvent.type(editor, '{Backspace}')
    expect(editor.style.height).toBe('55px')
    expect(editor.style.overflowY).toBe('hidden')
  } finally {
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: prevInnerHeight })
  }
})

it('rounds fractional one-line and multi-line heights upward so the composer is never shorter than its content', async () => {
  const realGetComputedStyle = window.getComputedStyle.bind(window)
  const styleSpy = vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
    const base = realGetComputedStyle(el, pseudo)
    if (el.tagName !== 'TEXTAREA') return base
    const overrides: Record<string, string> = {
      boxSizing: 'border-box',
      borderTopWidth: '0px',
      borderBottomWidth: '0px',
      paddingTop: '8px',
      paddingBottom: '2px',
      minHeight: '32px',
      maxHeight: '160px',
      lineHeight: '22.475px',
    }
    return new Proxy(base, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && prop in overrides) return overrides[prop]
        const value = Reflect.get(target, prop, receiver)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
  })
  try {
    mountBar()
    const editor = screen.getByRole('textbox', { name: 'Message' })
    let scrollHeight = 32
    Object.defineProperty(editor, 'scrollHeight', { configurable: true, get: () => scrollHeight })
    // 1 line = 22.475 + 10 = 32.475px -> integer scrollHeight is 32, but set height must be 33px.
    await userEvent.type(editor, 'a')
    expect(Number.parseFloat(editor.style.height)).toBeGreaterThanOrEqual(32.475)
    expect(editor.style.height).toBe('33px')
    expect(editor.style.overflowY).toBe('hidden')
    // 3 lines = 3 * 22.475 + 10 = 77.425px -> integer scrollHeight is 77, set height must be 78px.
    scrollHeight = 77
    await userEvent.type(editor, 'b')
    expect(Number.parseFloat(editor.style.height)).toBeGreaterThanOrEqual(77.425)
    expect(editor.style.height).toBe('78px')
    expect(editor.style.overflowY).toBe('hidden')
  } finally {
    styleSpy.mockRestore()
  }
})
