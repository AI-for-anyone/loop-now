import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Schemas } from '@/api/client'
import { apiUrl, makeAgent } from '@/test/api'
import { makeCall, makeCallStats } from '@/test/call-stats'
import { renderChat } from '@/test/chat'

const RUN = '01a254fa-0000-7000-8000-0000000000aa'

const model = (contextWindow: number): Schemas['Model'] => ({ id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', reasoning: true, thinkingLevels: ['off'],
  defaultThinkingLevel: 'off', contextWindow, maxTokens: 64_000, input: ['text', 'image'] })

// The chat page of an Agent whose conversation has these call figures; reads counts how often they were read.
async function open(stats: () => Schemas['CallStats'], window = 512_000) {
  const reads = { count: 0 }
  const agent = makeAgent()
  const page = await renderChat({
    agent,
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
    expect(screen.getByRole('button', { name: 'Context 435k / 512k (85%)' })).toBeInTheDocument()
    context = 496_640
    await emit('run.call', { runId: RUN, call: makeCall({ context }) })
    await waitFor(() => expect(ring()).toHaveAttribute('data-context-ring', 'danger'))
    expect(screen.getByRole('button', { name: 'Context 497k / 512k (97%)' })).toBeInTheDocument()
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

  it('says so when the conversation has no call figures yet', async () => {
    const { user } = await open(() => ({ runId: null, calls: [], totals: { replies: 0, calls: 0, durationMs: null, context: null, cacheRead: null } }))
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
