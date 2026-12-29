import { describe, expect, it } from 'vitest'
import type { Schemas } from '@/api/client'
import { foldQuota, formatQuotaPercent, groupQuotaScopes, primaryQuotaWindow, quotaLevel, staleQuotaAge, visibleQuotas } from './quota'

type RuntimeQuota = Schemas['RuntimeQuota']
type RuntimeQuotaWindow = Schemas['RuntimeQuotaWindow']

const win = (overrides: Partial<RuntimeQuotaWindow> = {}): RuntimeQuotaWindow => ({
  period: 'week',
  scope: null,
  detail: null,
  remainingPercent: 50,
  resetsAt: null,
  ...overrides,
})

const quota = (overrides: Partial<RuntimeQuota> = {}): RuntimeQuota => ({
  runtime: 'claude-code',
  reading: false,
  reason: null,
  readAt: '2026-12-22T07:40:00Z',
  windows: [],
  ...overrides,
})

describe('quota helpers', () => {
  it('classifies remaining percent into ok, low (<=20), and empty (<=0)', () => {
    expect(quotaLevel(100)).toBe('ok')
    expect(quotaLevel(21)).toBe('ok')
    expect(quotaLevel(20)).toBe('low')
    expect(quotaLevel(8)).toBe('low')
    expect(quotaLevel(1)).toBe('low')
    expect(quotaLevel(0)).toBe('empty')
    expect(quotaLevel(-5)).toBe('empty')
  })

  it('rounds and clamps remaining percent to 0-100', () => {
    expect(formatQuotaPercent(53.4)).toBe(53)
    expect(formatQuotaPercent(53.6)).toBe(54)
    expect(formatQuotaPercent(-3)).toBe(0)
    expect(formatQuotaPercent(112)).toBe(100)
  })

  it('judges the percentage it shows, so the same figure is never low in one place and fine in another', () => {
    for (const [left, shown, level] of [
      [20.6, 21, 'ok'],
      [20.4, 20, 'low'],
      [19.6, 20, 'low'],
      [0.3, 1, 'low'],
    ] as const) {
      expect(formatQuotaPercent(left)).toBe(shown)
      expect(quotaLevel(left)).toBe(level)
      expect(quotaLevel(shown)).toBe(level)
    }
  })

  it('never shows a limit that still has something left as 0%', () => {
    expect(formatQuotaPercent(0.3)).toBe(1)
    expect(quotaLevel(0.3)).toBe('low')
    expect(formatQuotaPercent(0)).toBe(0)
  })

  it('gives the age of figures that are not current: kept after a failed read, or read long ago', () => {
    const now = Date.parse('2026-12-22T08:00:00Z')
    const readAt = (minutes: number) => new Date(now - minutes * 60_000).toISOString()
    const windows = [win()]
    expect(staleQuotaAge(quota({ windows, readAt: readAt(4) }), now)).toBeNull()
    expect(staleQuotaAge(quota({ windows, readAt: readAt(6), reason: 'read_failed' }), now)).toBe('6m ago')
    expect(staleQuotaAge(quota({ windows, readAt: readAt(180), reading: true }), now)).toBe('3h ago')
    expect(staleQuotaAge(quota({ windows: [], readAt: null, reason: 'read_failed' }), now)).toBeNull()
    expect(staleQuotaAge(null, now)).toBeNull()
  })

  it('picks the overall weekly window first, then the lowest scoped weekly window, then other periods', () => {
    expect(primaryQuotaWindow(undefined)).toBeNull()
    expect(primaryQuotaWindow(quota({ windows: [] }))).toBeNull()

    const withOverall = quota({
      windows: [
        win({ period: 'week', scope: 'Fable', remainingPercent: 30 }),
        win({ period: 'week', scope: null, remainingPercent: 53 }),
        win({ period: 'five_hours', scope: null, remainingPercent: 82 }),
      ],
    })
    expect(primaryQuotaWindow(withOverall)?.remainingPercent).toBe(53)

    const scopedOnly = quota({
      runtime: 'antigravity',
      windows: [
        win({ period: 'week', scope: 'Gemini Models', remainingPercent: 97 }),
        win({ period: 'week', scope: 'Claude and GPT models', remainingPercent: 100 }),
      ],
    })
    expect(primaryQuotaWindow(scopedOnly)?.remainingPercent).toBe(97)

    const monthOnly = quota({
      runtime: 'grok',
      windows: [win({ period: 'month', scope: null, remainingPercent: 40 })],
    })
    expect(primaryQuotaWindow(monthOnly)?.period).toBe('month')
  })

  it('groups windows by scope in CLI order and preserves detail', () => {
    const rows = groupQuotaScopes([
      win({ period: 'week', scope: 'Gemini Models', detail: 'Gemini 3 Pro, Gemini 3 Flash', remainingPercent: 97 }),
      win({ period: 'five_hours', scope: 'Gemini Models', detail: null, remainingPercent: 100 }),
      win({ period: 'week', scope: 'Claude and GPT models', detail: 'Claude Sonnet 4.6', remainingPercent: 100 }),
    ])
    expect(rows).toHaveLength(2)
    expect(rows[0].scope).toBe('Gemini Models')
    expect(rows[0].detail).toBe('Gemini 3 Pro, Gemini 3 Flash')
    expect(rows[0].week?.remainingPercent).toBe(97)
    expect(rows[0].fiveHours?.remainingPercent).toBe(100)
    expect(rows[1].scope).toBe('Claude and GPT models')
    expect(rows[1].week?.remainingPercent).toBe(100)
    expect(rows[1].fiveHours).toBeNull()
  })

  it('omits not_found entries from visibleQuotas while keeping all other states', () => {
    const list = [
      quota({ runtime: 'claude-code', windows: [win({ remainingPercent: 53 })] }),
      quota({ runtime: 'codex', reason: 'not_found', readAt: null, windows: [] }),
      quota({ runtime: 'grok', reason: 'logged_out', readAt: null, windows: [] }),
      quota({ runtime: 'antigravity', reading: true, reason: null, readAt: null, windows: [] }),
    ]
    const visible = visibleQuotas(list)
    expect(visible.map((q) => q.runtime)).toEqual(['claude-code', 'grok', 'antigravity'])
  })

  it('heads a CLI with the week that covers everything and folds the rest in its order', () => {
    const week = win({ remainingPercent: 77 })
    const fable = win({ scope: 'Fable', remainingPercent: 40 })
    const five = win({ period: 'five_hours', remainingPercent: 90 })
    const fold = foldQuota([fable, five, week])
    expect(fold?.head).toBe(week)
    expect(fold?.folded).toEqual([
      { scope: null, detail: null, windows: [five] },
      { scope: 'Fable', detail: null, windows: [fable] },
    ])
  })

  it('heads a CLI whose limits all cover some models with its first week, and folds what the scope covers', () => {
    const gemini = win({ scope: 'Gemini Models', detail: 'Gemini 3 Pro', remainingPercent: 94 })
    const claude = win({ scope: 'Claude and GPT models', detail: 'Claude Sonnet', remainingPercent: 10 })
    const fold = foldQuota([gemini, claude])
    expect(fold?.head).toBe(gemini)
    expect(fold?.folded).toEqual([
      { scope: 'Gemini Models', detail: 'Gemini 3 Pro', windows: [] },
      { scope: 'Claude and GPT models', detail: 'Claude Sonnet', windows: [claude] },
    ])
  })

  it('never folds the only figure: the month, another period, then the five hours', () => {
    const month = win({ period: 'month' })
    const other = win({ period: 'other' })
    const five = win({ period: 'five_hours' })
    expect(foldQuota([five, other, month])?.head).toBe(month)
    expect(foldQuota([five, other])?.head).toBe(other)
    expect(foldQuota([five])).toEqual({ head: five, folded: [] })
    expect(foldQuota([win()])?.folded).toEqual([])
    expect(foldQuota([])).toBeNull()
  })

  it('keeps a second limit of the same scope and period in the fold', () => {
    const first = win({ remainingPercent: 60 })
    const second = win({ remainingPercent: 5 })
    expect(foldQuota([first, second])).toEqual({ head: first, folded: [{ scope: null, detail: null, windows: [second] }] })
  })
})
