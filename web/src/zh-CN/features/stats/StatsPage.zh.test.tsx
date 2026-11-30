import { fireEvent, screen, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import type { Schemas } from '@/api/client'
import { routes } from '@/app/routes'
import { apiUrl, makeAgent } from '@/test/api'
import { renderRoutes } from '@/test/render'
import { server } from '@/test/server'
import { baseHandlers } from '@/test/shell'
import { statsFixture, type StatsAgentName, type StatsAgentRef } from '@/test/stats-fixture'

const NAMES: StatsAgentName[] = ['web', 'server', 'manager', 'test', 'worker', 'cli']
const WAN = 10_000
const region = (name: string) => screen.getByRole('region', { name })

// Builds a Chinese stats report at the “亿” (100M) scale so cards, charts, tooltips and tables exercise both “万” and “亿”.
function yiStatsReport(refs: Record<StatsAgentName, StatsAgentRef>): Schemas['StatsReport'] {
  const base = statsFixture(refs)
  const dailyOrigins = [
    { console: 0, inboxReminder: 0, sleepWake: 0, task: 0, other: 0 },
    { console: 3_000 * WAN, inboxReminder: 1_500 * WAN, sleepWake: 1_000 * WAN, task: 238 * WAN, other: 0 },
    { console: 40_000 * WAN, inboxReminder: 80_000 * WAN, sleepWake: 10_000 * WAN, task: 50_000 * WAN, other: 0 },
    { console: 12_875 * WAN, inboxReminder: 20_000 * WAN, sleepWake: 3_586 * WAN, task: 14_102 * WAN, other: 55.8 * WAN },
    { console: 45_000 * WAN, inboxReminder: 45_000 * WAN, sleepWake: 15_000 * WAN, task: 45_000 * WAN, other: 0 },
    { console: 12_000 * WAN, inboxReminder: 20_000 * WAN, sleepWake: 5_000 * WAN, task: 10_678 * WAN, other: 0 },
    { console: 1_500 * WAN, inboxReminder: 1_500 * WAN, sleepWake: 292 * WAN, task: 1_207 * WAN, other: 0 },
  ]
  const total = 439_305 * WAN
  const cacheRead = 424_318 * WAN
  const input = 430_183 * WAN - cacheRead
  const output = 4_500 * WAN
  const cacheWrite = total - input - cacheRead - output

  return {
    ...base,
    tokens: {
      totals: { input, output, cacheRead, cacheWrite, total },
      cacheHitRate: cacheRead / (input + cacheRead),
      byModel: [
        { provider: 'anthropic', model: 'claude-opus-5-5', total: 288_223 * WAN },
        { provider: 'google', model: 'gemini-4-neon', total: 84_192 * WAN },
        { provider: 'openai-codex', model: 'gpt-6.2-astra', total: 40_720 * WAN },
        { provider: 'anthropic', model: 'claude-fable-5-2', total: 20_082 * WAN },
      ],
      series: dailyOrigins.map((b) => b.console + b.inboxReminder + b.sleepWake + b.task + b.other),
    },
    byOrigin: {
      totals: {
        console: dailyOrigins.reduce((sum, b) => sum + b.console, 0),
        inboxReminder: dailyOrigins.reduce((sum, b) => sum + b.inboxReminder, 0),
        sleepWake: 34_878 * WAN,
        task: dailyOrigins.reduce((sum, b) => sum + b.task, 0),
        other: dailyOrigins.reduce((sum, b) => sum + b.other, 0),
      },
      unrequestedShare: 0.08,
      series: dailyOrigins,
    },
    wakes: [
      { ...refs.web, name: 'loop-now-web', count: 140, tokens: 22_044 * WAN, avgTokens: 157 * WAN, avgIntervalSeconds: 38 * 60 },
      { ...refs.server, name: 'loop-now-server', count: 62, tokens: 8_378 * WAN, avgTokens: 135 * WAN, avgIntervalSeconds: 3600 },
      { ...refs.manager, name: 'leader', count: 8, tokens: 1_445 * WAN, avgTokens: 181 * WAN, avgIntervalSeconds: 6 * 3600 },
      { ...refs.cli, name: 'cli', count: 8, tokens: 667 * WAN, avgTokens: 83.3 * WAN, avgIntervalSeconds: 2 * 3600 },
    ],
    context: {
      ...base.context,
      avgInputPerCall: 102 * WAN,
      compactions: 0,
      agents: [
        { ...refs.web, name: 'loop-now-main', calls: 120, avgInputPerCall: 446 * WAN, compactions: 0 },
        { ...refs.cli, name: 'cli', calls: 10, avgInputPerCall: 9_999, compactions: 0 },
      ],
    },
    agents: [
      { ...base.agents[0], name: 'loop-now-web', wakes: 140, wakeTokens: 22_044 * WAN, avgContext: 102 * WAN, tokens: 288_223 * WAN },
      { ...base.agents[1], name: 'loop-now-server', wakes: 62, wakeTokens: 8_378 * WAN, avgContext: 9_999, tokens: 84_192 * WAN },
    ],
  }
}

function renderZhStats({ path = '/stats', report }: { path?: string; report?: (refs: Record<StatsAgentName, StatsAgentRef>) => Schemas['StatsReport'] } = {}) {
  const agents = NAMES.map((name) => makeAgent({ name }))
  const refs = Object.fromEntries(agents.map((a) => [a.name, { agentId: a.id, projectId: a.projectId }])) as Record<StatsAgentName, StatsAgentRef>
  server.use(
    http.get(apiUrl('/stats'), () => HttpResponse.json(report ? report(refs) : yiStatsReport(refs))),
    ...baseHandlers(agents),
  )
  return renderRoutes(routes, path)
}

describe('Stats page Chinese token units', () => {
  it('formats 亿-scale token counts across the key-metric strip, chart axis, bar tops, tooltip, wakes, context and model cards', async () => {
    renderZhStats()

    const kpis = await screen.findByRole('region', { name: '关键指标' })
    const cell = (label: string) => within(kpis).getByText(label).parentElement!.parentElement!
    expect(cell('token 合计')).toHaveTextContent('43.9 亿')
    expect(cell('无人要求的消耗')).toHaveTextContent('定时唤醒 218 次，3.5 亿')
    expect(cell('每次回复平均上下文')).toHaveTextContent('102 万')
    expect(cell('缓存命中率')).toHaveTextContent('缓存读 42.4 亿 / 输入 43 亿')

    const origins = region('每天用量，按谁触发')
    expect(within(origins).getByText('token')).toBeInTheDocument()
    expect(within(origins).queryByText('token（万）')).toBeNull()
    const originsSvg = origins.querySelector('svg[width]')!
    const yTicks = [...originsSvg.querySelectorAll('text[text-anchor="end"]')].map((el) => el.textContent)
    expect(yTicks).toEqual(['0', '5 亿', '10 亿', '15 亿', '20 亿'])
    const barTops = [...originsSvg.querySelectorAll('text[font-weight="700"]')].map((el) => el.textContent)
    expect(barTops).toEqual(['5,738 万', '18 亿', '5.1 亿', '15 亿', '4.8 亿', '4,499 万'])

    // Move keyboard focus to bucket index 3 (“5.1 亿” total) and check the tooltip uses the same formatter.
    const chart = within(origins).getByRole('group')
    fireEvent.keyDown(chart, { key: 'Home' })
    fireEvent.keyDown(chart, { key: 'ArrowRight' })
    fireEvent.keyDown(chart, { key: 'ArrowRight' })
    fireEvent.keyDown(chart, { key: 'ArrowRight' })
    const tip = within(origins).getByRole('tooltip')
    expect(tip).toHaveTextContent('1.3 亿你发的消息')
    expect(tip).toHaveTextContent('3,586 万定时唤醒')
    expect(tip).toHaveTextContent('3.4 亿Agent 互相提醒 / 任务')
    expect(tip).toHaveTextContent('55.8 万其他')
    expect(tip).toHaveTextContent('5.1 亿合计')

    const wakes = region('谁在睡醒后烧钱')
    expect(wakes).toHaveTextContent('定时唤醒 218 次，共 3.3 亿')
    expect(wakes).toHaveTextContent('loop-now-web')
    expect(wakes).toHaveTextContent('每 38 分钟醒一次，每次 157 万')
    expect(wakes).toHaveTextContent('2.2 亿')
    expect(wakes).toHaveTextContent('8,378 万')
    expect(wakes).toHaveTextContent('667 万')

    const context = region('每次回复吃多少上下文')
    expect(within(context).getByText('每次模型调用送进去的输入，含缓存读（token）')).toBeInTheDocument()
    expect(context).toHaveTextContent('446 万')
    expect(context).toHaveTextContent('9,999 token')

    const modelCost = region('模型与花费')
    expect(modelCost).toHaveTextContent('claude-opus-5-528.8 亿')
    expect(modelCost).toHaveTextContent('gemini-4-neon8.4 亿')
    expect(modelCost).toHaveTextContent('gpt-6.2-astra4.1 亿')
    expect(modelCost).toHaveTextContent('claude-fable-5-22 亿')
  })

  it('widens the y-axis gutter for mixed 万 and 亿 ticks and formats HealthCard cells in 亿', async () => {
    const { unmount } = renderZhStats({
      report: (refs) => {
        const report = yiStatsReport(refs)
        const series = report.byOrigin.series.map((_, i) => ({
          console: i === 0 ? 4_500 : i === 2 ? 14_000 * WAN : 4_000 * WAN,
          inboxReminder: 0,
          sleepWake: 0,
          task: 0,
          other: 0,
        }))
        return { ...report, byOrigin: { ...report.byOrigin, series } }
      },
    })
    const origins = await screen.findByRole('region', { name: '每天用量，按谁触发' })
    const mixedTick = within(origins).getByText('5,000 万')
    expect(within(origins).getByText('1 亿')).toBeInTheDocument()
    expect(within(origins).getByText('1.5 亿')).toBeInTheDocument()
    expect(within(origins).getByText('4,500')).toBeInTheDocument()
    expect(within(origins).getByText('1.4 亿')).toBeInTheDocument()
    expect(Number(mixedTick.getAttribute('x'))).toBeGreaterThanOrEqual(50)
    unmount()

    renderZhStats({ path: '/stats?tab=diagnostics' })
    const health = await screen.findByRole('region', { name: 'Agent 体检' })
    expect(health).toHaveTextContent('2.2 亿')
    expect(health).toHaveTextContent('102 万')
    expect(health).toHaveTextContent('28.8 亿')
    expect(health).toHaveTextContent('8,378 万')
    expect(health).toHaveTextContent('9,999 token')
    expect(health).toHaveTextContent('8.4 亿')
  })
})
