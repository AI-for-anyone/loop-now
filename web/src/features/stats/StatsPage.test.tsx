import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import type { Schemas } from '@/api/client'
import { localTime, statsWindow } from '@/api/stats'
import { routes } from '@/app/routes'
import { apiUrl, defaultProject, makeAgent } from '@/test/api'
import { renderRoutes } from '@/test/render'
import { server } from '@/test/server'
import { baseHandlers, currentSidebarLinks } from '@/test/shell'
import { emptyStatsFixture, statsFixture, type StatsAgentName, type StatsAgentRef } from '@/test/stats-fixture'

const NAMES: StatsAgentName[] = ['web', 'server', 'manager', 'test', 'worker', 'cli']
const region = (name: string) => screen.getByRole('region', { name })
const tab = (name: string | RegExp) => screen.getByRole('tab', { name })
const project = `/p/${encodeURIComponent(defaultProject.name)}`

function renderStats({ path = '/stats', report }: { path?: string; report?: (refs: Record<StatsAgentName, StatsAgentRef>) => Schemas['StatsReport'] } = {}) {
  const agents = NAMES.map((name) => makeAgent({ name }))
  const refs = Object.fromEntries(agents.map((a) => [a.name, { agentId: a.id, projectId: a.projectId }])) as Record<StatsAgentName, StatsAgentRef>
  const requests: URLSearchParams[] = []
  server.use(
    http.get(apiUrl('/stats'), ({ request }) => {
      requests.push(new URL(request.url).searchParams)
      return HttpResponse.json(report ? report(refs) : statsFixture(refs))
    }),
    ...baseHandlers(agents),
  )
  return { ...renderRoutes(routes, path), agents, refs, requests }
}

describe('Stats page', () => {
  it('defaults to Usage & Cost tab, last 7 days, all projects, daily buckets', async () => {
    const { requests } = renderStats()
    expect(await screen.findByRole('heading', { name: 'Stats', level: 1 })).toBeInTheDocument()
    expect(currentSidebarLinks()).toEqual([])
    await screen.findByRole('region', { name: 'Key metrics' })
    expect(tab('Usage & Cost')).toHaveAttribute('aria-selected', 'true')
    expect(tab(/^Reliability & Speed/)).toHaveTextContent('27')
    expect(tab('Diagnostics')).toBeInTheDocument()

    const { from } = statsWindow('week')
    expect(requests[0].get('bucket')).toBe('day')
    expect(requests[0].get('from')).toBe(localTime(from))
    expect(Date.parse(requests[0].get('to')!)).toBeGreaterThan(from.getTime())
    expect(requests[0].has('projectId')).toBe(false)
    expect(requests[0].has('platform')).toBe(false)
    expect(screen.getByRole('radio', { name: 'Last 7 days' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('combobox', { name: 'Scope' })).toHaveDisplayValue('All projects')
  })

  it('Usage & Cost tab: 4-cell MetricStrip + OriginsCard, WakesCard, ContextCard, and ModelCostCard', async () => {
    const { refs } = renderStats()
    const kpis = await screen.findByRole('region', { name: 'Key metrics' })
    const cell = (label: string) => within(kpis).getByText(label).parentElement!.parentElement!
    expect(kpis.children).toHaveLength(4)
    expect(cell('Total tokens')).toHaveTextContent(/^Total tokens65\.1MEst\. \$[\d,]+ at API list prices$/)
    expect(cell('Spend nobody asked for')).toHaveTextContent('57%84 scheduled wakes, 37.2M')
    expect(cell('Avg context per reply')).toHaveTextContent('91K55 compactions, 21 by web')
    expect(cell('Cache hit rate')).toHaveTextContent('79%')

    const wakes = region('Who burns tokens after waking')
    expect(wakes).toHaveTextContent('84 scheduled wakes, 37.2M in total')
    expect(wakes).toHaveTextContent('Wakes every 4 h, 850K each time')
    expect(wakes).toHaveTextContent('web spends 850K per wake on average, 16× other Agents.')
    expect(within(wakes).getByRole('link', { name: 'View its prompt' })).toHaveAttribute('href', `${project}/agents/${refs.web.agentId}/config#config-prompt`)

    const context = region('Context per reply')
    const row = (name: string) => within(context).getByText(name).closest('li')!
    expect(row('web')).toHaveTextContent('142K21 compactionsNew session due')
    expect(row('test')).toHaveTextContent('98K9 compactions')
    expect(within(context).getAllByText('New session due')).toHaveLength(1)

    const modelCost = region('Models & cost')
    expect(within(modelCost).getByText('At API list prices; for reference only')).toBeInTheDocument()
    expect(modelCost).toHaveTextContent('Claude 71%')
  })

  it('charts with several series have a legend; moving to a column with the keyboard shows a tooltip listing each series and the total', async () => {
    const user = userEvent.setup()
    renderStats()
    const origins = await screen.findByRole('region', { name: 'Daily usage by trigger' })
    expect(within(origins).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Your messages', 'Scheduled wakes', 'Agent-to-Agent / tasks', 'Other'])

    const chart = within(origins).getByRole('group')
    fireEvent.keyDown(chart, { key: 'End' })
    const tip = within(origins).getByRole('tooltip')
    expect(chart).toHaveAttribute('aria-describedby', tip.id)
    expect(tip).toHaveTextContent('Today2.1MYour messages4.3MScheduled wakes800KAgent-to-Agent / tasks30KOther7.2MTotal')
    fireEvent.keyDown(chart, { key: 'ArrowLeft' })
    expect(within(origins).getByRole('tooltip')).toHaveTextContent('3.8MYour messages')
    fireEvent.keyDown(chart, { key: 'Escape' })
    expect(within(origins).queryByRole('tooltip')).toBeNull()

    await user.click(tab(/^Reliability & Speed/))
    expect(within(region('Reply outcomes')).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Completed', 'Interrupted / stopped', 'Failed'])
    expect(within(region('Time to first reply')).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Half within (p50)', '90% within (p90)'])
  })

  it('Reliability & Speed tab: 4-cell MetricStrip, WaitCard, OutcomesCard, ReasonsCard, and trimmed QuestionsCard', async () => {
    const { refs } = renderStats({ path: '/stats?tab=reliability' })
    const kpis = await screen.findByRole('region', { name: 'Key metrics' })
    const cell = (label: string) => within(kpis).getByText(label).parentElement!.parentElement!
    expect(kpis.children).toHaveLength(4)
    expect(cell('Completion rate')).toHaveTextContent('%')
    expect(cell('Failed + interrupted')).toHaveTextContent('7625 failed, 51 interrupted')
    expect(cell('Time to first reply, p50')).toHaveTextContent('6 sp90 2.4 min')
    expect(cell('Waiting for your answer')).toHaveTextContent('14You reply in 6 min on average, 2 waiting now')

    const questions = region('Waiting for your answer')
    // Trimmed QuestionsCard omits the redundant 3-tile <dl>.
    expect(questions.querySelector('dl')).toBeNull()
    const link = within(questions).getByRole('link', { name: /Sidebar width 244 or 260/ })
    expect(link).toHaveAttribute('href', `${project}/agents/${refs.web.agentId}/chat`)
    expect(link).toHaveTextContent('Waited 5 min')

    const reasons = region("Why replies didn't finish")
    const rows = within(reasons).getAllByRole('listitem').map((item) => item.textContent)
    expect(rows).toEqual([
      'InterruptedYou sent an interrupt30',
      'StoppedYou pressed Stop16',
      'FailedThe model service kept failing after retries12',
      'FailedPi process exited unexpectedly7',
      'Failedrate_limited3',
      'FailedWorkspace sync failed3',
    ])
    expect(reasons).toHaveTextContent('76 total')
    expect(reasons).toHaveTextContent('12 of 25 failures: The model service kept failing after retries.')
  })

  it('task-turn codes and sleep end reasons are named too', async () => {
    renderStats({
      path: '/stats?tab=reliability',
      report: (refs) => {
        const report = statsFixture(refs)
        const reasons = [
          { kind: 'interrupted' as const, code: 'task_conflict', count: 4 },
          { kind: 'interrupted' as const, code: 'server_restarted', count: 3 },
          { kind: 'interrupted' as const, code: 'sleep_superseded', count: 2 },
        ]
        return { ...report, outcomes: { ...report.outcomes, reasons } }
      },
    })
    const card = await screen.findByRole('region', { name: "Why replies didn't finish" })
    expect(within(card).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      "InterruptedThe node or its conditions changed, so the message didn't run4",
      "InterruptedServer restarted; the turn wasn't replayed3",
      'InterruptedScheduled wake taken over by new work2',
    ])
  })

  it('Diagnostics tab: HealthCard links Agent names to chat alongside ToolsCard, trimmed ProcessCard, and BusyCard', async () => {
    const { refs } = renderStats({ path: '/stats?tab=diagnostics' })
    const health = await screen.findByRole('region', { name: 'Agent health' })
    const webLink = within(health).getByRole('link', { name: 'web' })
    expect(webLink).toHaveAttribute('href', `${project}/agents/${refs.web.agentId}/chat`)
    expect(region('Tool calls')).toBeInTheDocument()
    const processCard = region('Process & retries')
    expect(processCard).toHaveTextContent('Model retries')
    expect(processCard).not.toHaveTextContent('Estimated cost')
    expect(region('How busy the day gets')).toBeInTheDocument()
  })

  it('the estimated cost counts only models with a price; those without one are listed in the note', async () => {
    renderStats({
      report: (refs) => {
        const report = statsFixture(refs)
        return { ...report, tokens: { ...report.tokens, byModel: [...report.tokens.byModel, { provider: 'p', model: 'house-model-1', total: 1000 }] } }
      },
    })
    const card = await screen.findByRole('region', { name: 'Models & cost' })
    expect(card).toHaveTextContent('Excludes models without a price: house-model-1')
    expect(card).toHaveTextContent('Claude 71%')
  })

  it('switching scope preserves ?tab= and ?range= in the URL, and switching to Today buckets by hour', async () => {
    const user = userEvent.setup()
    const { requests, router } = renderStats({ path: `/stats?project=${encodeURIComponent(defaultProject.name)}&tab=reliability` })
    await screen.findByRole('region', { name: 'Key metrics' })
    expect(requests.at(-1)!.get('projectId')).toBe(defaultProject.id)
    expect(screen.getByRole('navigation', { name: 'Breadcrumb' })).toHaveTextContent(`${defaultProject.name}›Stats`)

    await user.click(screen.getByRole('radio', { name: 'Today' }))
    await waitFor(() => expect(requests.at(-1)!.get('bucket')).toBe('hour'))
    expect(requests.at(-1)!.get('from')).toBe(localTime(statsWindow('today').from))
    expect(requests.at(-1)!.get('projectId')).toBe(defaultProject.id)

    await user.selectOptions(screen.getByRole('combobox', { name: 'Scope' }), 'Platform')
    await waitFor(() => expect(requests.at(-1)!.get('platform')).toBe('true'))
    const nextParams = new URLSearchParams(router.state.location.search)
    expect(nextParams.get('platform')).toBe('1')
    expect(nextParams.get('tab')).toBe('reliability')
    expect(nextParams.get('range')).toBe('today')
    expect(nextParams.get('project')).toBeNull()
  })

  it('with nothing recorded in the period it shows only a one-line note and draws no empty charts', async () => {
    renderStats({ report: () => emptyStatsFixture() })
    expect(await screen.findByText('Nothing recorded in this period')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Key metrics' })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Daily usage by trigger' })).toBeNull()
    expect(screen.getByRole('main').querySelector('svg[width]')).toBeNull()
  })

  it('shows a compaction that finishes in the period when its run started earlier', async () => {
    renderStats({
      report: (refs) => {
        const report = emptyStatsFixture()
        report.context.compactions = 1
        report.context.agents = [
          { ...refs.cli, name: 'cli', replied: false, calls: 0, avgInputPerCall: null, compactions: 1, compactionCoverage: 'all' },
        ]
        return report
      },
    })
    const context = await screen.findByRole('region', { name: 'Context per reply' })
    expect(within(context).getByText('1 compaction')).toBeInTheDocument()
  })

  it('qualifies the total when the only active Agent reports neither automatic compactions nor reply usage', async () => {
    renderStats({
      report: (refs) => {
        const report = emptyStatsFixture()
        report.outcomes.totals.completed = 1
        report.agents = [{
          ...refs.cli, name: 'cli', runs: 1, completionRate: 1, waitP90: 0, durationP50: 1, wakes: 0, wakeTokens: 0,
          avgContext: null, compactions: 0, compactionCoverage: 'manualOnly', tokens: 0, cacheHitRate: null,
        }]
        return report
      },
    })
    const metrics = await screen.findByRole('region', { name: 'Key metrics' })
    expect(within(metrics).getByText('0 compactions (manual only)')).toBeInTheDocument()
  })
})

describe('Stats layout & styling', () => {
  it('the header shows dynamic scope breadcrumb, date window meta, and height-matched h-8 scope select + range toggle in actions', async () => {
    renderStats()
    const header = (await screen.findByRole('heading', { level: 1, name: 'Stats' })).closest('header')!
    expect(within(header).getByRole('navigation', { name: 'Breadcrumb' })).toHaveTextContent('Global›Stats')
    const actions = header.querySelector('[data-page-actions]')!
    expect(within(actions as HTMLElement).getByRole('combobox', { name: 'Scope' }).parentElement).toHaveClass(
      'h-8',
      'border-hairline-strong',
      'bg-surface-control',
    )
    expect(within(actions as HTMLElement).getByRole('radiogroup', { name: 'Time range' })).toHaveClass(
      'h-8',
      'rounded-[8px]',
      'border',
      'border-hairline',
      'bg-segment-track',
    )
  })

  it('cards use restrained hairline containers with no chapter numbers or broken HollowNumber headers', async () => {
    renderStats()
    const origins = await screen.findByRole('region', { name: 'Daily usage by trigger' })
    const sheet = origins.closest('[data-sheet]')!
    expect(sheet.querySelector('[data-section-number]')).toBeNull()
    expect(origins).toHaveClass('rounded-card', 'border', 'border-hairline', 'bg-surface-control', 'p-4')
    expect(within(origins).getByRole('heading', { name: 'Daily usage by trigger' })).toHaveClass('text-[15px]', 'font-semibold')
  })

  it('each bar in the bar chart uses the chart bar stroke token with a hairline baseline below; series colors use the chart variables', async () => {
    renderStats()
    const origins = await screen.findByRole('region', { name: 'Daily usage by trigger' })
    const svg = origins.querySelector('svg[width]')!
    const outlines = svg.querySelectorAll('rect[data-column-outline]')
    expect(outlines.length).toBeGreaterThan(0)
    for (const outline of outlines) {
      expect(outline).toHaveAttribute('stroke', 'var(--chart-bar-stroke)')
      expect(outline).toHaveAttribute('stroke-width', '2')
      expect(outline).toHaveAttribute('fill', 'none')
    }
    expect(svg.querySelector('line[data-baseline]')).toHaveAttribute('stroke', 'var(--hairline-strong)')
    expect([...svg.querySelectorAll('rect:not([data-column-outline])')].every((rect) => rect.getAttribute('fill')?.startsWith('var(--chart-'))).toBe(true)
  })

  it('ContextCard avoids fixed-width value/meta columns and keeps the reopen badge inside a wrapping, shrinkable cell', async () => {
    renderStats({
      report: (refs) => {
        const report = statsFixture(refs)
        return {
          ...report,
          context: {
            ...report.context,
            agents: [
              { ...refs.web, name: 'loop-now-orchestrator-very-long-agent-name', replied: true, calls: 1200, avgInputPerCall: 4_800_000, compactions: 12_345, compactionCoverage: 'all' },
              { ...refs.server, name: 'loop-now-backend', replied: true, calls: 900, avgInputPerCall: 3_700_000, compactions: 0, compactionCoverage: 'all' },
              { ...refs.cli, name: 'cli', replied: true, calls: 12, avgInputPerCall: 999, compactions: 1, compactionCoverage: 'all' },
            ],
          },
        }
      },
    })
    const card = await screen.findByRole('region', { name: 'Context per reply' })
    const list = within(card).getByRole('list')
    expect(list.parentElement).toHaveClass('@container')
    expect(list.className).not.toContain('118px')
    expect(list.className).not.toContain('54px')
    expect(list).toHaveClass('grid')

    const rows = within(card).getAllByRole('listitem')
    expect(rows).toHaveLength(3)
    for (const row of rows) {
      expect(row).toHaveClass('grid-cols-subgrid')
      expect(row.className).not.toContain('118px')
      expect(row.className).not.toContain('54px')
    }

    const longName = within(rows[0]).getByText('loop-now-orchestrator-very-long-agent-name')
    expect(longName).toHaveClass('truncate', 'max-w-[120px]')
    expect(longName).toHaveAttribute('title', 'loop-now-orchestrator-very-long-agent-name')

    const badge = within(rows[0]).getByText('New session due')
    expect(badge).toHaveAttribute('title', 'Average context above 120K tokens')
    const metaCell = badge.parentElement!
    expect(metaCell).toHaveClass('min-w-0', 'flex-wrap')
    expect(metaCell).not.toHaveClass('whitespace-nowrap')
    expect(metaCell).toHaveTextContent('12,345 compactionsNew session due')

    expect(rows[2]).toHaveTextContent('999 tokens1 compaction')
  })

  it('ContextCard puts compactions and the reopen tag in separate wide subgrid columns so tags line up across rows', async () => {
    const { unmount } = renderStats({
      report: (refs) => {
        const report = statsFixture(refs)
        return {
          ...report,
          context: {
            ...report.context,
            agents: [
              { ...refs.web, name: 'loop-now-main', replied: true, calls: 100, avgInputPerCall: 4_800_000, compactions: 0, compactionCoverage: 'all' },
              { ...refs.server, name: 'loop-now-server', replied: true, calls: 90, avgInputPerCall: 3_200_000, compactions: 12, compactionCoverage: 'all' },
              { ...refs.test, name: 'loop-now-web', replied: true, calls: 80, avgInputPerCall: 3_100_000, compactions: 1, compactionCoverage: 'all' },
              { ...refs.cli, name: 'loop-now-cli', replied: true, calls: 40, avgInputPerCall: 80_000, compactions: 3, compactionCoverage: 'all' },
            ],
          },
        }
      },
    })
    const card = await screen.findByRole('region', { name: 'Context per reply' })
    const list = within(card).getByRole('list')
    expect(list).toHaveClass(
      'grid',
      'grid-cols-[minmax(48px,auto)_minmax(0,1fr)_auto]',
      '@lg:grid-cols-[minmax(48px,auto)_minmax(0,1fr)_auto_auto_auto]',
    )

    const rows = within(card).getAllByRole('listitem')
    expect(rows).toHaveLength(4)

    for (const [index, compactionsLabel] of ['0 compactions', '12 compactions', '1 compaction'].entries()) {
      const row = rows[index]
      expect(row).toHaveClass('grid-cols-subgrid')
      const compactions = within(row).getByText(compactionsLabel)
      const badge = within(row).getByText('New session due')
      expect(compactions).not.toContainElement(badge)
      expect(compactions).toHaveClass('justify-self-start', 'whitespace-nowrap')
      expect(badge).toHaveClass('justify-self-start', 'whitespace-nowrap')
      const metaWrapper = compactions.parentElement!
      expect(metaWrapper).toBe(badge.parentElement)
      expect(metaWrapper).toHaveClass('col-span-full', 'flex', 'min-w-0', 'flex-wrap', '@lg:contents')
      expect(metaWrapper).not.toHaveClass('@lg:col-span-1')
    }

    const underLimitCompactions = within(rows[3]).getByText('3 compactions')
    expect(within(rows[3]).queryByText('New session due')).toBeNull()
    expect(underLimitCompactions.parentElement).toHaveClass('@lg:contents')
    expect(underLimitCompactions.parentElement!.children).toHaveLength(1)
    unmount()

    renderStats({
      report: (refs) => {
        const report = statsFixture(refs)
        return {
          ...report,
          context: {
            ...report.context,
            agents: [
              { ...refs.web, name: 'loop-now-main', replied: true, calls: 50, avgInputPerCall: 90_000, compactions: 0, compactionCoverage: 'all' },
              { ...refs.server, name: 'loop-now-server', replied: true, calls: 40, avgInputPerCall: 60_000, compactions: 4, compactionCoverage: 'all' },
            ],
          },
        }
      },
    })
    const quietCard = await screen.findByRole('region', { name: 'Context per reply' })
    const quietList = within(quietCard).getByRole('list')
    expect(quietList).toHaveClass('@lg:grid-cols-[minmax(48px,auto)_minmax(0,1fr)_auto_auto]')
    expect(quietList).not.toHaveClass('@lg:grid-cols-[minmax(48px,auto)_minmax(0,1fr)_auto_auto_auto]')
  })

  it('ContextCard says "Not reported" for an Agent whose model calls are not known, after the others and without a reopen tag', async () => {
    renderStats({
      report: (refs) => {
        const report = statsFixture(refs)
        return {
          ...report,
          context: {
            ...report.context,
            avgInputPerCall: 150_000,
            agents: [
              { ...refs.web, name: 'loop-now-main', replied: true, calls: 40, avgInputPerCall: 150_000, compactions: 2, compactionCoverage: 'all' },
              { ...refs.server, name: 'loop-now-agy', replied: true, calls: 0, avgInputPerCall: null, compactions: 0, compactionCoverage: 'all' },
            ],
          },
        }
      },
    })
    const card = await screen.findByRole('region', { name: 'Context per reply' })
    expect(card).toHaveTextContent('Input sent with each model call, including cache reads and writes (tokens)')
    const rows = within(card).getAllByRole('listitem')
    expect(rows).toHaveLength(2)
    expect(rows[0]).toHaveTextContent('loop-now-main150K2 compactionsNew session due')
    const notReported = within(rows[1]).getByText('Not reported')
    expect(notReported).toHaveAttribute('title', 'Its replies in this period did not say how many model calls they made, so there is no average per call.')
    expect(within(rows[1]).queryByText('New session due')).toBeNull()
    expect(rows[1]).toHaveTextContent('loop-now-agyNot reported0 compactions')
  })

  it('says when an Agent counts manual compactions only: its row, its health cell and the context tile', async () => {
    renderStats({
      report: (refs) => {
        const report = statsFixture(refs)
        return {
          ...report,
          context: {
            ...report.context,
            compactions: 9,
            agents: [
              { ...refs.web, name: 'loop-now-main', replied: true, calls: 50, avgInputPerCall: 90_000, compactions: 3, compactionCoverage: 'all' },
              { ...refs.server, name: 'loop-now-agy', replied: true, calls: 40, avgInputPerCall: 60_000, compactions: 2, compactionCoverage: 'manualOnly' },
              { ...refs.test, name: 'loop-now-moved', replied: true, calls: 30, avgInputPerCall: 50_000, compactions: 3, compactionCoverage: 'partlyManualOnly' },
              { ...refs.cli, name: 'loop-now-quiet', replied: false, calls: 0, avgInputPerCall: null, compactions: 1, compactionCoverage: 'all' },
            ],
          },
          agents: [
            { ...report.agents[0], name: 'loop-now-main', compactions: 3, compactionCoverage: 'all' },
            { ...report.agents[1], name: 'loop-now-agy', compactions: 2, compactionCoverage: 'manualOnly' },
            { ...report.agents[2], name: 'loop-now-moved', compactions: 3, compactionCoverage: 'partlyManualOnly' },
          ],
        }
      },
    })
    const manualTitle = 'Its CLI does not report the compactions it does by itself, so only manual /compact runs are counted.'
    const kpis = await screen.findByRole('region', { name: 'Key metrics' })
    const tile = within(kpis).getByText('Avg context per reply').parentElement!.parentElement!
    // The note may need two lines in a narrow tile: it wraps instead of being cut off.
    const delta = within(tile).getByText('9 compactions (some manual only), 3 by loop-now-main')
    expect(delta).toHaveAttribute(
      'title',
      "Some Agents' CLIs do not report the compactions they do by themselves; for those only manual /compact runs are counted.",
    )
    expect(delta).toHaveClass('line-clamp-2')
    expect(delta).not.toHaveClass('truncate')
    expect(within(kpis).getByText(/at API list prices/)).toHaveClass('truncate')

    const card = region('Context per reply')
    const row = (name: string) => within(card).getByText(name).closest('li')!
    expect(row('loop-now-main')).toHaveTextContent('loop-now-main90K3 compactions')
    expect(within(row('loop-now-main')).getByText('3 compactions')).not.toHaveAttribute('title')
    expect(within(row('loop-now-agy')).getByText('2 compactions (manual only)')).toHaveAttribute('title', manualTitle)
    expect(within(row('loop-now-moved')).getByText('3 compactions (partly manual only)')).toHaveAttribute(
      'title',
      'Some of its replies in this period ran on a CLI that does not report the compactions it does by itself; for those only manual /compact runs are counted.',
    )
    // Listed for a /compact with no reply: no average, and it says why.
    const quiet = row('loop-now-quiet')
    expect(quiet).toHaveTextContent('loop-now-quiet—1 compaction')
    expect(within(quiet).getByText('—')).toHaveAttribute('title', 'No replies in this period, only compactions.')

    await userEvent.click(tab('Diagnostics'))
    const health = await screen.findByRole('region', { name: 'Agent health' })
    const agyRow = within(health).getByRole('link', { name: 'loop-now-agy' }).closest('tr')!
    const manualCell = within(agyRow).getByText('manual only').closest('td')!
    expect(manualCell).toHaveTextContent('2manual only')
    expect(manualCell).toHaveAttribute('title', manualTitle)
    expect(within(within(health).getByRole('link', { name: 'loop-now-main' }).closest('tr')!).queryByText('manual only')).toBeNull()
    const movedCell = within(within(health).getByRole('link', { name: 'loop-now-moved' }).closest('tr')!).getByText('partly manual only').closest('td')!
    expect(movedCell).toHaveTextContent('3partly manual only')
  })

  it('the context tile says the count is manual only when every Agent counts manual compactions only', async () => {
    renderStats({
      report: (refs) => {
        const report = statsFixture(refs)
        return {
          ...report,
          context: {
            ...report.context,
            compactions: 0,
            agents: [{ ...refs.server, name: 'loop-now-agy', replied: true, calls: 40, avgInputPerCall: 60_000, compactions: 0, compactionCoverage: 'manualOnly' }],
          },
          agents: [{ ...report.agents[1], name: 'loop-now-agy', compactions: 0, compactionCoverage: 'manualOnly' }],
        }
      },
    })
    const kpis = await screen.findByRole('region', { name: 'Key metrics' })
    const tile = within(kpis).getByText('Avg context per reply').parentElement!.parentElement!
    expect(within(tile).getByText('0 compactions (manual only)')).toHaveAttribute(
      'title',
      "These Agents' CLIs do not report the compactions they do by themselves; only manual /compact runs are counted.",
    )
  })

  it('ModelCostCard and WakesCard cap long names and wrap unbreakable model or Agent labels', async () => {
    const longAgent = 'very_long_agent_name_for_production_deployments_01'
    const longModel = 'provider_very_long_custom_unpriced_model_identifier_v2'
    renderStats({
      report: (refs) => {
        const report = statsFixture(refs)
        return {
          ...report,
          wakes: [{ ...report.wakes[0], name: longAgent }, ...report.wakes.slice(1)],
          tokens: {
            ...report.tokens,
            byModel: [{ provider: 'custom', model: longModel, total: 999 }, ...report.tokens.byModel],
          },
        }
      },
    })

    const wakes = await screen.findByRole('region', { name: 'Who burns tokens after waking' })
    const wakeName = within(wakes).getByText(longAgent)
    expect(wakeName).toHaveClass('min-w-0', 'truncate')
    expect(wakeName).toHaveAttribute('title', longAgent)
    expect(within(wakes).getByText(new RegExp(`${longAgent} spends`))).toHaveClass('[overflow-wrap:anywhere]')

    const modelCost = region('Models & cost')
    expect(within(modelCost).getByText(`Excludes models without a price: ${longModel}`)).toHaveClass('[overflow-wrap:anywhere]')
    const modelList = within(modelCost).getByRole('list')
    expect(modelList.parentElement).toHaveClass('@container')
    expect(modelList).toHaveClass('grid')
    const modelRows = within(modelList).getAllByRole('listitem')
    for (const row of modelRows) {
      expect(row).toHaveClass('grid-cols-subgrid')
      expect(row.className).not.toContain('150px')
    }
    const longModelEl = within(modelList).getByText(longModel)
    expect(longModelEl).toHaveClass('max-w-[110px]', '@xs:max-w-[150px]', 'truncate')
    expect(within(modelList).getByText('999 tokens')).toHaveClass('whitespace-nowrap')
  })

  it('QuestionsCard caps long Agent names and ReasonsCard wraps long unknown failure codes in its note', async () => {
    const longAgent = 'very_long_agent_name_for_production_deployments_01'
    const longCode = 'upstream_provider_rate_limit_exceeded_without_retry_after_header'
    renderStats({
      path: '/stats?tab=reliability',
      report: (refs) => {
        const report = statsFixture(refs)
        return {
          ...report,
          questions: {
            ...report.questions,
            pending: [{ ...report.questions.pending[0], name: longAgent }],
          },
          outcomes: {
            ...report.outcomes,
            reasons: [{ kind: 'failed', code: longCode, count: 12 }],
          },
        }
      },
    })

    const questions = await screen.findByRole('region', { name: 'Waiting for your answer' })
    const agentBadge = within(questions).getByText(longAgent)
    expect(agentBadge).toHaveClass('max-w-[110px]', 'truncate')
    expect(agentBadge).toHaveAttribute('title', longAgent)
    expect(agentBadge.parentElement).toHaveClass('min-w-0')

    const reasons = region("Why replies didn't finish")
    const reasonLabel = within(reasons).getByText(longCode)
    expect(reasonLabel).toHaveAttribute('title', longCode)
    expect(within(reasons).getByText(new RegExp(`failures: ${longCode}`))).toHaveClass('[overflow-wrap:anywhere]')
  })

  it('ToolsCard avoids a fixed 44px failure-rate column and HealthCard truncates long Agent names inside the cell', async () => {
    const longAgent = 'very_long_agent_name_for_production_deployments_01'
    const longTool = 'mcp_very_long_workspace_diagnostic_tool_name'
    renderStats({
      path: '/stats?tab=diagnostics',
      report: (refs) => {
        const report = statsFixture(refs)
        return {
          ...report,
          agents: [{ ...report.agents[0], name: longAgent }, ...report.agents.slice(1)],
          tools: {
            ...report.tools,
            byName: [{ name: longTool, calls: 1_234_567, failures: 1_233_333 }, ...report.tools.byName],
          },
        }
      },
    })

    const health = await screen.findByRole('region', { name: 'Agent health' })
    const healthLink = within(health).getByRole('link', { name: longAgent })
    expect(healthLink).toHaveClass('block', 'max-w-[160px]', 'truncate')
    expect(healthLink).toHaveAttribute('title', longAgent)

    const tools = region('Tool calls')
    const toolList = within(tools).getByRole('list')
    expect(toolList.parentElement).toHaveClass('@container')
    expect(toolList).toHaveClass('grid')
    expect(toolList.className).not.toContain('44px]')
    for (const row of within(toolList).getAllByRole('listitem')) {
      expect(row).toHaveClass('grid-cols-subgrid')
      expect(row.className).not.toContain('44px')
    }
    const toolName = within(toolList).getByText(longTool)
    expect(toolName).toHaveClass('max-w-[90px]', '@xs:max-w-[110px]', 'truncate')
    expect(toolName).toHaveAttribute('title', longTool)
    expect(within(toolList).getByText('1,234,567')).toHaveClass('whitespace-nowrap')
    expect(within(toolList).getByText('99.9%')).toHaveClass('whitespace-nowrap')
  })

  it('charts anchor edge labels inside the SVG and widen the y-axis gutter for wide ticks', async () => {
    renderStats({
      path: '/stats?tab=diagnostics',
      report: (refs) => {
        const report = statsFixture(refs)
        const concurrency = Array.from({ length: 24 }, (_, hour) => (hour === 23 ? 12.5 : 0.5))
        return { ...report, concurrency }
      },
    })
    const busy = await screen.findByRole('region', { name: 'How busy the day gets' })
    const peakText = within(busy).getByText('23:00 · 12.5')
    expect(peakText).toHaveAttribute('text-anchor', 'end')
  })

  it('WaitCard widens its y-axis gutter for multi-character duration ticks and OriginsCard anchors crowded edge x-labels inside', async () => {
    const { unmount } = renderStats({
      path: '/stats?tab=reliability',
      report: (refs) => {
        const report = statsFixture(refs)
        return {
          ...report,
          wait: {
            ...report.wait,
            p50: 120,
            p90: 900,
            series: report.wait.series.map(() => ({ p50: 120, p90: 900 })),
          },
        }
      },
    })
    const wait = await screen.findByRole('region', { name: 'Time to first reply' })
    const tick = within(wait).getAllByText('15 min').find((el) => el.getAttribute('font-size') === '11')!
    expect(Number(tick.getAttribute('x'))).toBeGreaterThan(32)
    unmount()

    renderStats({
      path: '/stats?range=month',
      report: (refs) => {
        const report = statsFixture(refs)
        const now = new Date()
        const buckets = Array.from({ length: 30 }, (_, i) => {
          const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29 + i)
          return d.toISOString()
        })
        const series = buckets.map(() => report.byOrigin.series[0])
        return {
          ...report,
          buckets,
          byOrigin: { ...report.byOrigin, series },
        }
      },
    })
    const origins = await screen.findByRole('region', { name: 'Daily usage by trigger' })
    const todayLabel = within(origins).getByText('Today')
    expect(todayLabel).toHaveAttribute('text-anchor', 'end')
  })
})
