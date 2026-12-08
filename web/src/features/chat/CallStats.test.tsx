import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Schemas } from '@/api/client'
import { apiUrl, makeAgent, makeRun } from '@/test/api'
import { makeCall, makeCallStats } from '@/test/call-stats'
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

const line = () => screen.getByRole('button', { name: 'Figures of the latest model call of this reply; open for details' })

describe('model call figures under the message box', () => {
  it('shows the latest call: speed, time to first output, context of the window and output', async () => {
    await open(() => makeCallStats(RUN))
    await waitFor(() => expect(line()).toHaveTextContent('153 tok/s·TTFT 10.9s·ctx 17k/512k (3%)·out 421'))
    const meter = screen.getByRole('button', { name: 'Context 17k / 512k (3%)' })
    expect(meter.querySelector('[data-context-ring]')).toHaveAttribute('data-context-ring', 'calm')
  })

  it('shows — for what the CLI did not give, and the window the CLI states over the model list', async () => {
    await open(() => makeCallStats(RUN, [makeCall({ input: null, cacheRead: null, cacheWrite: null, output: null, context: 12_000, contextWindow: 1_048_576 })],
      { context: null, cacheRead: null }))
    await waitFor(() => expect(line()).toHaveTextContent('— tok/s·TTFT 10.9s·ctx 12k/1.05M (1%)·out —'))
  })

  it('turns the ring to a warning past 80% and danger past 95%', async () => {
    let context = 256_000
    const { emit } = await open(() => makeCallStats(RUN, [makeCall({ context })]))
    const ring = () => document.querySelector('[data-context-meter] [data-context-ring]')
    await waitFor(() => expect(ring()).toHaveAttribute('data-context-ring', 'calm'))
    expect(screen.getByRole('button', { name: 'Context 256k / 512k (50%)' })).toBeInTheDocument()
    context = 435_200
    await emit('run.call', { runId: RUN, call: makeCall({ context }) })
    await waitFor(() => expect(ring()).toHaveAttribute('data-context-ring', 'warning'))
    expect(screen.getByRole('button', { name: 'Context 435k / 512k (85%) · The context is nearly full' })).toBeInTheDocument()
    context = 496_640
    await emit('run.call', { runId: RUN, call: makeCall({ context }) })
    await waitFor(() => expect(ring()).toHaveAttribute('data-context-ring', 'danger'))
    expect(screen.getByRole('button', { name: 'Context 497k / 512k (97%) · The context is almost full; the CLI may compact the conversation' })).toBeInTheDocument()
  })

  it('reads the figures again on each call event, so the line follows the reply', async () => {
    let calls = [makeCall({ seq: 1, endedAt: null, output: null })]
    const { emit, reads } = await open(() => makeCallStats(RUN, calls))
    await waitFor(() => expect(line()).toHaveTextContent('— tok/s·TTFT 10.9s'))
    const before = reads.count
    calls = [makeCall({ seq: 1 })]
    await emit('run.call', { runId: RUN, call: calls[0] })
    await waitFor(() => expect(line()).toHaveTextContent('153 tok/s'))
    expect(reads.count).toBeGreaterThan(before)
  })

  it('opens the card: latest call, context bar, totals and the calls of the reply', async () => {
    const calls = [
      makeCall({ seq: 1, startedAt: '2026-12-08T10:00:00.000Z', firstTokenAt: '2026-12-08T10:00:02.000Z', endedAt: '2026-12-08T10:00:04.000Z', output: 100, input: 2_000, cacheRead: 14_000, cacheWrite: 0, context: 16_000 }),
      makeCall({ seq: 2, startedAt: '2026-12-08T10:00:05.000Z', firstTokenAt: '2026-12-08T10:00:06.000Z', endedAt: '2026-12-08T10:00:08.000Z', output: 300, input: 1_052, cacheRead: 16_000, cacheWrite: 0, context: 17_052 }),
    ]
    const { user } = await open(() => makeCallStats(RUN, calls, { replies: 3, calls: 7, durationMs: 41_230, context: 120_000, cacheRead: 90_000 }))
    await waitFor(() => expect(line()).toHaveTextContent('150 tok/s'))
    await user.click(line())
    const card = await screen.findByRole('dialog', { name: 'Latest call of this reply' })
    expect(card).toHaveTextContent('Call #2')
    expect(card).toHaveTextContent('150.0tok/s') // 300 out over 2 s
    expect(card).toHaveTextContent('end to end 100.0') // 300 out over 3 s
    expect(card).toHaveTextContent('3%')
    expect(card).toHaveTextContent('495k left of 512k')
    expect(card).toHaveTextContent('75.0%') // 90,000 of 120,000 read from the cache
    expect(card).toHaveTextContent('this call 93.8%')
    expect(card).toHaveTextContent('17,052 / 512k')
    expect(card).toHaveTextContent('new 1,052')
    expect(card).toHaveTextContent('cache 16,000 (93.8%)')
    expect(card).toHaveTextContent('3 replies · 7 calls · 41.23s in all')
    await user.click(within(card).getByRole('button', { name: 'Show calls' }))
    const rows = within(card).getAllByRole('row')
    expect(rows).toHaveLength(3)
    expect(rows[1]).toHaveTextContent('12.0s4.0s2k14k10050.0')
    expect(rows[2]).toHaveTextContent('21.0s3.0s1.1k16k300150')
  })

  it('opens the card when the pointer rests on the ring', async () => {
    const { user } = await open(() => makeCallStats(RUN, [makeCall({ context: 435_200 })]))
    const ring = await screen.findByRole('button', { name: 'Context 435k / 512k (85%) · The context is nearly full' })
    await user.hover(ring)
    const card = await screen.findByRole('dialog', { name: 'Latest call of this reply' })
    expect(card).toHaveTextContent('The context is nearly full')
    await user.unhover(ring)
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Latest call of this reply' })).toBeNull())
  })

  it('shows the call still writing as the latest one while the reply runs, and as not ended once it stopped', async () => {
    const calls = [makeCall({ seq: 1 }), makeCall({ seq: 2, startedAt: '2026-12-08T10:00:20.000Z', firstTokenAt: '2026-12-08T10:00:21.000Z', endedAt: null, output: null })]
    const running = { busy: true, currentRun: makeRun({ id: RUN, status: 'running', endedAt: null }) }
    const { user } = await open(() => makeCallStats(RUN, calls), 512_000, running)
    await waitFor(() => expect(line()).toHaveTextContent('— tok/s·TTFT 1.0s·ctx 17k/512k (3%)·out —'))
    await user.click(line())
    const card = await screen.findByRole('dialog', { name: 'Latest call of this reply' })
    expect(card).toHaveTextContent('Call #2')
    expect(card).toHaveTextContent('Still writing')
    await user.click(within(card).getByRole('button', { name: 'Show calls' }))
    expect(within(card).getAllByRole('row')[2]).toHaveTextContent('Still writing')
  })

  it('says a call of an ended reply that never ended did not end', async () => {
    const calls = [makeCall({ seq: 1 }), makeCall({ seq: 2, endedAt: null, output: null })]
    const { user } = await open(() => makeCallStats(RUN, calls))
    await user.click(await screen.findByRole('button', { name: 'Figures of the latest model call of this reply; open for details' }))
    const card = await screen.findByRole('dialog', { name: 'Latest call of this reply' })
    expect(card).not.toHaveTextContent('Still writing')
    await user.click(within(card).getByRole('button', { name: 'Show calls' }))
    expect(within(card).getAllByRole('row')[2]).toHaveTextContent('Did not end')
  })

  it('says how many calls the reply made when the CLI gave no figures for each, keeping the last known context', async () => {
    const earlier = makeCall({ seq: 4, context: 17_052 })
    const { user } = await open(() => makeCallStats(RUN, [], { replies: 2, calls: 5 }, { reportedCalls: 3, lastContextCall: earlier }))
    // The line is about this reply's calls: it has none. The ring keeps how full the context is, saying where from.
    await waitFor(() => expect(line()).toHaveTextContent('— tok/s·TTFT —·ctx —·out —'))
    expect(screen.getByRole('button', { name: 'Context 17k / 512k (3%), from an earlier call' })).toBeInTheDocument()
    await user.click(line())
    const card = await screen.findByRole('dialog', { name: 'Latest call of this reply' })
    expect(card).toHaveTextContent('This reply made 3 model calls; the CLI gave no figures for each.')
    expect(card).toHaveTextContent('Context nowfrom an earlier call')
    expect(card).toHaveTextContent('17,052 / 512k')
    expect(card).toHaveTextContent('2 replies · 5 calls')
    expect(within(card).queryByRole('button', { name: 'Show calls' })).toBeNull()
  })

  // Verify's case: the first call read 900 of 1,000 from the cache; the second gave input 999 and output 23 only.
  it('shows — for this call’s context and cache hit when it gave none, and the earlier call’s context as such', async () => {
    const earlier = makeCall({ seq: 1, input: 100, cacheRead: 900, cacheWrite: 0, context: 1_000, output: 20 })
    const partial = makeCall({ seq: 2, input: 999, cacheRead: null, cacheWrite: null, context: null, output: 23 })
    const { user } = await open(() => makeCallStats(RUN, [earlier, partial], { context: 1_000, cacheRead: 900 }, { lastContextCall: earlier }))
    await waitFor(() => expect(line()).toHaveTextContent('ctx —·out 23'))
    await user.click(line())
    const card = await screen.findByRole('dialog', { name: 'Latest call of this reply' })
    expect(card).toHaveTextContent('Call #2')
    expect(card).toHaveTextContent('this call —')
    expect(card).toHaveTextContent('90.0%') // the conversation's cache hit
    expect(card).not.toHaveTextContent('this call 90.0%')
    expect(card).toHaveTextContent('Context now' + 'from an earlier call')
    expect(card).toHaveTextContent('1,000 / 512k')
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
    await waitFor(() => expect(line()).toHaveTextContent('ctx 170k/200k (85%)'))
    await user.click(line())
    expect(await screen.findByRole('dialog', { name: 'Latest call of this reply' })).toHaveTextContent('30k left of 200k')
  })

  it('says so when the conversation has no call figures yet', async () => {
    const { user } = await open(() => ({ runId: null, calls: [], reportedCalls: null, lastContextCall: null, totals: { replies: 0, calls: 0, durationMs: null, context: null, cacheRead: null } }))
    await waitFor(() => expect(line()).toHaveTextContent('— tok/s·TTFT —·ctx —·out —'))
    expect(screen.getByRole('button', { name: 'No context figures yet' })).toBeInTheDocument()
    await user.click(line())
    expect(await screen.findByText('No model call figures in this conversation yet.')).toBeInTheDocument()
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

  it('shows the ring with the context and speed, and the card as a bottom sheet', async () => {
    const { user } = await open(() => makeCallStats(RUN))
    const row = await screen.findByRole('button', { name: 'Context 17k / 512k (3%) · Figures of the latest model call of this reply; open for details' })
    expect(row).toHaveTextContent('17k/512k · 3%·153 tok/s')
    expect(document.querySelector('[data-call-stats-line]')).toBeNull()
    await user.click(row)
    const sheet = await screen.findByRole('dialog', { name: 'Model calls' })
    expect(sheet).toHaveAttribute('data-bottom-sheet')
    expect(sheet).toHaveTextContent('Latest call of this reply')
  })
})
