import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, it, vi } from 'vitest'
import type { Schemas } from '@/api/client'
import { t } from '@/i18n'
import { apiUrl } from '@/test/api'
import { renderWithQuery } from '@/test/render'
import { acpStatus, codexStatus, runtimeStatus, withAllRuntimes } from '@/test/runtimes'
import { server } from '@/test/server'
import { RunnerPicker } from './RunnerPicker'

const justNow = () => new Date(Date.now() - 60_000).toISOString()

function setupRuntimes(quotas: Schemas['RuntimeQuota'][]) {
  server.use(
    http.get(apiUrl('/runtime-definitions'), () => HttpResponse.json(withAllRuntimes())),
    http.get(apiUrl('/model-providers'), () =>
      HttpResponse.json({
        providers: [
          { id: 'claude-code', name: 'Claude Code', runtime: 'claude-code', modelCount: 1 },
          { id: 'codex-cli', name: 'Codex', runtime: 'codex', modelCount: 1 },
          { id: 'antigravity-cli', name: 'Antigravity', runtime: 'antigravity', modelCount: 1 },
          { id: 'anthropic', name: 'Anthropic', runtime: 'pi', modelCount: 1 },
        ],
      } satisfies Schemas['ModelProviderList']),
    ),
    http.get(apiUrl('/runtimes'), () =>
      HttpResponse.json({
        runtimes: [
          runtimeStatus('pi'),
          runtimeStatus('claude-code', { version: '2.1.354' }),
          codexStatus({ version: '0.179.0' }),
          acpStatus('antigravity', { version: '1.5.20' }),
          acpStatus('grok', { version: '2.0.5', login: { state: 'logged_out', authMethod: null, subscriptionType: null } }),
        ],
      } satisfies Schemas['RuntimeList']),
    ),
    http.get(apiUrl('/runtime-quotas'), () => HttpResponse.json({ quotas } satisfies Schemas['RuntimeQuotaList'])),
  )
}

describe('RunnerPicker quota display', () => {
  it('shows weekly remaining quota with progress bar in the rail and keeps Pi version and Grok logged-out stamp', async () => {
    setupRuntimes([
      {
        runtime: 'claude-code',
        reading: false,
        reason: null,
        readAt: justNow(),
        windows: [
          { period: 'week', scope: null, detail: null, remainingPercent: 53, resetsAt: '2026-12-26T08:00:00Z' },
          { period: 'week', scope: 'Fable', detail: null, remainingPercent: 30, resetsAt: '2026-12-26T08:00:00Z' },
        ],
      },
      {
        runtime: 'codex',
        reading: false,
        reason: null,
        readAt: justNow(),
        windows: [{ period: 'week', scope: null, detail: null, remainingPercent: 79, resetsAt: '2026-12-28T00:00:00Z' }],
      },
      {
        runtime: 'antigravity',
        reading: false,
        reason: null,
        readAt: justNow(),
        windows: [
          { period: 'week', scope: 'Gemini Models', detail: 'Gemini 3 Pro', remainingPercent: 97, resetsAt: null },
          { period: 'week', scope: 'Claude and GPT models', detail: 'Claude Sonnet 4.6', remainingPercent: 100, resetsAt: null },
        ],
      },
      { runtime: 'grok', reading: false, reason: 'logged_out', readAt: null, windows: [] },
    ])

    const { container } = renderWithQuery(
      <RunnerPicker
        value={{ provider: 'claude-code', modelId: 'claude-opus-4-6' }}
        thinkingLevel={null}
        onChoose={vi.fn()}
        onThinkingChange={vi.fn()}
      />,
    )

    expect(await screen.findByText('53% left / wk')).toBeInTheDocument()
    expect(screen.getByText('79% left / wk')).toBeInTheDocument()
    expect(screen.getByText('97% left / wk')).toBeInTheDocument()
    expect(screen.getByText('1.5.2')).toBeInTheDocument()
    expect(screen.getByText(t.runtime.picker.problem.logged_out)).toBeInTheDocument()
    expect(container.querySelectorAll('[data-quota-bar]').length).toBe(3)
    expect(screen.getByRole('tablist').textContent).not.toMatch(/\bused\b/i)
  })

  it('marks low (<=20%) and empty (0%) quotas with non-colour cues in the rail', async () => {
    setupRuntimes([
      {
        runtime: 'claude-code',
        reading: false,
        reason: null,
        readAt: justNow(),
        windows: [{ period: 'week', scope: null, detail: null, remainingPercent: 8, resetsAt: null }],
      },
      {
        runtime: 'codex',
        reading: false,
        reason: null,
        readAt: justNow(),
        windows: [{ period: 'week', scope: null, detail: null, remainingPercent: 0, resetsAt: null }],
      },
    ])

    const { container } = renderWithQuery(
      <RunnerPicker
        value={{ provider: 'claude-code', modelId: 'claude-opus-4-6' }}
        thinkingLevel={null}
        onChoose={vi.fn()}
        onThinkingChange={vi.fn()}
      />,
    )

    expect(await screen.findByText('8% left / wk · Low')).toBeInTheDocument()
    expect(screen.getByText('0% left / wk · Out')).toBeInTheDocument()
    expect(container.querySelector('[data-quota-level="low"] svg')).toBeInTheDocument()
    expect(container.querySelector('[data-quota-level="empty"] svg')).toBeInTheDocument()
  })

  it('says how old figures are that a failed read left, instead of passing them off as current', async () => {
    setupRuntimes([
      {
        runtime: 'claude-code',
        reading: false,
        reason: 'read_failed',
        readAt: new Date(Date.now() - 26 * 3_600_000).toISOString(),
        windows: [{ period: 'week', scope: null, detail: null, remainingPercent: 8, resetsAt: null }],
      },
      {
        runtime: 'codex',
        reading: false,
        reason: null,
        readAt: justNow(),
        windows: [{ period: 'week', scope: null, detail: null, remainingPercent: 79, resetsAt: null }],
      },
    ])

    const { container } = renderWithQuery(
      <RunnerPicker
        value={{ provider: 'claude-code', modelId: 'claude-opus-4-6' }}
        thinkingLevel={null}
        onChoose={vi.fn()}
        onThinkingChange={vi.fn()}
      />,
    )

    expect(await screen.findByText('8% left / wk · 26h ago')).toBeInTheDocument()
    expect(container.querySelector('[data-quota-level="low"] svg')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /^Claude Code, 8% left \/ wk · Low · 26h ago/ })).toBeInTheDocument()
    expect(screen.getByText('79% left / wk')).toBeInTheDocument()
  })

  it('polls plain GET /runtime-quotas while any entry is reading and stops once reading is false', async () => {
    let calls = 0
    const refreshParams: Array<string | null> = []
    server.use(
      http.get(apiUrl('/runtime-definitions'), () => HttpResponse.json(withAllRuntimes())),
      http.get(apiUrl('/model-providers'), () =>
        HttpResponse.json({
          providers: [{ id: 'claude-code', name: 'Claude Code', runtime: 'claude-code', modelCount: 1 }],
        } satisfies Schemas['ModelProviderList']),
      ),
      http.get(apiUrl('/runtimes'), () =>
        HttpResponse.json({
          runtimes: [runtimeStatus('pi'), runtimeStatus('claude-code', { version: '2.1.354' })],
        } satisfies Schemas['RuntimeList']),
      ),
      http.get(apiUrl('/runtime-quotas'), ({ request }) => {
        calls += 1
        refreshParams.push(new URL(request.url).searchParams.get('refresh'))
        if (calls === 1) {
          return HttpResponse.json({
            quotas: [{ runtime: 'claude-code', reading: true, reason: null, readAt: null, windows: [] }],
          } satisfies Schemas['RuntimeQuotaList'])
        }
        return HttpResponse.json({
          quotas: [
            {
              runtime: 'claude-code',
              reading: false,
              reason: null,
              readAt: justNow(),
              windows: [{ period: 'week', scope: null, detail: null, remainingPercent: 64, resetsAt: null }],
            },
          ],
        } satisfies Schemas['RuntimeQuotaList'])
      }),
    )

    renderWithQuery(
      <RunnerPicker
        value={{ provider: 'claude-code', modelId: 'claude-opus-4-6' }}
        thinkingLevel={null}
        onChoose={vi.fn()}
        onThinkingChange={vi.fn()}
      />,
    )

    await waitFor(() => expect(screen.getByText('64% left / wk')).toBeInTheDocument(), { timeout: 3000 })
    expect(calls).toBe(2)
    expect(refreshParams).toEqual([null, null])
  })
})
