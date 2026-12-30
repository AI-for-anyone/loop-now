import { useRef, useState } from 'react'
import { ArrowUpRightIcon, ListChecksIcon, PlusIcon, SearchIcon, UploadIcon } from 'lucide-react'
import { Link, useSearchParams } from 'react-router'
import type { Schemas } from '@/api/client'
import { drawingPath, type Drawing } from '@/api/drawings'
import { t } from '@/i18n'
import { drawingText as text } from '@/i18n/drawing-parts'
import { projectBase } from '@/lib/scope'
import { usePhoneShell } from '@/lib/use-media-query'
import { useNow } from '@/lib/use-now'
import { useTheme } from '@/theme/store'
import { useDrawingActions } from './actions'
import { DrawingMenu } from './DrawingMenu'
import { drawingPictureURL } from './picture-url'
import { UnseenDot } from './UnseenDot'
import { useUnseenDrawing } from './use-seen-drawings'

type Project = Schemas['Project']
const card = t.agentDrawings.card

function Preview({ drawing }: { drawing: Drawing }) {
  const { resolvedTheme } = useTheme()
  const [failed, setFailed] = useState<string>()
  if (!drawing.readable) return card.unreadable
  if (!drawing.elementCount) return text.page.empty
  const src = drawingPictureURL(drawing, resolvedTheme)
  return failed === src ? card.failed : <img loading="lazy" src={src} alt="" onError={() => setFailed(src)} />
}

function OverviewCard({ drawing, changed, now }: { drawing: Drawing; changed: boolean; now: number }) {
  const { id, name, updatedAt, updatedBy } = drawing
  const time = t.leftSide.since(now - Date.parse(updatedAt))
  return (
    <li className="relative min-w-0">
      <Link to={drawingPath(id)} title={name} aria-label={changed ? t.agentDrawings.unseen(name) : name} className="drawing-card">
        <span className="drawing-preview"><Preview drawing={drawing} /></span>
        <span className="mt-2 flex items-center gap-1.5 pr-8 font-medium">
          {changed && <UnseenDot />}
          <span className="truncate">{name}</span>
        </span>
        <time dateTime={updatedAt} title={text.versions.at(updatedAt)} className="block truncate pr-8 text-[12px] text-ink-500">
          {updatedBy.kind === 'agent' ? text.page.changedBy(time, text.versions.by.agent(updatedBy.agentName)) : time}
        </time>
      </Link>
      <DrawingMenu drawing={drawing} label={text.actions(name)} onPage className="drawing-icon absolute right-0 bottom-1" iconClassName="size-4" />
    </li>
  )
}

interface OverviewProps {
  drawings: Drawing[]
  projects: Project[]
  selected?: Project
  target?: Project
  importFiles: (files: File[]) => void
  onBack: () => void
}

export function DrawingOverview({ drawings, projects, selected, target, importFiles, onBack }: OverviewProps) {
  const actions = useDrawingActions()
  const unseen = useUnseenDrawing()
  const phone = usePhoneShell()
  const now = useNow(30_000)
  const [, setParams] = useSearchParams()
  const input = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const wanted = query.trim().toLowerCase()
  const matches = (name: string) => name.toLowerCase().includes(wanted)
  // The stream already puts progress first and the newest changes after it.
  const groups = new Map<string, Drawing[]>()
  for (const drawing of drawings) {
    const group = groups.get(drawing.projectId)
    if (group) group.push(drawing)
    else groups.set(drawing.projectId, [drawing])
  }
  const sections = (selected ? [selected] : projects).flatMap((project) => {
    const all = groups.get(project.id) ?? []
    const list = matches(project.name) ? all : all.filter(({ name }) => matches(name))
    return list.length || matches(project.name) ? [{ project, all, list }] : []
  })
  const first = sections.find(({ list }) => list.length)?.list[0]
  const pill = (label: string, count: number, id?: string) => (
    <button key={id ?? 'all'} type="button" aria-label={text.page.filter(label, count)} aria-pressed={selected?.id === id} onClick={() => setParams(id ? { project: id } : {}, { replace: true })}>
      <span className="truncate">{label}</span>
      <span className="text-[12px] text-ink-500">{count}</span>
    </button>
  )

  return (
    <div className="drawing-overview">
      <div className="mx-auto max-w-[1240px]">
        <header className="flex flex-wrap items-center gap-3">
          <h1 className="mr-auto flex items-baseline gap-2 text-[22px] font-semibold">
            {text.heading}<span className="text-[14px] font-normal text-ink-500">{drawings.length}</span>
          </h1>
          <label className="drawing-search">
            <SearchIcon className="size-4 shrink-0" />
            <input
              autoFocus={!phone}
              type="search"
              aria-label={text.page.search}
              placeholder={text.page.search}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return
                if (event.key === 'Enter' && first) actions.open(first.id)
                if (event.key === 'Escape') {
                  event.preventDefault()
                  if (query) setQuery('')
                  else onBack()
                }
              }}
            />
          </label>
          <input
            hidden
            type="file"
            accept=".excalidraw"
            multiple
            ref={input}
            onChange={(event) => {
              importFiles(Array.from(event.target.files ?? []))
              event.target.value = ''
            }}
          />
          <button type="button" className="drawing-action border border-hairline" disabled={!target} title={target && text.page.importIn(target.name)} onClick={() => input.current?.click()}>
            <UploadIcon className="size-4" />{text.page.import}
          </button>
        </header>
        <div className="drawing-filters">
          {pill(text.page.all, drawings.length)}
          {projects.map(({ name, id }) => pill(name, groups.get(id)?.length ?? 0, id))}
        </div>
        {!sections.length && <p className="py-12 text-center text-ink-500">{text.page.noMatches}</p>}
        {sections.map(({ project, all, list }) => (
          <section key={project.id} aria-label={text.list(project.name)} className="drawing-section">
            <div className="flex flex-wrap items-center gap-x-2">
              <h2 className="mr-auto flex min-w-0 items-center gap-2 text-[15px] font-semibold">
                <Link to={projectBase(project.name)} aria-label={text.page.toProject(project.name)} title={text.page.toProject(project.name)} className="flex min-w-0 items-center gap-1 hover:underline">
                  <span className="truncate">{project.name}</span>
                  <ArrowUpRightIcon className="size-3.5 shrink-0 text-ink-500" />
                </Link>
                <span className="text-[12px] font-normal text-ink-500">{all.length}</span>
              </h2>
              {!all.some(({ progress }) => progress) && (
                <button type="button" className="drawing-action" onClick={() => actions.createProgress(project.id)}>
                  <ListChecksIcon className="size-4" />{t.drawings.createProgress}
                </button>
              )}
              {!selected && (
                <button type="button" className="drawing-action" onClick={() => actions.create(project.id)}>
                  <PlusIcon className="size-4" />{t.drawings.create}
                </button>
              )}
            </div>
            {(selected || list.length > 0) && (
              <ul className="drawing-grid">
                {selected && (
                  <li>
                    <button type="button" className="drawing-preview drawing-new" onClick={() => actions.create(project.id)}>
                      <PlusIcon className="size-6" />{t.drawings.create}
                    </button>
                  </li>
                )}
                {list.map((drawing) => <OverviewCard key={drawing.id} drawing={drawing} changed={unseen(drawing)} now={now} />)}
              </ul>
            )}
          </section>
        ))}
      </div>
    </div>
  )
}
