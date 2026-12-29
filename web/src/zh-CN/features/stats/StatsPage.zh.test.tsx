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

// Builds a Chinese stats report at the billion-token scale so cards, charts, tooltips and tables exercise K, M and B.
function largeStatsReport(refs: Record<StatsAgentName, StatsAgentRef>): Schemas['StatsReport'] {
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
        { ...refs.web, name: 'loop-now-main', replied: true, calls: 120, avgInputPerCall: 446 * WAN, compactions: 0, compactionCoverage: 'all' },
        { ...refs.cli, name: 'cli', replied: true, calls: 10, avgInputPerCall: 999, compactions: 0, compactionCoverage: 'all' },
      ],
    },
    agents: [
      { ...base.agents[0], name: 'loop-now-web', wakes: 140, wakeTokens: 22_044 * WAN, avgContext: 102 * WAN, tokens: 288_223 * WAN },
      { ...base.agents[1], name: 'loop-now-server', wakes: 62, wakeTokens: 8_378 * WAN, avgContext: 999, tokens: 84_192 * WAN },
    ],
  }
}

function renderZhStats({ path = '/stats', report }: { path?: string; report?: (refs: Record<StatsAgentName, StatsAgentRef>) => Schemas['StatsReport'] } = {}) {
  const agents = NAMES.map((name) => makeAgent({ name }))
  const refs = Object.fromEntries(agents.map((a) => [a.name, { agentId: a.id, projectId: a.projectId }])) as Record<StatsAgentName, StatsAgentRef>
  server.use(
    http.get(apiUrl('/stats'), () => HttpResponse.json(report ? report(refs) : largeStatsReport(refs))),
    ...baseHandlers(agents),
  )
  return renderRoutes(routes, path)
}

describe('Stats page Chinese token units', () => {
  it('formats token counts in K / M / B across the key-metric strip, chart axis, bar tops, tooltip, wakes, context and model cards without mixing 万 or 亿', async () => {
    renderZhStats()

    const kpis = await screen.findByRole('region', { name: '关键指标' })
    const cell = (label: string) => within(kpis).getByText(label).parentElement!.parentElement!
    expect(cell('token 合计')).toHaveTextContent('4.4B')
    expect(cell('无人要求的消耗')).toHaveTextContent('定时唤醒 218 次，348.8M')
    expect(cell('每次回复平均上下文')).toHaveTextContent('1M')
    expect(cell('缓存命中率')).toHaveTextContent('缓存读 4.2B / 输入 4.3B')

    const origins = region('每天用量，按谁触发')
    expect(within(origins).getByText('token')).toBeInTheDocument()
    expect(within(origins).queryByText('token（万）')).toBeNull()
    const originsSvg = origins.querySelector('svg[width]')!
    const yTicks = [...originsSvg.querySelectorAll('text[text-anchor="end"]')].map((el) => el.textContent)
    expect(yTicks).toEqual(['0', '500M', '1B', '1.5B', '2B'])
    const barTops = [...originsSvg.querySelectorAll('text[font-weight="700"]')].map((el) => el.textContent)
    expect(barTops).toEqual(['57.4M', '1.8B', '506.2M', '1.5B', '476.8M', '45M'])

    // Move keyboard focus to bucket index 3 (506.2M total) and check the tooltip uses the same K / M / B formatter.
    const chart = within(origins).getByRole('group')
    fireEvent.keyDown(chart, { key: 'Home' })
    fireEvent.keyDown(chart, { key: 'ArrowRight' })
    fireEvent.keyDown(chart, { key: 'ArrowRight' })
    fireEvent.keyDown(chart, { key: 'ArrowRight' })
    const tip = within(origins).getByRole('tooltip')
    expect(tip).toHaveTextContent('128.8M你发的消息')
    expect(tip).toHaveTextContent('35.9M定时唤醒')
    expect(tip).toHaveTextContent('341MAgent 互相提醒 / 任务')
    expect(tip).toHaveTextContent('558K其他')
    expect(tip).toHaveTextContent('506.2M合计')

    const wakes = region('谁在睡醒后烧钱')
    expect(wakes).toHaveTextContent('定时唤醒 218 次，共 325.3M')
    expect(wakes).toHaveTextContent('loop-now-web')
    expect(wakes).toHaveTextContent('每 38 分钟醒一次，每次 1.6M')
    expect(wakes).toHaveTextContent('220.4M')
    expect(wakes).toHaveTextContent('83.8M')
    expect(wakes).toHaveTextContent('6.7M')

    const context = region('每次回复吃多少上下文')
    expect(within(context).getByText('每次模型调用送进去的输入，含缓存读写（token）')).toBeInTheDocument()
    expect(within(context).getByText('该重开')).toHaveAttribute('title', '平均上下文超过 120K token')
    expect(context).toHaveTextContent('超过 120K 就该考虑让它重开会话')
    expect(context).toHaveTextContent('4.5M')
    expect(context).toHaveTextContent('999 token')

    const modelCost = region('模型与花费')
    expect(modelCost).toHaveTextContent('claude-opus-5-52.9B')
    expect(modelCost).toHaveTextContent('gemini-4-neon841.9M')
    expect(modelCost).toHaveTextContent('gpt-6.2-astra407.2M')
    expect(modelCost).toHaveTextContent('claude-fable-5-2200.8M')

    const panel = screen.getByRole('tabpanel')
    expect(panel.textContent).not.toMatch(/[万亿]/)
  })

  it('formats mixed M / B y-axis ticks, sub-10K bar tops and Diagnostics HealthCard cells in K / M / B', async () => {
    const { unmount } = renderZhStats({
      report: (refs) => {
        const report = largeStatsReport(refs)
        const series = report.byOrigin.series.map((_, i) => ({
          console: i === 0 ? 4_500 : i === 1 ? 500 : i === 2 ? 95_000 * WAN : 40_000 * WAN,
          inboxReminder: 0,
          sleepWake: 0,
          task: 0,
          other: 0,
        }))
        return { ...report, byOrigin: { ...report.byOrigin, series } }
      },
    })
    const origins = await screen.findByRole('region', { name: '每天用量，按谁触发' })
    const originsSvg = origins.querySelector('svg[width]')!
    const yTicks = [...originsSvg.querySelectorAll('text[text-anchor="end"]')].map((el) => el.textContent)
    expect(yTicks).toEqual(['0', '250M', '500M', '750M', '1B'])
    expect(within(origins).getByText('4.5K')).toBeInTheDocument()
    expect(within(origins).getByText('500')).toBeInTheDocument()
    expect(within(origins).getByText('950M')).toBeInTheDocument()
    unmount()

    renderZhStats({ path: '/stats?tab=diagnostics' })
    const health = await screen.findByRole('region', { name: 'Agent 体检' })
    expect(health).toHaveTextContent('220.4M')
    expect(health).toHaveTextContent('1M')
    expect(health).toHaveTextContent('2.9B')
    expect(health).toHaveTextContent('83.8M')
    expect(health).toHaveTextContent('999 token')
    expect(health).toHaveTextContent('841.9M')
    expect(health.textContent).not.toMatch(/[万亿]/)
  })
})

describe('Stats page Chinese compaction counts', () => {
  it('says when an Agent counts manual compactions only, in its row, its health cell and the context tile', async () => {
    renderZhStats({
      path: '/stats',
      report: (refs) => {
        const report = statsFixture(refs)
        return {
          ...report,
          context: {
            ...report.context,
            compactions: 9,
            agents: [
              { ...refs.web, name: 'loop-now-main', replied: true, calls: 50, avgInputPerCall: 90_000, compactions: 3, compactionCoverage: 'all' },
              { ...refs.server, name: 'manager', replied: true, calls: 40, avgInputPerCall: 60_000, compactions: 2, compactionCoverage: 'manualOnly' },
              { ...refs.test, name: 'leader', replied: true, calls: 30, avgInputPerCall: 50_000, compactions: 3, compactionCoverage: 'partlyManualOnly' },
              { ...refs.cli, name: 'worker', replied: false, calls: 0, avgInputPerCall: null, compactions: 1, compactionCoverage: 'all' },
            ],
          },
          agents: [
            { ...report.agents[0], name: 'loop-now-main', compactions: 3, compactionCoverage: 'all' },
            { ...report.agents[1], name: 'manager', compactions: 2, compactionCoverage: 'manualOnly' },
            { ...report.agents[2], name: 'leader', compactions: 3, compactionCoverage: 'partlyManualOnly' },
          ],
        }
      },
    })
    const manualTitle = '它用的工具不报告自己做的自动压缩，这里只数了手动 /compact。'
    const kpis = await screen.findByRole('region', { name: '关键指标' })
    const tile = within(kpis).getByText('每次回复平均上下文').parentElement!.parentElement!
    expect(within(tile).getByText('压缩 9 次（部分只含手动），loop-now-main 占 3')).toHaveAttribute(
      'title',
      '有的 Agent 用的工具不报告自己做的自动压缩，它们只数了手动 /compact。',
    )
    const card = region('每次回复吃多少上下文')
    const row = (name: string) => within(card).getByText(name).closest('li')!
    expect(within(row('loop-now-main')).getByText('压缩 3 次')).not.toHaveAttribute('title')
    expect(within(row('manager')).getByText('压缩 2 次（只含手动）')).toHaveAttribute('title', manualTitle)
    expect(within(row('leader')).getByText('压缩 3 次（部分只含手动）')).toHaveAttribute(
      'title',
      '这段时间它有一部分回复用的工具不报告自己做的自动压缩，那部分只数了手动 /compact。',
    )
    expect(within(row('worker')).getByText('—')).toHaveAttribute('title', '这段时间它没有回复，只有压缩。')

    fireEvent.click(screen.getByRole('tab', { name: '排查与诊断' }))
    const health = await screen.findByRole('region', { name: 'Agent 体检' })
    const managerRow = within(health).getByRole('link', { name: 'manager' }).closest('tr')!
    expect(within(managerRow).getByText('仅手动').closest('td')).toHaveAttribute('title', manualTitle)
    const leaderRow = within(health).getByRole('link', { name: 'leader' }).closest('tr')!
    expect(within(leaderRow).getByText('部分仅手动')).toBeInTheDocument()
  })

  it('says the whole count is manual only when every Agent counts manual compactions only', async () => {
    renderZhStats({
      report: (refs) => {
        const report = statsFixture(refs)
        return {
          ...report,
          context: { ...report.context, compactions: 0, agents: [{ ...refs.server, name: 'manager', replied: true, calls: 40, avgInputPerCall: 60_000, compactions: 0, compactionCoverage: 'manualOnly' }] },
          agents: [{ ...report.agents[1], name: 'manager', compactions: 0, compactionCoverage: 'manualOnly' }],
        }
      },
    })
    const kpis = await screen.findByRole('region', { name: '关键指标' })
    const tile = within(kpis).getByText('每次回复平均上下文').parentElement!.parentElement!
    expect(within(tile).getByText('压缩 0 次（只含手动）')).toHaveAttribute('title', '这些 Agent 用的工具不报告自己做的自动压缩，这里只数了手动 /compact。')
  })
})

describe('CLI plan figures in Chinese', () => {
  it('says how old the figures are that a failed read left', async () => {
    const refs = Object.fromEntries(NAMES.map((name) => [name, { agentId: name, projectId: null }])) as Record<StatsAgentName, StatsAgentRef>
    const quota = (runtime: 'claude-code' | 'codex', minutes: number): Schemas['RuntimeQuota'] => ({
      runtime,
      reading: false,
      reason: 'read_failed',
      readAt: new Date(Date.now() - minutes * 60_000 - 5_000).toISOString(),
      windows: [{ period: 'week', scope: null, detail: null, remainingPercent: 53, resetsAt: null }],
    })
    server.use(
      ...baseHandlers(),
      http.get(apiUrl('/stats'), () => HttpResponse.json(statsFixture(refs))),
      http.get(apiUrl('/runtime-quotas'), () => HttpResponse.json({ quotas: [quota('claude-code', 0), quota('codex', 2)] })),
    )
    renderRoutes(routes, '/stats?tab=usage')

    expect(await screen.findByText('本次读取失败，以下为旧结果（刚刚）')).toBeInTheDocument()
    expect(screen.getByText('本次读取失败，以下为旧结果（2 分钟前）')).toBeInTheDocument()
  })

  it('keeps the rest folded and says when a folded limit is low or used up', async () => {
    window.localStorage.clear()
    const refs = Object.fromEntries(NAMES.map((name) => [name, { agentId: name, projectId: null }])) as Record<StatsAgentName, StatsAgentRef>
    const windows: Schemas['RuntimeQuotaWindow'][] = [
      { period: 'week', scope: null, detail: null, remainingPercent: 77, resetsAt: null },
      { period: 'five_hours', scope: null, detail: null, remainingPercent: 8, resetsAt: null },
      { period: 'week', scope: 'Fable', detail: null, remainingPercent: 0, resetsAt: null },
    ]
    server.use(
      ...baseHandlers(),
      http.get(apiUrl('/stats'), () => HttpResponse.json(statsFixture(refs))),
      http.get(apiUrl('/runtime-quotas'), () =>
        HttpResponse.json({ quotas: [{ runtime: 'claude-code', reading: false, reason: null, readAt: new Date().toISOString(), windows }] }),
      ),
    )
    renderRoutes(routes, '/stats?tab=usage')

    expect(await screen.findByText('本周剩 77%')).toBeInTheDocument()
    expect(screen.getByText('5 小时 偏低 8%')).toBeInTheDocument()
    expect(screen.getByText('Fable 用完')).toBeInTheDocument()
    expect(screen.queryByText('5 小时剩 8%')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Claude Code 的其它额度' })).toHaveAttribute('aria-expanded', 'false')
  })
})
