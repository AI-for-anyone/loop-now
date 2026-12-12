import { render, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Schemas } from '@/api/client'
import { apiUrl, makeAgent, makeRun } from '@/test/api'
import { callFigures } from './call-stats'
import { ContextRing } from './CallStats'
import { callAt, makeCall, makeCallStats } from '@/test/call-stats'
import { renderChat } from '@/test/chat'

const RUN = '01a254fa-0000-7000-8000-0000000000aa'

const model = (contextWindow: number): Schemas['Model'] => ({ id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', reasoning: true, thinkingLevels: ['off'],
  defaultThinkingLevel: 'off', contextWindow, maxTokens: 64_000, input: ['text', 'image'] })

// The chat page of an Agent whose conversation has these call figures; reads counts how often they were read.
async function open(stats: () => Schemas['CallStats'], window = 512_000, status: Partial<Schemas['AgentStatus']> = {}) {
  const reads = { count: 0 }
  const agent = makeAgent()
  const page = await renderChat({
    agent,
    status,
    handlers: [
      http.get(apiUrl(`/agents/${agent.id}/call-stats`), () => {
        reads.count++
        return HttpResponse.json(stats())
      }),
      http.get(apiUrl('/model-providers/anthropic/models'), () => HttpResponse.json({ providerId: 'anthropic', models: [model(window)] })),
    ],
  })
  return { ...page, reads }
}

// The context ring in the message box's toolbar, by its accessible name.
const ring = (name: string) => screen.findByRole('button', { name })
const card = () => screen.findByRole('dialog', { name: 'Latest call of this reply' })
const noCard = () => waitFor(() => expect(screen.queryByRole('dialog', { name: 'Latest call of this reply' })).toBeNull())

describe('model call figures in the message box', () => {
  it('draws how full the context is as a slim ring just left of Send, the share in its name and tooltip, and no line under the box', async () => {
    await open(() => makeCallStats(RUN))
    const meter = await ring('Context 3% (17k / 512k)')
    // Nothing is written inside the ring; the share is in its name, its tooltip and the card.
    expect(meter.textContent).toBe('')
    expect(meter).toHaveAttribute('title', 'Context 3% (17k / 512k)')
    // A 16 px ring in a 28 px button, so it stays easy to hit.
    expect(meter).toHaveStyle({ width: '28px', height: '28px' })
    expect(meter.querySelector('[data-context-ring]')).toHaveStyle({ width: '16px', height: '16px' })
    expect(meter.querySelector('[data-context-ring]')).toHaveAttribute('data-context-ring', 'calm')
    expect(meter.closest('[data-chat-toolbar]')).not.toBeNull()
    expect(meter.nextElementSibling).toBe(screen.getByRole('button', { name: 'Send' }))
    expect(document.querySelectorAll('[data-context-meter]')).toHaveLength(1)
    expect(document.querySelector('[data-call-stats-line]')).toBeNull()
  })

  it('takes the window the CLI states over the model list', async () => {
    await open(() => makeCallStats(RUN, [makeCall({ input: null, cacheRead: null, cacheWrite: null, output: null, context: 12_000, contextWindow: 1_048_576 })],
      { context: null, cacheRead: null }))
    expect(await ring('Context 1% (12k / 1.05M)')).toHaveAttribute('title', 'Context 1% (12k / 1.05M)')
  })

  it('turns the ring to a warning past 80% and danger past 95%, following each call event', async () => {
    let context = 256_000
    const { emit, reads } = await open(() => makeCallStats(RUN, [makeCall({ context })]))
    const meter = () => document.querySelector('[data-context-meter]')!
    await ring('Context 50% (256k / 512k)')
    expect(meter().querySelector('[data-context-ring]')).toHaveAttribute('data-context-ring', 'calm')
    const before = reads.count
    context = 435_200
    await emit('run.call', { runId: RUN, call: makeCall({ context }) })
    await ring('Context 85% (435k / 512k) · The context is nearly full')
    expect(meter().querySelector('[data-context-ring]')).toHaveAttribute('data-context-ring', 'warning')
    expect(reads.count).toBeGreaterThan(before)
    context = 496_640
    await emit('run.call', { runId: RUN, call: makeCall({ context }) })
    await ring('Context 97% (497k / 512k) · The context is almost full; the CLI may compact the conversation')
    expect(meter().querySelector('[data-context-ring]')).toHaveAttribute('data-context-ring', 'danger')
  })

  it('opens the card on hover, keeps it while the pointer is on the card, and closes once the pointer leaves', async () => {
    const { user } = await open(() => makeCallStats(RUN, [makeCall({ context: 435_200 })]))
    const meter = await ring('Context 85% (435k / 512k) · The context is nearly full')
    await user.hover(meter)
    const opened = await card()
    expect(opened).toHaveTextContent('The context is nearly full')
    await user.unhover(meter)
    await user.hover(opened)
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(screen.getByRole('dialog', { name: 'Latest call of this reply' })).toBeInTheDocument()
    await user.unhover(opened)
    await noCard()
  })

  it('leaves the focus in the message box when a hover opened and closed the card', async () => {
    const { user } = await open(() => makeCallStats(RUN))
    const box = screen.getByRole('textbox', { name: 'Message' })
    await user.type(box, 'x')
    const meter = await ring('Context 3% (17k / 512k)')
    await user.hover(meter)
    await card()
    await user.unhover(meter)
    await noCard()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(box).toHaveFocus()
    await user.keyboard(' ')
    expect(box).toHaveValue('x ')
    expect(screen.queryByRole('dialog', { name: 'Latest call of this reply' })).toBeNull()
  })

  it('puts the focus back on the ring when Escape closes the card while the focus is inside it', async () => {
    const { user } = await open(() => makeCallStats(RUN))
    const meter = await ring('Context 3% (17k / 512k)')
    await user.click(meter)
    await user.click(within(await card()).getByRole('button', { name: 'Show calls' }))
    await user.keyboard('{Escape}')
    await noCard()
    await waitFor(() => expect(meter).toHaveFocus())
  })

  it('opens the card from the keyboard and closes it with Escape', async () => {
    const { user } = await open(() => makeCallStats(RUN))
    const meter = await ring('Context 3% (17k / 512k)')
    meter.focus()
    await user.keyboard('{Enter}')
    await card()
    expect(meter).toHaveFocus()
    await user.keyboard('{Escape}')
    await noCard()
    await user.keyboard(' ')
    await card()
    await user.keyboard('{Escape}')
    await noCard()
  })

  it('opens the card on a click: latest call, context bar, totals and the calls of the reply', async () => {
    const calls = [
      makeCall({ seq: 1, startedAt: '2026-12-08T10:00:00.000Z', firstTokenAt: '2026-12-08T10:00:02.000Z', endedAt: '2026-12-08T10:00:04.000Z', output: 100, input: 2_000, cacheRead: 14_000, cacheWrite: 0, context: 16_000 }),
      makeCall({ seq: 2, startedAt: '2026-12-08T10:00:05.000Z', firstTokenAt: '2026-12-08T10:00:06.000Z', endedAt: '2026-12-08T10:00:08.000Z', output: 300, input: 1_052, cacheRead: 16_000, cacheWrite: 0, context: 17_052 }),
    ]
    const { user } = await open(() => makeCallStats(RUN, calls, { replies: 3, calls: 7, durationMs: 41_230, context: 120_000, cacheRead: 90_000 }))
    await user.click(await ring('Context 3% (17k / 512k)'))
    const opened = await card()
    expect(opened).toHaveTextContent('Call #2')
    expect(opened).toHaveTextContent('150.0tok/s') // 300 out over 2 s
    expect(opened).toHaveTextContent('end to end 100.0') // 300 out over 3 s
    expect(opened).toHaveTextContent('3%')
    expect(opened).toHaveTextContent('495k left of 512k')
    expect(opened).toHaveTextContent('75.0%') // 90,000 of 120,000 read from the cache
    expect(opened).toHaveTextContent('this call 93.8%')
    expect(opened).toHaveTextContent('17,052 / 512k')
    expect(opened).not.toHaveTextContent('17,052 / 512k · 3%')
    expect(opened).toHaveTextContent('new 1,052')
    expect(opened).toHaveTextContent('cache 16,000 (93.8%)')
    expect(opened).toHaveTextContent('3 replies · 7 calls · 41.23s in all')
    await user.click(within(opened).getByRole('button', { name: 'Show calls' }))
    const rows = within(opened).getAllByRole('row')
    expect(rows).toHaveLength(3)
    expect(rows[1]).toHaveTextContent('12.0s4.0s2k14k10050.0')
    expect(rows[2]).toHaveTextContent('21.0s3.0s1.1k16k300150')
    // A second click on the ring closes the card it pinned open.
    await user.click(screen.getByRole('button', { name: 'Context 3% (17k / 512k)' }))
    await noCard()
  })

  it('shows the call still writing as the latest one while the reply runs, and as not ended once it stopped', async () => {
    const calls = [makeCall({ seq: 1 }), makeCall({ seq: 2, startedAt: '2026-12-08T10:00:20.000Z', firstTokenAt: '2026-12-08T10:00:21.000Z', endedAt: null, output: null })]
    const running = { busy: true, currentRun: makeRun({ id: RUN, status: 'running', endedAt: null }) }
    const { user } = await open(() => makeCallStats(RUN, calls), 512_000, running)
    await user.click(await ring('Context 3% (17k / 512k)'))
    const opened = await card()
    expect(opened).toHaveTextContent('Call #2')
    expect(opened).toHaveTextContent('Still writing')
    await user.click(within(opened).getByRole('button', { name: 'Show calls' }))
    expect(within(opened).getAllByRole('row')[2]).toHaveTextContent('Still writing')
  })

  it('says a call of an ended reply that never ended did not end', async () => {
    const calls = [makeCall({ seq: 1 }), makeCall({ seq: 2, endedAt: null, output: null })]
    const { user } = await open(() => makeCallStats(RUN, calls))
    await user.click(await ring('Context 3% (17k / 512k)'))
    const opened = await card()
    expect(opened).not.toHaveTextContent('Still writing')
    await user.click(within(opened).getByRole('button', { name: 'Show calls' }))
    expect(within(opened).getAllByRole('row')[2]).toHaveTextContent('Did not end')
  })

  it('says how many calls the reply made when the CLI gave no figures for each, keeping the last known context', async () => {
    const earlier = makeCall({ seq: 4, context: 17_052 })
    const { user } = await open(() => makeCallStats(RUN, [], { replies: 2, calls: 5 }, { reportedCalls: 3, lastContextCall: earlier }))
    // This reply has no calls kept; the ring keeps how full the context is, saying where from.
    const meter = await ring('Context 3% (17k / 512k), from an earlier call')
    expect(meter).toHaveAttribute('title', 'Context 3% (17k / 512k), from an earlier call')
    await user.click(meter)
    const opened = await card()
    expect(opened).toHaveTextContent('This reply made 3 model calls; the CLI gave no figures for each.')
    expect(opened).toHaveTextContent('Context nowfrom an earlier call')
    // The share the ring stands for is in the card too, so a phone (no tooltip) shows it.
    expect(opened).toHaveTextContent('17,052 / 512k · 3%')
    expect(opened).toHaveTextContent('2 replies · 5 calls')
    expect(within(opened).queryByRole('button', { name: 'Show calls' })).toBeNull()
  })

  // Verify's case: the first call read 900 of 1,000 from the cache; the second gave input 999 and output 23 only.
  it('shows — for this call’s context and cache hit when it gave none, and the earlier call’s context as such', async () => {
    const earlier = makeCall({ seq: 1, input: 100, cacheRead: 900, cacheWrite: 0, context: 1_000, output: 20 })
    const partial = makeCall({ seq: 2, input: 999, cacheRead: null, cacheWrite: null, context: null, output: 23 })
    const { user } = await open(() => makeCallStats(RUN, [earlier, partial], { context: 1_000, cacheRead: 900 }, { lastContextCall: earlier }))
    await user.click(await ring('Context 0.2% (1k / 512k), from an earlier call'))
    const opened = await card()
    expect(opened).toHaveTextContent('Call #2')
    expect(opened).toHaveTextContent('this call —')
    expect(opened).toHaveTextContent('90.0%') // the conversation's cache hit
    expect(opened).not.toHaveTextContent('this call 90.0%')
    expect(opened).toHaveTextContent('Context now' + 'from an earlier call')
    expect(opened).toHaveTextContent('1,000 / 512k · 0.2%')
  })

  it('names a share under one percent as it is and draws it as a dot', async () => {
    await open(() => makeCallStats(RUN, [makeCall({ context: 1_000 })]))
    const meter = await ring('Context 0.2% (1k / 512k)')
    expect(meter.textContent).toBe('')
    expect(meter.querySelector('[data-ring-arc]')).not.toBeNull()
  })

  it('takes the window of the model the call used, not the one the Agent runs now', async () => {
    const agent = makeAgent({ model: { provider: 'anthropic', modelId: 'tiny-32k' } })
    const { user } = await renderChat({
      agent,
      handlers: [
        http.get(apiUrl(`/agents/${agent.id}/call-stats`), () => HttpResponse.json(makeCallStats(RUN, [makeCall({ context: 170_000 })]))),
        http.get(apiUrl('/model-providers/anthropic/models'), () => HttpResponse.json({ providerId: 'anthropic', models: [model(200_000), { ...model(32_000), id: 'tiny-32k' }] })),
      ],
    })
    const meter = await ring('Context 85% (170k / 200k) · The context is nearly full')
    expect(meter.querySelector('[data-context-ring]')).toHaveAttribute('data-context-ring', 'warning')
    await user.click(meter)
    expect(await card()).toHaveTextContent('30k left of 200k')
  })

  // The person said /compact had no effect: the ring kept the call before it until the next reply.
  it('shows the context after a compaction at once, as estimated, and the calls before it as such', async () => {
    let compaction: Schemas['ContextCompactionStat'] | null = null
    const calls = [
      makeCall({ seq: 1, firstTokenAt: callAt(2_000), endedAt: callAt(4_000), context: 430_000 }),
      makeCall({ seq: 2, startedAt: callAt(5_000), firstTokenAt: callAt(6_000), endedAt: callAt(8_000), context: 440_000 }),
    ]
    const { emit, reads, user } = await open(() => makeCallStats(RUN, calls, {}, { compaction }))
    await ring('Context 86% (440k / 512k) · The context is nearly full')
    const before = reads.count
    compaction = { at: callAt(20_000), reason: 'manual', tokensBefore: 440_000, tokensAfter: 31_000 }
    await emit('context.compacted', { runId: null, compaction })
    const meter = await ring('Context 6% (31k / 512k, estimated after compaction)')
    expect(reads.count).toBeGreaterThan(before)
    expect(meter.querySelector('[data-context-ring]')).toHaveAttribute('data-context-ring', 'calm')
    await user.click(meter)
    const opened = await card()
    expect(opened.querySelector('[data-call-before-compaction]')).toHaveTextContent('before compaction')
    expect(opened).toHaveTextContent('Call #2')
    expect(opened).toHaveTextContent('Context now' + 'estimated after compaction')
    expect(opened).toHaveTextContent('31,000 / 512k · 6%')
    expect(opened.querySelector('[data-context-warning]')).toBeNull()
    await user.click(within(opened).getByRole('button', { name: 'Show calls' }))
    const rows = within(opened).getAllByRole('row')
    expect(rows.map((row) => row.hasAttribute('data-compaction-row'))).toEqual([false, false, false, true])
    expect(rows[3]).toHaveTextContent('Compacted')
  })

  it('says the context was compacted when the CLI gave no figure for after it, with a ring of its own', async () => {
    const calls = [makeCall({ seq: 1, context: 440_000 })]
    const { user } = await open(() => makeCallStats(RUN, calls, {}, { compaction: { at: callAt(20_000), reason: 'auto', tokensBefore: null, tokensAfter: null } }))
    const meter = await ring('Compacted; the new context shows after the next reply')
    expect(meter).toHaveAttribute('title', 'Compacted; the new context shows after the next reply')
    expect(meter.querySelector('[data-context-ring]')).toHaveAttribute('data-context-ring', 'compacted')
    expect(meter.querySelector('[data-ring-arc]')).toBeNull()
    await user.click(meter)
    const opened = await card()
    expect(opened.querySelector('[data-context-compacted]')).toHaveTextContent('Compacted; the new context shows after the next reply')
    expect(opened.querySelector('[data-context-missing]')).toBeNull()
    expect(opened.querySelector('[data-context-bar]')).toBeNull()
    expect(opened).toHaveTextContent('before compaction')
  })

  // Verify's case: the first reply's CLI gave no context; /compact gives the session's first figure.
  it('shows a compaction’s figure when no call of the conversation has given a context', async () => {
    const hello = makeCall({ seq: 1, input: null, cacheRead: null, cacheWrite: null, context: null, output: null })
    const compaction = { at: callAt(20_000), reason: 'manual', tokensBefore: 9_000, tokensAfter: 1_200 }
    const { user } = await open(() => ({ ...makeCallStats(RUN, [hello]), compaction }))
    const meter = await ring('Context 0.2% (1.2k / 512k, estimated after compaction)')
    await user.click(meter)
    const opened = await card()
    expect(opened).toHaveTextContent('Context now' + 'estimated after compaction')
    expect(opened).toHaveTextContent('1,200 / 512k · 0.2%')
    expect(opened.querySelector('[data-context-missing]')).toBeNull()
  })

  it('says a session with no reply yet was compacted', async () => {
    const compaction = { at: callAt(20_000), reason: 'manual', tokensBefore: null, tokensAfter: null }
    const { user } = await open(() => ({ runId: null, calls: [], reportedCalls: null, lastContextCall: null, compaction, totals: { replies: 0, calls: 0, durationMs: null, context: null, cacheRead: null } }))
    const meter = await ring('Compacted; the new context shows after the next reply')
    expect(meter.querySelector('[data-context-ring]')).toHaveAttribute('data-context-ring', 'compacted')
    await user.click(meter)
    expect(await screen.findByText('No model call figures in this conversation yet.')).toBeInTheDocument()
    expect(document.querySelector('[data-context-compacted]')).toHaveTextContent('Compacted; the new context shows after the next reply')
  })

  it('shows the track alone when the conversation has no call figures yet, and the card says so', async () => {
    const { user } = await open(() => ({ runId: null, calls: [], reportedCalls: null, lastContextCall: null, compaction: null, totals: { replies: 0, calls: 0, durationMs: null, context: null, cacheRead: null } }))
    const meter = await ring('No context figures yet')
    expect(meter.textContent).toBe('')
    expect(meter.querySelector('[data-context-ring]')).toHaveAttribute('data-context-ring', 'none')
    expect(meter.querySelector('[data-ring-arc]')).toBeNull()
    await user.click(meter)
    expect(await screen.findByText('No model call figures in this conversation yet.')).toBeInTheDocument()
  })
})

describe('the context ring', () => {
  const arc = (context: number) => {
    const { container } = render(<ContextRing figures={callFigures(makeCallStats(RUN, [makeCall({ context })]), true, () => 512_000)} />)
    return { ring: container.querySelector('[data-context-ring]'), arc: container.querySelector('[data-ring-arc]') }
  }

  it('draws no arc at 0%, unlike the dashed ring of an unknown share', () => {
    const { ring, arc: drawn } = arc(0)
    expect(ring!.textContent).toBe('')
    expect(ring).toHaveAttribute('data-context-ring', 'calm')
    expect(drawn).toBeNull()
  })

  // The arc's dash, the ring's length and the stroke (each round end reaches half a stroke past the dash).
  const drawn = (share: number) => {
    const { arc: circle } = arc(Math.round(share * 512_000))
    const [dash, length] = circle!.getAttribute('stroke-dasharray')!.split(' ').map(Number)
    return { dash, length, stroke: Number(circle!.getAttribute('stroke-width')) }
  }
  // What the round ends leave of the track between the arc's end and its start.
  const gap = (share: number) => {
    const { dash, length, stroke } = drawn(share)
    return length - dash - stroke
  }

  it('draws the arc with its round ends about as long as the share; a small share is a dot that grows with it', () => {
    const forty = drawn(0.4)
    expect((forty.dash + forty.stroke) / forty.length).toBeCloseTo(0.4, 1)
    const two = drawn(0.02).dash
    const small = drawn(0.002).dash
    expect(small).toBeGreaterThan(0)
    expect(small).toBeLessThan(two)
  })

  it('leaves a gap in the track short of 100%, so 97% does not read as full; 100% and past it close the ring', () => {
    expect(gap(0.97)).toBeGreaterThanOrEqual(1.5)
    expect(gap(0.999)).toBeGreaterThanOrEqual(1.5)
    expect(gap(0.85)).toBeGreaterThan(gap(0.97))
    for (const share of [1, 1.2]) {
      const full = drawn(share)
      expect(full.dash).toBeGreaterThanOrEqual(full.length)
    }
  })
})

describe('on a phone', () => {
  const defaultMatchMedia = window.matchMedia
  beforeEach(() => {
    window.matchMedia = ((query: string) => ({ matches: query.startsWith('(width <'), media: query, onchange: null, addListener: () => {}, removeListener: () => {},
      addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as typeof window.matchMedia
  })
  afterEach(() => {
    window.matchMedia = defaultMatchMedia
  })

  it('shows the ring just left of Send in the one-row composer, and the card as a bottom sheet', async () => {
    const { user } = await open(() => makeCallStats(RUN))
    const meter = await ring('Context 3% (17k / 512k)')
    expect(meter.textContent).toBe('')
    // A slightly larger ring than on a desktop, still nothing inside, in a 40 px button.
    expect(meter).toHaveStyle({ width: '40px', height: '40px' })
    expect(meter.querySelector('[data-context-ring]')).toHaveStyle({ width: '20px', height: '20px' })
    expect(meter.closest('[data-phone-composer]')).not.toBeNull()
    expect(meter.nextElementSibling).toBe(screen.getByRole('button', { name: 'Send' }))
    expect(document.querySelectorAll('[data-context-meter]')).toHaveLength(1)
    expect(document.querySelector('[data-call-stats-line]')).toBeNull()
    await user.click(meter)
    const sheet = await screen.findByRole('dialog', { name: 'Model calls' })
    expect(sheet).toHaveAttribute('data-bottom-sheet')
    expect(sheet).toHaveTextContent('Latest call of this reply')
  })
})
