import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Schemas } from '@/api/client'
import { t } from '@/i18n'
import { apiUrl } from '@/test/api'
import { renderRoutes } from '@/test/render'
import { withAllRuntimes } from '@/test/runtimes'
import { server } from '@/test/server'
import { statsFixture } from '@/test/stats-fixture'
import { StatsPage } from './StatsPage'

function renderStats(initialPath: string) {
  return renderRoutes([{ path: '/stats', element: <StatsPage /> }], initialPath)
}

function sampleStats(): Schemas['StatsReport'] {
  return statsFixture({
    web: { agentId: 'a1', projectId: null },
    server: { agentId: 'a2', projectId: null },
    manager: { agentId: 'a3', projectId: null },
    test: { agentId: 'a4', projectId: null },
    worker: { agentId: 'a5', projectId: null },
    cli: { agentId: 'a6', projectId: null },
  })
}

function setupStats(quotas: Schemas['RuntimeQuota'][], statsReport: Schemas['StatsReport'] = sampleStats()) {
  server.use(
    http.get(apiUrl('/runtime-definitions'), () => HttpResponse.json(withAllRuntimes())),
    http.get(apiUrl('/stats'), () => HttpResponse.json(statsReport)),
    http.get(apiUrl('/runtime-quotas'), () => HttpResponse.json({ quotas } satisfies Schemas['RuntimeQuotaList'])),
  )
}

type Window = Schemas['RuntimeQuotaWindow']

const limit = (overrides: Partial<Window>): Window => ({ period: 'week', scope: null, detail: null, remainingPercent: 77, resetsAt: null, ...overrides })

const read = (runtime: Schemas['AgentRuntime'], windows: Window[]): Schemas['RuntimeQuota'] => ({
  runtime,
  reading: false,
  reason: null,
  readAt: new Date(Date.now() - 60_000).toISOString(),
  windows,
})

const arrow = (name: string) => screen.getByRole('button', { name: t.stats.quotas.more(name) })

beforeEach(() => window.localStorage.clear())

describe('StatsPage runtime quotas block', () => {
  it('renders CLI quotas on the first tab with scopes, reset times, filter note, and omits not_found', async () => {
    setupStats([
      {
        runtime: 'claude-code',
        reading: false,
        reason: null,
        readAt: new Date(Date.now() - 2 * 60_000).toISOString(),
        windows: [
          { period: 'week', scope: null, detail: null, remainingPercent: 53, resetsAt: '2026-12-26T08:00:00Z' },
          { period: 'week', scope: 'Fable', detail: null, remainingPercent: 30, resetsAt: '2026-12-26T08:00:00Z' },
          { period: 'five_hours', scope: null, detail: null, remainingPercent: 82, resetsAt: '2026-12-22T10:30:00Z' },
        ],
      },
      {
        runtime: 'codex',
        reading: false,
        reason: 'not_found',
        readAt: null,
        windows: [],
      },
      {
        runtime: 'antigravity',
        reading: false,
        reason: null,
        readAt: new Date(Date.now() - 2 * 60_000).toISOString(),
        windows: [
          { period: 'week', scope: 'Gemini Models', detail: 'Gemini 3 Pro, Gemini 3 Flash', remainingPercent: 97, resetsAt: '2026-12-27T04:00:00Z' },
          { period: 'five_hours', scope: 'Gemini Models', detail: 'Gemini 3 Pro, Gemini 3 Flash', remainingPercent: 100, resetsAt: '2026-12-22T12:00:00Z' },
          { period: 'week', scope: 'Claude and GPT models', detail: 'Claude Sonnet 4.6, GPT-5.4', remainingPercent: 100, resetsAt: '2026-12-27T04:00:00Z' },
        ],
      },
      {
        runtime: 'grok',
        reading: false,
        reason: 'logged_out',
        readAt: null,
        windows: [],
      },
    ])

    const { container } = renderStats('/stats?tab=usage')

    expect(await screen.findByText('Local CLI plan left')).toBeInTheDocument()
    expect(screen.getByText('Logins on this computer; unaffected by project or period')).toBeInTheDocument()
    expect(screen.getByText('Claude Code')).toBeInTheDocument()
    expect(screen.getByText('53% left this week')).toBeInTheDocument()
    for (const folded of ['Fable', '30% left this week', '82% left (5h)', 'Gemini 3 Pro, Gemini 3 Flash', 'Claude and GPT models']) {
      expect(screen.queryByText(folded)).not.toBeInTheDocument()
    }
    expect(screen.getByText('97% left this week')).toBeInTheDocument()
    expect(screen.getByText('Gemini Models')).toBeInTheDocument()
    const user = userEvent.setup()
    await user.click(arrow('Claude Code'))
    await user.click(arrow('Antigravity'))
    expect(screen.getByText('Fable')).toBeInTheDocument()
    expect(screen.getByText('30% left this week')).toBeInTheDocument()
    expect(screen.getByText('82% left (5h)')).toBeInTheDocument()
    expect(screen.getByText('Antigravity')).toBeInTheDocument()
    expect(screen.getByText('Gemini Models')).toBeInTheDocument()
    expect(screen.getByText('Gemini 3 Pro, Gemini 3 Flash')).toBeInTheDocument()
    expect(screen.getByText('Claude and GPT models')).toBeInTheDocument()
    expect(screen.getByText('Grok')).toBeInTheDocument()
    expect(screen.getByText('Not signed in on this computer; sign in from a terminal to check.')).toBeInTheDocument()
    // not_found CLI is omitted
    expect(screen.queryByText('Codex')).not.toBeInTheDocument()
    expect(container.textContent).not.toMatch(/\bused\b/i)
  })

  it('does not fetch /runtime-quotas when another stats tab is open', async () => {
    let quotaCalls = 0
    server.use(
      http.get(apiUrl('/runtime-definitions'), () => HttpResponse.json(withAllRuntimes())),
      http.get(apiUrl('/stats'), () => HttpResponse.json(sampleStats())),
      http.get(apiUrl('/runtime-quotas'), () => {
        quotaCalls += 1
        return HttpResponse.json({ quotas: [] } satisfies Schemas['RuntimeQuotaList'])
      }),
    )

    renderStats('/stats?tab=reliability')

    expect(await screen.findByText('Completion rate')).toBeInTheDocument()
    expect(quotaCalls).toBe(0)
  })

  it('marks low (<=20%) and empty (0%) with badges and shows stale warning on read_failed with kept windows', async () => {
    setupStats([
      {
        runtime: 'claude-code',
        reading: false,
        reason: null,
        readAt: new Date(Date.now() - 60_000).toISOString(),
        windows: [{ period: 'week', scope: null, detail: null, remainingPercent: 8, resetsAt: null }],
      },
      {
        runtime: 'codex',
        reading: false,
        reason: 'read_failed',
        readAt: new Date(Date.now() - 10 * 60_000).toISOString(),
        windows: [{ period: 'week', scope: null, detail: null, remainingPercent: 0, resetsAt: null }],
      },
      {
        runtime: 'grok',
        reading: false,
        reason: 'no_plan',
        readAt: null,
        windows: [],
      },
      {
        runtime: 'antigravity',
        reading: false,
        reason: 'version_unsupported',
        readAt: null,
        windows: [],
      },
    ])

    const { container } = renderStats('/stats?tab=usage')

    expect(await screen.findByText('8% left this week')).toBeInTheDocument()
    expect(screen.getByText('Low')).toBeInTheDocument()
    expect(screen.getByText('0% left this week')).toBeInTheDocument()
    expect(screen.getByText('None left')).toBeInTheDocument()
    expect(screen.getByText(/Refresh failed; showing figures from/)).toBeInTheDocument()
    expect(screen.getByText('This sign-in has no periodic plan limits.')).toBeInTheDocument()
    expect(screen.getByText('The installed version is too old to report plan limits.')).toBeInTheDocument()
    expect(container.querySelector('[data-quota-level="low"] svg')).toBeInTheDocument()
    expect(container.querySelector('[data-quota-level="empty"] svg')).toBeInTheDocument()
  })

  it('dates a reset the weekday alone would misplace, marks a low 5-hour limit by more than colour, and shows every limit', async () => {
    const reset = new Date(Date.now() + 20 * 86_400_000)
    setupStats([
      {
        runtime: 'grok',
        reading: false,
        reason: null,
        readAt: new Date(Date.now() - 60_000).toISOString(),
        windows: [{ period: 'month', scope: null, detail: null, remainingPercent: 40, resetsAt: reset.toISOString() }],
      },
      {
        runtime: 'codex',
        reading: false,
        reason: null,
        readAt: new Date(Date.now() - 60_000).toISOString(),
        windows: [
          { period: 'five_hours', scope: null, detail: null, remainingPercent: 14, resetsAt: null },
          { period: 'week', scope: null, detail: null, remainingPercent: 79, resetsAt: null },
          { period: 'other', scope: null, detail: null, remainingPercent: 33, resetsAt: null },
        ],
      },
    ])

    renderStats('/stats?tab=usage')

    expect(await screen.findByText(t.stats.quotas.resetsDate(reset.toISOString()))).toBeInTheDocument()
    await userEvent.click(arrow('Codex'))
    expect(screen.getByText('Low').parentElement?.querySelector('svg')).toBeInTheDocument()
    expect(screen.getByText('14% left (5h)', { exact: false })).toBeInTheDocument()
    expect(screen.getByText('79% left this week')).toBeInTheDocument()
    expect(screen.getByText('33% left')).toBeInTheDocument()
  })

  it('never colours a bar as low without the mark beside its figure', async () => {
    setupStats([
      {
        runtime: 'antigravity',
        reading: false,
        reason: null,
        readAt: new Date(Date.now() - 60_000).toISOString(),
        windows: [
          { period: 'week', scope: 'Gemini Models', detail: null, remainingPercent: 20.4, resetsAt: null },
          { period: 'five_hours', scope: 'Gemini Models', detail: null, remainingPercent: 20.4, resetsAt: null },
          { period: 'week', scope: 'Claude and GPT models', detail: null, remainingPercent: 20.6, resetsAt: null },
          { period: 'five_hours', scope: 'Claude and GPT models', detail: null, remainingPercent: 20.6, resetsAt: null },
        ],
      },
    ])

    const { container } = renderStats('/stats?tab=usage')

    expect(await screen.findByText('20% left this week')).toBeInTheDocument()
    await userEvent.click(arrow('Antigravity'))
    expect(screen.getByText('21% left this week')).toBeInTheDocument()
    expect(container.querySelectorAll('.bg-attention')).toHaveLength(2)
    expect(container.querySelectorAll('[data-quota-level="low"] svg')).toHaveLength(2)
    expect(container.querySelectorAll('.bg-riso-blue')).toHaveLength(2)
  })

  it('sends one refresh=true call on Refresh and then polls plain GET until reading is false', async () => {
    const requests: Array<string | null> = []
    let afterRefreshPolls = 0
    server.use(
      http.get(apiUrl('/runtime-definitions'), () => HttpResponse.json(withAllRuntimes())),
      http.get(apiUrl('/stats'), () => HttpResponse.json(sampleStats())),
      http.get(apiUrl('/runtime-quotas'), ({ request }) => {
        const refresh = new URL(request.url).searchParams.get('refresh')
        requests.push(refresh)
        if (refresh === 'true') {
          return HttpResponse.json({
            quotas: [
              {
                runtime: 'claude-code',
                reading: true,
                reason: null,
                readAt: new Date(Date.now() - 5 * 60_000).toISOString(),
                windows: [{ period: 'week', scope: null, detail: null, remainingPercent: 53, resetsAt: null }],
              },
            ],
          } satisfies Schemas['RuntimeQuotaList'])
        }
        if (requests.includes('true')) {
          afterRefreshPolls += 1
          return HttpResponse.json({
            quotas: [
              {
                runtime: 'claude-code',
                reading: false,
                reason: null,
                readAt: new Date().toISOString(),
                windows: [{ period: 'week', scope: null, detail: null, remainingPercent: 48, resetsAt: null }],
              },
            ],
          } satisfies Schemas['RuntimeQuotaList'])
        }
        return HttpResponse.json({
          quotas: [
            {
              runtime: 'claude-code',
              reading: false,
              reason: null,
              readAt: new Date(Date.now() - 5 * 60_000).toISOString(),
              windows: [{ period: 'week', scope: null, detail: null, remainingPercent: 53, resetsAt: null }],
            },
          ],
        } satisfies Schemas['RuntimeQuotaList'])
      }),
    )

    const user = userEvent.setup()
    renderStats('/stats?tab=usage')

    expect(await screen.findByText('53% left this week')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Refresh' }))

    await waitFor(() => expect(screen.getByText('48% left this week')).toBeInTheDocument(), { timeout: 3000 })
    expect(requests).toEqual([null, 'true', null])
    expect(afterRefreshPolls).toBe(1)
  })

  it('gives an arrow only to a CLI with something folded', async () => {
    setupStats([
      read('claude-code', [limit({}), limit({ period: 'five_hours', remainingPercent: 82 })]),
      read('codex', [limit({ remainingPercent: 90 })]),
      read('grok', [limit({ period: 'five_hours', remainingPercent: 61 })]),
    ])
    renderStats('/stats?tab=usage')

    expect(await screen.findByText('90% left this week')).toBeInTheDocument()
    expect(screen.getByText('61% left (5h)')).toBeInTheDocument()
    expect(arrow('Claude Code')).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('button', { name: t.stats.quotas.more('Codex') })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: t.stats.quotas.more('Grok') })).not.toBeInTheDocument()
  })

  it('says on the folded line which folded limits are low or used up, and leaves it to their own lines once open', async () => {
    setupStats([
      read('claude-code', [limit({}), limit({ period: 'five_hours', remainingPercent: 8 }), limit({ scope: 'Fable', remainingPercent: 0 })]),
      read('codex', [limit({ remainingPercent: 90 }), limit({ period: 'five_hours', remainingPercent: 0.3 })]),
      read('antigravity', [
        limit({ scope: 'Gemini Models', remainingPercent: 94 }),
        limit({ scope: 'Claude and GPT models', period: 'five_hours', remainingPercent: 0 }),
      ]),
    ])
    renderStats('/stats?tab=usage')

    expect(await screen.findByText('5-hour limit low: 8%')).toBeInTheDocument()
    expect(screen.getByText('Fable: none left')).toBeInTheDocument()
    expect(screen.getByText('5-hour limit low: 1%')).toBeInTheDocument()
    expect(screen.getByText('Claude and GPT models, 5-hour limit: none left')).toBeInTheDocument()

    await userEvent.click(arrow('Claude Code'))
    expect(screen.queryByText('5-hour limit low: 8%')).not.toBeInTheDocument()
    expect(screen.queryByText('Fable: none left')).not.toBeInTheDocument()
    expect(screen.getByText('8% left (5h)')).toBeInTheDocument()
    expect(screen.getByText('0% left this week')).toBeInTheDocument()
  })

  it('keeps an opened CLI open in this browser, and the others folded', async () => {
    setupStats([
      read('claude-code', [limit({}), limit({ period: 'five_hours', remainingPercent: 82 })]),
      read('codex', [limit({ remainingPercent: 90 }), limit({ period: 'five_hours', remainingPercent: 61 })]),
    ])
    const first = renderStats('/stats?tab=usage')
    await screen.findByText('90% left this week')
    await userEvent.click(arrow('Codex'))
    const opened = document.getElementById(arrow('Codex').getAttribute('aria-controls') ?? '')
    expect(within(opened!).getByText('61% left (5h)')).toBeInTheDocument()
    first.unmount()

    const second = renderStats('/stats?tab=usage')
    expect(await screen.findByText('61% left (5h)')).toBeInTheDocument()
    expect(arrow('Codex')).toHaveAttribute('aria-expanded', 'true')
    expect(arrow('Claude Code')).toHaveAttribute('aria-expanded', 'false')
    await userEvent.click(arrow('Codex'))
    second.unmount()

    renderStats('/stats?tab=usage')
    await screen.findByText('90% left this week')
    expect(screen.queryByText('61% left (5h)')).not.toBeInTheDocument()
  })

  it('opens and folds when the browser keeps nothing', async () => {
    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied')
    })
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied')
    })
    try {
      setupStats([read('claude-code', [limit({}), limit({ period: 'five_hours', remainingPercent: 82 })])])
      renderStats('/stats?tab=usage')
      await screen.findByText('77% left this week')
      expect(screen.queryByText('82% left (5h)')).not.toBeInTheDocument()
      await userEvent.click(arrow('Claude Code'))
      expect(screen.getByText('82% left (5h)')).toBeInTheDocument()
    } finally {
      getItem.mockRestore()
      setItem.mockRestore()
    }
  })
})
