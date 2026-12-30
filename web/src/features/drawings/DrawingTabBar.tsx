import { useTabDrag } from '@/lib/tab-drag'
import { useEffect, useRef, useState } from 'react'
import { LayoutGridIcon, PlusIcon, XIcon } from 'lucide-react'
import { Link } from 'react-router'
import { ApiError, type Schemas } from '@/api/client'
import { useRenameDrawing } from '@/api/drawing-changes'
import type { Drawing } from '@/api/drawings'
import { t } from '@/i18n'
import { drawingText as text } from '@/i18n/drawing-parts'
import { describeError, fieldError } from '@/lib/errors'
import { projectBase } from '@/lib/scope'
import { toastStore } from '@/lib/toast'
import { usePhoneShell } from '@/lib/use-media-query'
import { DrawingMenu } from './DrawingMenu'
import { DrawingSaveNote } from './DrawingView'
import { focusDrawing } from './focus'
import { UnseenDot } from './UnseenDot'
import type { DrawingTabs } from './use-drawing-tabs'
import { useUnseenDrawing } from './use-seen-drawings'

type Project = Schemas['Project']
const focusEditor = () => focusDrawing(document.querySelector('[data-drawing-slot]'))

function TabName({ drawing, done }: { drawing: Drawing; done: () => void }) {
  const rename = useRenameDrawing(drawing.id)
  const finished = useRef(false)
  const finish = (value?: string) => {
    if (finished.current) return
    finished.current = true
    done()
    const name = value?.trim()
    if (!name || name === drawing.name) return
    void rename.mutateAsync(name).catch((error) => {
      const taken = error instanceof ApiError && error.code === 'name_conflict'
      toastStore.show(taken ? text.rename.taken : fieldError(error, 'name') ? text.rename.rules : describeError(error))
    })
  }
  return (
    <input
      autoFocus
      aria-label={text.rename.name}
      className="min-w-0 flex-1 rounded-input bg-surface-control px-1.5 py-1 outline-none shadow-focus"
      defaultValue={drawing.name}
      onFocus={(event) => event.target.select()}
      onBlur={(event) => finish(event.target.value)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || !['Enter', 'Escape'].includes(event.key)) return
        event.preventDefault()
        finish(event.key === 'Enter' ? event.currentTarget.value : undefined)
        focusEditor()
      }}
    />
  )
}

interface BarProps {
  tabs: DrawingTabs
  drawings?: Drawing[]
  projects?: Project[]
  project?: Project
  target?: Project
  create?: () => void
}

export function DrawingTabBar({ tabs, drawings, projects, project, target, create }: BarProps) {
  const phone = usePhoneShell()
  const unseen = useUnseenDrawing()
  const [editing, setEditing] = useState<string | null>(null)
  const { ref: strip, props } = useTabDrag(tabs.move)
  const { activeId, ids } = tabs
  const byId = new Map(drawings?.map((drawing) => [drawing.id, drawing]))
  const names = new Map(projects?.map(({ id, name }) => [id, name]))
  const active = activeId ? byId.get(activeId) : undefined
  const homeLabel = project ? text.page.toProject(project.name) : text.state.toConsole
  const addLabel = target ? text.createIn(target.name) : t.drawings.create
  useEffect(() => {
    strip.current?.querySelector('[aria-selected="true"]')?.parentElement?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [activeId, ids.length, strip])

  return (
    <header className="drawing-bar">
      <div role="tablist" aria-label={text.heading} className="flex min-w-0 items-end">
        <button type="button" role="tab" aria-selected={!activeId} className="drawing-home" aria-label={text.page.overview} title={`${text.page.overview} (Alt+P)`} onClick={tabs.overview}>
          <LayoutGridIcon className="size-[18px]" />
        </button>
        <div className="no-scrollbar flex min-w-0 overflow-x-auto" {...props}>
          {ids.map((id, index) => {
            const drawing = byId.get(id)
            const name = drawing?.name ?? (drawings ? t.agentDrawings.card.gone : text.state.loading)
            const owner = drawing && names.get(drawing.projectId)
            const label = owner ? text.page.title(name, owner) : name
            const changed = drawing && unseen(drawing)
            const selected = id === activeId
            return (
              <div key={id} className="drawing-tab" data-active={selected} onAuxClick={(event) => {
                if (event.button === 1) tabs.close(id)
              }}>
                {drawing && editing === id ? <TabName drawing={drawing} done={() => setEditing(null)} /> : (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    aria-label={changed ? t.agentDrawings.unseen(label) : label}
                    title={index < 9 ? `${label} (Alt+${index + 1})` : label}
                    className="drawing-tab-name"
                    onClick={() => selected ? focusEditor() : tabs.open(id)}
                    onDoubleClick={() => !phone && drawing && setEditing(id)}
                  >
                    {changed && <UnseenDot />}
                    <span className="truncate">{name}</span>
                    {owner && <span className="truncate text-[12px] font-normal text-ink-500">{owner}</span>}
                  </button>
                )}
                <button type="button" className="drawing-icon drawing-close" aria-label={t.filePanel.closeTab(label)} title={t.filePanel.closeTab(label)} onClick={() => tabs.close(id)}>
                  <XIcon className="size-3.5" />
                </button>
              </div>
            )
          })}
        </div>
      </div>
      <button type="button" className="drawing-icon" aria-label={addLabel} title={`${addLabel} (Alt+N)`} onClick={create} disabled={!create}>
        <PlusIcon className="size-[18px]" />
      </button>
      <div className="ml-auto flex items-center gap-1">
        {activeId && <DrawingSaveNote drawingId={activeId} />}
        {active && !phone && <DrawingMenu drawing={active} label={text.moreActions} onPage className="drawing-icon" iconClassName="size-4" />}
        <Link to={project ? projectBase(project.name) : '/'} aria-label={homeLabel} title={homeLabel} className="drawing-icon">
          <img src={`${import.meta.env.BASE_URL}favicon.svg`} alt="" className="size-5" />
        </Link>
      </div>
    </header>
  )
}
