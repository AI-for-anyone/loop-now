import { useId, useState, useSyncExternalStore } from 'react'
import { Link, Navigate } from 'react-router'
import { DownloadIcon, PlusIcon, SparklesIcon } from 'lucide-react'
import { reachability, type Schemas } from '@/api/client'
import type { ConnectionState } from '@/api/events'
import { useAnomalies, useUsage } from '@/api/queries'
import { SubNav } from '@/components/IndexTabs'
import { LiveDot, PageFrame, PageHeader } from '@/components/PageHeader'
import { PageBody, Sheet } from '@/components/Sheet'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { config } from '@/config'
import { CreateAgentDialog } from '@/features/agents/CreateAgentDialog'
import { PendingSection } from '@/features/console-inbox/PendingSection'
import { firstRunShownThisSession, useFirstRun } from '@/features/onboarding/first-run'
import { ScopeLabelContext, useOverviewFilter, type OverviewFilter, type ScopeLabel } from '@/features/projects/overview-filter'
import { OverviewScopeEmpty, OverviewScopeNotFound } from '@/features/projects/OverviewScope'
import { t } from '@/i18n'
import { defaultProjectScope, PLATFORM, projectBase, type ScopeQuery } from '@/lib/scope'
import { segmentedClass, segmentedItemClass } from '@/lib/segmented'
import { cn } from '@/lib/utils'
import { AnomaliesSection } from './AnomaliesSection'
import { OverviewKpiStrip, RunStatusSection } from './RunStatusSection'
import { sumUsage, usageRangeStart } from './usage'
import { UsageSection } from './UsageSection'
import { useOverviewLive } from './useOverviewLive'

type OverviewTab = 'agents' | 'issues' | 'usage'

// When there are no Agents at all: a centered title and ways to start: the first run (an AI coding tool, then one sentence to the
// Guide), a new Agent of one's own, or an import.
function EmptyOverview({ onCreate }: { onCreate: () => void }) {
  const titleId = useId()
  const reachable = useSyncExternalStore(reachability.subscribe, reachability.isReachable)
  return (
    <section aria-labelledby={titleId} className="flex flex-col items-center gap-[18px] px-6 py-14 text-center">
      <h2 id={titleId} className="text-[22px] leading-snug font-semibold tracking-tight text-ink">
        {t.overview.empty.title}
      </h2>
      <p className="text-[14.5px] text-ink-700">{t.overview.empty.body}</p>
      <div className="flex flex-wrap items-center justify-center gap-3">
        <Button size="lg" className="h-12 px-[26px] text-base" asChild>
          <Link to="/start">
            <SparklesIcon aria-hidden="true" />
            {t.onboarding.menu.start}
          </Link>
        </Button>
        <Button size="lg" variant="secondary" className="h-12 px-[26px] text-base" disabled={!reachable} onClick={onCreate}>
          <PlusIcon strokeWidth={3} />
          {t.agents.create}
        </Button>
        <Button size="lg" variant="secondary" className="h-12 px-[26px] text-base" asChild>
          <Link to="/import">{t.importing.title}</Link>
        </Button>
      </div>
    </section>
  )
}

// The ownership tag on each row when All is selected: Platform for the platform, the name from the project list for a project,
// and Deleted project for one not in the list.
function labelsFor(projects: Schemas['Project'][]) {
  return (scope: Schemas['AgentScope'], projectId: string | null): ScopeLabel => {
    if (scope === 'platform') return { kind: 'platform' }
    const project = projects.find((p) => p.id === projectId)
    return project ? { kind: 'project', name: project.name } : { kind: 'deleted' }
  }
}

function statsPathFor(filter: OverviewFilter): string {
  if (filter.kind === 'platform') return '/stats?platform=1'
  if (filter.kind === 'project') return `/stats?${new URLSearchParams({ project: filter.name })}`
  return '/stats'
}

type Overview = ReturnType<typeof useOverviewFilter>

// Header: single-row bar with Global breadcrumb, compact All | Platform segmented toggle, live status dot, and compact Import / + New Agent actions.
function Header({
  overview,
  connection,
  onCreate,
  canCreate,
  showActions,
}: {
  overview: Overview
  connection?: ConnectionState
  onCreate?: () => void
  canCreate?: boolean
  showActions?: boolean
}) {
  const { filter } = overview
  const reachable = useSyncExternalStore(reachability.subscribe, reachability.isReachable)
  const scopeName = filter.kind === 'all' ? t.shell.global : filter.kind === 'platform' ? t.projects.overview.platform : filter.name
  const inGlobal = filter.kind === 'all' || filter.kind === 'platform'

  return (
    <PageHeader
      crumbs={[{ label: scopeName }]}
      title={t.overview.title}
      // Phone shell: creating and importing Agents are in the drawer and Settings; the scope toggle stays under the bar.
      phone={{ hideActions: true }}
      actions={
        showActions ? (
          <>
            <Button variant="secondary" size="xs" className="h-8 px-3 text-[12.5px]" asChild>
              <Link to="/import">
                <DownloadIcon aria-hidden="true" className="size-3.5" strokeWidth={2.2} />
                {t.overview.actions.import}
              </Link>
            </Button>
            {onCreate && canCreate && (
              <Button size="xs" className="h-8 px-3 text-[12.5px]" disabled={!reachable} onClick={onCreate}>
                <PlusIcon aria-hidden="true" className="size-3.5" strokeWidth={2.5} />
                {t.agents.create}
              </Button>
            )}
          </>
        ) : undefined
      }
    >
      {inGlobal && (
        <ToggleGroup
          aria-label={t.projects.overview.range}
          className={cn(segmentedClass, 'h-7')}
          value={filter.kind === 'platform' ? PLATFORM : 'all'}
          onValueChange={(value) => {
            if (!value) return
            overview.select(value === PLATFORM ? PLATFORM : '')
          }}
        >
          <ToggleGroupItem value="all" className={cn(segmentedItemClass, 'px-2.5 text-[12px]')}>
            {t.projects.overview.all}
          </ToggleGroupItem>
          <ToggleGroupItem value={PLATFORM} className={cn(segmentedItemClass, 'px-2.5 text-[12px]')}>
            {t.projects.overview.platform}
          </ToggleGroupItem>
        </ToggleGroup>
      )}
      {connection && <LiveDot state={connection} label={t.overview.live} />}
    </PageHeader>
  )
}

export function OverviewPage() {
  const overview = useOverviewFilter()
  const { filter } = overview
  // Legacy project-scoped overview URL (/?project=<name>) redirects directly to the Project Home page (/p/<name>).
  if (filter.kind === 'project') {
    return <Navigate to={projectBase(filter.name)} replace />
  }
  return (
    <PageFrame>
      {overview.query ? (
        <OverviewContent key={overview.key} overview={overview} query={overview.query} />
      ) : (
        <>
          <Header overview={overview} />
          <Sheet className="flex-1">
            <PageBody width="wide">
              <OverviewScopeNotFound name="" onBack={() => overview.select('')} />
            </PageBody>
          </Sheet>
        </>
      )}
    </PageFrame>
  )
}

function OverviewContent({ overview, query }: { overview: Overview; query: ScopeQuery }) {
  const live = useOverviewLive(query)
  const [tab, setTab] = useState<OverviewTab>('agents')
  const [creating, setCreating] = useState(false)
  const { filter, projects } = overview
  const noAgents = live.synced && live.agents.length === 0
  const firstRun = useFirstRun()
  const createScope =
    filter.kind === 'platform'
      ? ({ kind: 'platform' } as const)
      : projects
        ? defaultProjectScope(projects)
        : null
  const labels = filter.kind === 'all' && projects ? labelsFor(projects) : null
  const statsHref = statsPathFor(filter)

  // Shared query keys with UsageSection and AnomaliesSection: populates the KPI strip and tab counts without extra requests.
  const todayUsage = useUsage('today', () => usageRangeStart('today').toISOString(), query)
  const anomalies = useAnomalies(() => new Date(Date.now() - config.overviewDefaults.anomalyWindowHours * 60 * 60 * 1000).toISOString(), query)
  const todayTokens = todayUsage.data ? sumUsage(todayUsage.data.rows).total : undefined
  const issuesCount = anomalies.data?.pages[0]?.total

  return (
    <ScopeLabelContext.Provider value={labels}>
      <Header
        overview={overview}
        connection={live.connection}
        showActions={!noAgents}
        canCreate={createScope !== null}
        onCreate={() => setCreating(true)}
      />
      <Sheet className="flex-1">
        <PageBody width="wide" innerClassName="flex flex-col gap-4">
          {noAgents ? (
            filter.kind === 'all' ? (
              // A console with no Agents opens the first run by itself, once per session, until it was put off with Not now.
              firstRun.skipped || firstRunShownThisSession() ? (
                <EmptyOverview onCreate={() => setCreating(true)} />
              ) : (
                <Navigate to="/start" replace />
              )
            ) : (
              <OverviewScopeEmpty project={filter.kind === 'project' ? (filter.project ?? null) : null} />
            )
          ) : (
            <>
              <PendingSection scope={query} />
              <OverviewKpiStrip
                live={live}
                issuesCount={issuesCount}
                todayTokens={todayTokens}
                statsHref={statsHref}
                onOpenIssues={() => setTab('issues')}
              />
              <SubNav
                aria-label={t.overview.tabs.label}
                value={tab}
                onChange={setTab}
                className="px-0 sm:px-0"
                items={[
                  {
                    key: 'agents',
                    label: t.overview.tabs.agents,
                    count: live.synced ? live.agents.length : undefined,
                    controls: 'overview-panel-agents',
                  },
                  {
                    key: 'issues',
                    label: t.overview.tabs.issues,
                    count: issuesCount,
                    badge:
                      issuesCount !== undefined && issuesCount > 0 ? (
                        <span aria-hidden="true" className="size-1.5 rounded-full bg-red" />
                      ) : undefined,
                    controls: 'overview-panel-issues',
                  },
                  {
                    key: 'usage',
                    label: t.overview.tabs.usage,
                    controls: 'overview-panel-usage',
                  },
                ]}
              />
              <div id={`overview-panel-${tab}`} role="tabpanel" className="min-w-0">
                {tab === 'agents' && <RunStatusSection live={live} />}
                {tab === 'issues' && <AnomaliesSection scope={query} query={anomalies} />}
                {tab === 'usage' && <UsageSection scope={query} statsHref={statsHref} todayQuery={todayUsage} />}
              </div>
            </>
          )}
        </PageBody>
      </Sheet>
      {creating && createScope && <CreateAgentDialog scope={createScope} onClose={() => setCreating(false)} />}
    </ScopeLabelContext.Provider>
  )
}
