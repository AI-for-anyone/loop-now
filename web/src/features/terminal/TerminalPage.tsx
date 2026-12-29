import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type FormEvent, type TouchEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { MinusIcon, PencilIcon, PlusIcon, XIcon } from 'lucide-react'
import { api, ApiError, call, type Schemas } from '@/api/client'
import { useContextInfo } from '@/api/queries'
import { terminalKeys, useAgentTerminal, useCloseTerminal, useCreateTerminal, useRenameTerminal, useTerminalAccess, useTerminals } from '@/api/terminal'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { ErrorAlert } from '@/components/ErrorAlert'
import { PageFrame, PageHeader } from '@/components/PageHeader'
import { Button } from '@/components/ui/button'
import { useAgentContext } from '@/features/agents/agent-context'
import { usePageAddress } from '@/features/file-panel/page-address'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { useSkin } from '@/theme/store'
import type { CheckResult } from './connection'
import { KeyRow } from './KeyRow'
import type { Modifiers } from './keys'
import { clampFont, DEFAULT_FONT, DEFAULT_FONT_TOUCH, terminalTheme } from './palette'
import { terminalName, useTouchScreen } from './terminal-text'
import { TerminalView, type TerminalHandle, type TerminalStatus } from './TerminalView'

type Terminal = Schemas['Terminal']

const FONT_KEY = 'loop-now.terminal.font'

function readFont(touch: boolean): number {
  try {
    const saved = Number(localStorage.getItem(FONT_KEY))
    if (saved) return clampFont(saved)
  } catch {
    // Storage may be unavailable.
  }
  return touch ? DEFAULT_FONT_TOUCH : DEFAULT_FONT
}

// On iOS the keyboard covers the page instead of shrinking it: the page follows the visible part, so the key row stays above the keyboard.
function useVisibleHeight(ref: React.RefObject<HTMLElement | null>, enabled: boolean): number | null {
  const [height, setHeight] = useState<number | null>(null)
  useEffect(() => {
    const vv = window.visualViewport
    if (!enabled || !vv) return
    const update = () => {
      const el = ref.current
      if (!el) return
      const top = el.getBoundingClientRect().top
      const visible = vv.height + vv.offsetTop - top
      setHeight(visible > 120 && visible < window.innerHeight - top - 1 ? Math.floor(visible) : null)
    }
    vv.addEventListener('resize', update)
    vv.addEventListener('scroll', update)
    return () => {
      vv.removeEventListener('resize', update)
      vv.removeEventListener('scroll', update)
    }
  }, [ref, enabled])
  return enabled ? height : null
}

// The Terminal page: tabs of the terminals, the screen of the chosen one, its ended or refused state, the text size, and on touch screens
// the key row. Shown only when this console may use the terminal (GET /terminal-access); otherwise it says why.
export function TerminalPage() {
  const { terminalId } = useParams<{ terminalId?: string }>()
  const navigate = useNavigate()
  const go = useCallback((id: string | null, replace = false) => void navigate(id ? `/terminal/${id}` : '/terminal', { replace }), [navigate])
  return (
    <PageFrame>
      <PageHeader crumbs={[{ label: t.shell.global }]} title={t.terminal.title} />
      <TerminalBody agentId={null} asked={false} terminalId={terminalId ?? null} onTerminal={go} takesFocus={() => true} />
    </PageFrame>
  )
}

const CHOSEN = 'terminal'
const ANSWERED = 'opened'

// The terminals of an Agent, beside its conversation or as a page of its own on a phone: those opened for it, which start in its working
// folder. Its address keeps which one is chosen, also while the person is at another Agent, and which opening of the page was answered with
// a terminal, so that coming back to the Agent starts none. A screen that comes up takes the cursor only from the panel: someone who comes
// back to the Agent may be writing to it already.
export function TerminalPanel() {
  const { agent } = useAgentContext()
  const { search, replaceSearch, opened } = usePageAddress()
  return (
    <div className="flex h-full min-h-0 flex-col">
      <TerminalBody
        agentId={agent.id}
        asked={search.get(ANSWERED) !== String(opened)}
        terminalId={search.get(CHOSEN)}
        onTerminal={(id) => replaceSearch(new URLSearchParams({ ...(id && { [CHOSEN]: id }), [ANSWERED]: String(opened) }))}
        takesFocus={() => document.activeElement?.closest('[data-file-panel]') != null}
      />
    </div>
  )
}

interface Chosen {
  // Whose terminals; null for all of them.
  agentId: string | null
  // The person has just opened the page of this Agent's terminals: one that runs comes up, else a new one starts.
  asked: boolean
  terminalId: string | null
  // replace: the terminal that was shown is gone, or none was chosen yet.
  onTerminal: (id: string | null, replace?: boolean) => void
  // Whether a terminal that nobody has just chosen takes the cursor as it comes up.
  takesFocus: () => boolean
}

function TerminalBody(chosen: Chosen) {
  const access = useTerminalAccess()
  const allowed = access.data?.allowed === true
  const list = useTerminals(allowed)

  return (
    <>
      {access.isError && (
        <div className="p-4 sm:p-6">
          <ErrorAlert error={access.error} />
        </div>
      )}
      {access.data && !allowed && <Refused reason={access.data.reason} />}
      {allowed && list.isError && (
        <div className="p-4 sm:p-6">
          <ErrorAlert error={list.error} />
        </div>
      )}
      {allowed && list.data && <Terminals terminals={list.data.terminals} max={list.data.max} {...chosen} />}
    </>
  )
}

function Refused({ reason, lost }: { reason: Schemas['TerminalAccess']['reason']; lost?: boolean }) {
  const copy = t.terminal.refused
  const context = useContextInfo()
  const local = context.data?.door === 'local'
  const why = reason === 'off' ? `${copy.off} ${local ? copy.offLocal : copy.offRemote}` : reason ? copy[reason] : copy.lost
  return (
    <div className="flex flex-1 items-start justify-center overflow-auto p-4 sm:p-10">
      <section aria-labelledby="terminal-refused-title" className="w-full max-w-[520px] rounded-card border border-hairline-strong bg-paper-raised p-5 shadow-print-rest sm:p-6">
        <PromptMark muted />
        <h2 id="terminal-refused-title" className="mt-4 font-heading text-[19px] font-semibold text-ink">
          {copy.title}
        </h2>
        {lost && <p className="mt-2 text-[14.5px] leading-[1.65] font-medium text-red-text">{copy.lost}</p>}
        <p className="mt-2 text-[14.5px] leading-[1.65] text-ink-700">{why}</p>
        {reason === 'off' && local && (
          <Button asChild variant="secondary" className="mt-4">
            <Link to="/settings/terminal">{copy.openSettings}</Link>
          </Button>
        )}
      </section>
    </div>
  )
}

// The page's mark: a prompt, printed with the riso misregistration in Plate.
function PromptMark({ muted }: { muted?: boolean }) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        'inline-flex h-12 w-16 items-center justify-center rounded-card border-2 font-mono text-[22px] leading-none font-bold',
        muted ? 'border-ink-500 text-ink-500' : 'riso-misreg-sm border-ink bg-ink text-surface-canvas',
      )}
    >
      ❯_
    </div>
  )
}

function Terminals({ terminals, max, agentId, asked: wanted, terminalId, onTerminal, takesFocus }: { terminals: Terminal[]; max: number } & Chosen) {
  const queryClient = useQueryClient()
  const create = useCreateTerminal()
  const agentTerminal = useAgentTerminal()
  const [failed, setFailed] = useState<unknown>(null)
  const close = useCloseTerminal()
  const touch = useTouchScreen()
  const screen = terminalTheme(useSkin()).background ?? '#0B0B0B'
  const [fontSize, setFontSize] = useState(() => readFont(touch))
  const [modifiers, setModifiers] = useState<Modifiers>({ ctrl: false, alt: false })
  const [statuses, setStatuses] = useState<Record<string, TerminalStatus>>({})
  const [visited, setVisited] = useState<string[]>([])
  const [closing, setClosing] = useState<Terminal | null>(null)
  // Tabs taken off the list here (gone, or closed) before the list is read again.
  const [dropped, setDropped] = useState<string[]>([])
  const handles = useRef(new Map<string, TerminalHandle | null>())
  const screenRef = useRef<HTMLDivElement>(null)
  const visibleHeight = useVisibleHeight(screenRef, touch)

  const shown = useMemo(() => terminals.filter((item) => !dropped.includes(item.id) && (agentId === null || item.agentId === agentId)), [terminals, dropped, agentId])
  // Of the whole computer: the limit is for all of them.
  const running = terminals.filter((item) => item.state === 'running' && !dropped.includes(item.id)).length
  const active = shown.find((item) => item.id === terminalId) ?? null

  // Without a chosen terminal, open the first running one (else the first one).
  useEffect(() => {
    if (wanted || active || shown.length === 0) return
    const first = shown.find((item) => item.state === 'running') ?? shown[0]
    onTerminal(first.id, true)
  }, [wanted, active, shown, onTerminal])

  // The person chose this one: it gets the cursor, also when the button they pressed is gone by then.
  const asked = useRef(false)
  const choose = (id: string | null, replace?: boolean) => {
    asked.current = id !== active?.id
    onTerminal(id, replace)
  }
  const takeFocus = () => {
    const own = asked.current
    asked.current = false
    return own || takesFocus()
  }

  const bring = useEffectEvent((isCurrent: () => boolean) => {
    if (agentId === null) return
    agentTerminal(agentId, terminalId).then(
      ({ id }) => {
        if (!isCurrent()) return
        setFailed(null)
        const there = id === active?.id
        choose(id)
        if (there && takesFocus()) handles.current.get(id)?.focus()
      },
      (error: unknown) => {
        if (!isCurrent()) return
        setFailed(error)
        onTerminal(active?.id ?? null, true)
      },
    )
  })
  useEffect(() => {
    if (!wanted) return
    let current = true
    bring(() => current)
    return () => {
      current = false
    }
  }, [wanted])

  // A tab's screen stays once opened, so going back to it needs no new replay.
  if (active && !visited.includes(active.id)) setVisited([...visited, active.id])

  useEffect(() => {
    try {
      localStorage.setItem(FONT_KEY, String(fontSize))
    } catch {
      // Storage may be unavailable.
    }
  }, [fontSize])

  const openNew = () => {
    setFailed(null)
    create.mutate(agentId === null ? {} : { agentId }, { onSuccess: (terminal) => choose(terminal.id) })
  }

  const dropTab = (id: string) => {
    setDropped((ids) => [...ids, id])
    setVisited((ids) => ids.filter((item) => item !== id))
    if (id === active?.id) {
      const rest = shown.filter((item) => item.id !== id)
      choose(rest[0]?.id ?? null, true)
    }
  }

  const closeTab = async (terminal: Terminal) => {
    await close.mutateAsync(terminal.id)
    dropTab(terminal.id)
  }

  // After a connection failed or dropped: may this console still attach, and is the terminal still there?
  const check = useCallback(
    (id: string) => async (): Promise<CheckResult> => {
      try {
        const access = await call(api.GET('/terminal-access'))
        queryClient.setQueryData(terminalKeys.access, access)
        if (!access.allowed) return 'refused'
        const list = await call(api.GET('/terminals'))
        queryClient.setQueryData(terminalKeys.list, list)
        return list.terminals.some((item) => item.id === id) ? 'retry' : 'gone'
      } catch {
        return 'retry'
      }
    },
    [queryClient],
  )

  // Pinching the screen changes the text size.
  const pinch = useRef<{ distance: number; size: number } | null>(null)
  const distance = (event: TouchEvent) => Math.hypot(event.touches[0].clientX - event.touches[1].clientX, event.touches[0].clientY - event.touches[1].clientY)
  const onTouchStart = (event: TouchEvent) => {
    if (event.touches.length === 2) pinch.current = { distance: distance(event), size: fontSize }
  }
  const onTouchMove = (event: TouchEvent) => {
    if (event.touches.length !== 2 || !pinch.current || pinch.current.distance === 0) return
    setFontSize(clampFont(pinch.current.size * (distance(event) / pinch.current.distance)))
  }
  const onTouchEnd = () => {
    pinch.current = null
  }

  const status = active ? statuses[active.id] : undefined
  const connection = status?.connection
  const ended = active && (connection?.kind === 'ended' ? connection : active.state === 'ended' ? { kind: 'ended' as const, reason: active.endReason ?? 'closed', exitCode: active.exitCode } : null)

  if (shown.length === 0 && wanted) return <Starting screen={screen} />
  if (shown.length === 0) return <Empty agent={agentId !== null} onOpen={openNew} pending={create.isPending} error={create.error ?? failed} />

  return (
    <div ref={screenRef} className="flex min-h-0 flex-1 flex-col" style={visibleHeight !== null ? { height: visibleHeight, flex: 'none' } : undefined}>
      <div className="flex shrink-0 items-end gap-2 border-b border-hairline-strong bg-surface-subtle px-2 pt-2 sm:px-4">
        <div role="tablist" aria-label={t.terminal.tabs} className="flex min-w-0 flex-1 items-end gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {shown.map((terminal) => (
            <Tab
              key={terminal.id}
              terminal={terminal}
              selected={terminal.id === active?.id}
              status={statuses[terminal.id]}
              screen={screen}
              onSelect={() => choose(terminal.id)}
              onClose={() => (terminal.state === 'running' ? setClosing(terminal) : void closeTab(terminal))}
            />
          ))}
          <button
            type="button"
            aria-label={t.terminal.newTab}
            title={running >= max ? t.terminal.newTabLimit(max) : t.terminal.newTab}
            disabled={running >= max || create.isPending}
            onClick={openNew}
            className="mb-1.5 ml-0.5 inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-stamp border border-dashed border-ink-500 text-ink-700 transition-colors hover:border-ink hover:bg-surface-hover hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
          >
            <PlusIcon aria-hidden="true" className="size-4" strokeWidth={2.6} />
          </button>
        </div>
        <div className="mb-1.5 flex shrink-0 items-center gap-0.5 rounded-stamp border border-hairline bg-surface-control p-0.5">
          <Button type="button" variant="ghost" size="icon-xs" aria-label={t.terminal.font.smaller} onClick={() => setFontSize((size) => clampFont(size - 1))}>
            <MinusIcon aria-hidden="true" />
          </Button>
          <span aria-live="polite" aria-label={t.terminal.font.size(fontSize)} className="w-6 text-center font-mono text-[12px] tabular-nums text-ink-700">
            {fontSize}
          </span>
          <Button type="button" variant="ghost" size="icon-xs" aria-label={t.terminal.font.larger} onClick={() => setFontSize((size) => clampFont(size + 1))}>
            <PlusIcon aria-hidden="true" />
          </Button>
        </div>
      </div>
      {Boolean(create.error || close.error || failed) && (
        <div className="shrink-0 px-3 pt-2 sm:px-4">
          <ErrorAlert error={create.error ?? close.error ?? failed} />
        </div>
      )}

      <div
        className="relative min-h-0 flex-1 p-1.5 sm:p-2.5"
        style={{ background: screen }}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
      >
        {visited.map((id) => {
          const terminal = shown.find((item) => item.id === id)
          if (!terminal) return null
          return (
            <div key={id} role="tabpanel" aria-label={terminalName(terminal)} className={cn('absolute inset-1.5 sm:inset-2.5', id !== active?.id && 'invisible')}>
              <TerminalView
                terminal={terminal}
                active={id === active?.id}
                takesFocus={takeFocus}
                touch={touch}
                fontSize={fontSize}
                modifiers={modifiers}
                onModifiersUsed={() => setModifiers({ ctrl: false, alt: false })}
                onStatus={(next) => {
                  setStatuses((all) => ({ ...all, [id]: next }))
                  // Access was taken away: read it again, so the page says why.
                  if (next.connection.kind === 'lost') void queryClient.invalidateQueries({ queryKey: terminalKeys.access })
                }}
                check={check(id)}
                handleRef={(handle) => {
                  handles.current.set(id, handle)
                }}
              />
            </div>
          )
        })}
        {active && <ScreenStatus status={status} />}
        {active && ended && (
          <Slip>
            <p className="min-w-0 flex-1 text-[14px] font-semibold text-ink">
              {ended.reason === 'exited' ? t.terminal.ended.exited(ended.exitCode) : t.terminal.ended[ended.reason]}
            </p>
            <div className="flex shrink-0 gap-2">
              <Button type="button" size="sm" variant="secondary" onClick={() => void closeTab(active)}>
                {t.terminal.ended.dismiss}
              </Button>
              <Button type="button" size="sm" disabled={running >= max || create.isPending} onClick={openNew}>
                {t.terminal.ended.openNew}
              </Button>
            </div>
          </Slip>
        )}
        {active && connection?.kind === 'gone' && (
          <Slip>
            <p className="min-w-0 flex-1 text-[14px] font-semibold text-ink">{t.terminal.gone}</p>
            <Button type="button" size="sm" variant="secondary" onClick={() => dropTab(active.id)}>
              {t.terminal.ended.dismiss}
            </Button>
          </Slip>
        )}
        {active && (connection?.kind === 'lost' || connection?.kind === 'refused') && (
          <Slip tone="red">
            <p className="min-w-0 flex-1 text-[14px] font-semibold text-red-text">{t.terminal.refused.lost}</p>
          </Slip>
        )}
      </div>

      {touch && active && !ended && (!connection || connection.kind === 'live' || connection.kind === 'connecting' || connection.kind === 'reconnecting') && (
        <KeyRow handle={() => handles.current.get(active.id) ?? null} modifiers={modifiers} onModifiers={setModifiers} />
      )}

      <ConfirmDialog
        open={closing !== null}
        onOpenChange={(open) => !open && setClosing(null)}
        title={closing ? t.terminal.closeConfirm.title(terminalName(closing)) : ''}
        body={t.terminal.closeConfirm.body}
        confirmLabel={t.terminal.closeConfirm.confirm}
        destructive
        onConfirm={async () => {
          if (closing) await closeTab(closing)
          setClosing(null)
        }}
      />
    </div>
  )
}

// A slip of paper over the bottom of the screen: the terminal ended, is gone, or may no longer be used here.
function Slip({ tone, children }: { tone?: 'red'; children: React.ReactNode }) {
  return (
    <div
      role="status"
      className={cn(
        'absolute inset-x-3 bottom-3 z-10 flex flex-wrap items-center gap-x-4 gap-y-2.5 rounded-card border-2 px-4 py-3 shadow-[4px_4px_0_rgb(0_0_0/0.45)] sm:inset-x-auto sm:right-5 sm:bottom-5 sm:left-5',
        tone === 'red' ? 'border-red bg-tint-red' : 'border-ink bg-paper-raised',
      )}
    >
      {children}
    </div>
  )
}

// A stamp in the screen's corner while connecting, reconnecting, or sized for another console.
function ScreenStatus({ status }: { status: TerminalStatus | undefined }) {
  const copy = t.terminal.status
  const kind = status?.connection.kind ?? 'connecting'
  const text = kind === 'connecting' ? copy.connecting : kind === 'reconnecting' ? copy.reconnecting : kind === 'live' && status?.sizedElsewhere ? copy.sizedElsewhere : null
  if (!text) return null
  return (
    <div
      role="status"
      className={cn(
        'pointer-events-none absolute top-3 right-3 z-10 max-w-[calc(100%-24px)] rounded-stamp border px-2 py-0.5 text-[12px] font-semibold tracking-wide shadow-[2px_2px_0_rgb(0_0_0/0.4)] sm:top-4 sm:right-5',
        kind === 'reconnecting' ? 'border-riso-yellow bg-riso-yellow text-[#18265E]' : 'border-white/40 bg-black/60 text-white',
      )}
    >
      {text}
    </div>
  )
}

function Tab({
  terminal,
  selected,
  status,
  screen,
  onSelect,
  onClose,
}: {
  terminal: Terminal
  selected: boolean
  status: TerminalStatus | undefined
  screen: string
  onSelect: () => void
  onClose: () => void
}) {
  const rename = useRenameTerminal()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const name = terminalName(terminal)
  const ended = terminal.state === 'ended' || status?.connection.kind === 'ended'
  const reconnecting = status?.connection.kind === 'reconnecting' || status?.connection.kind === 'connecting'

  const save = (event: FormEvent) => {
    event.preventDefault()
    const next = draft.trim()
    rename.mutate({ terminalId: terminal.id, name: next === '' ? null : next }, { onSuccess: () => setEditing(false) })
  }

  return (
    <div
      style={selected ? { background: screen, borderColor: screen } : undefined}
      className={cn(
        'group relative flex h-9 max-w-[240px] shrink-0 items-center rounded-t-ticket border border-b-0 text-[13.5px] font-semibold',
        selected ? 'z-[1] -mb-px h-10 text-white' : 'border-hairline bg-paper-tab text-ink-700 hover:text-ink',
      )}
    >
      {editing ? (
        <form onSubmit={save} className="flex items-center px-2">
          <input
            aria-label={t.terminal.nameLabel}
            placeholder={t.terminal.nameHint}
            value={draft}
            maxLength={64}
            autoFocus
            onChange={(event) => setDraft(event.target.value)}
            onBlur={() => setEditing(false)}
            onKeyDown={(event) => event.key === 'Escape' && setEditing(false)}
            className="h-7 w-36 rounded-stamp border border-hairline-strong bg-surface-control px-1.5 text-[13px] text-ink outline-none focus-visible:shadow-focus"
          />
        </form>
      ) : (
        <button
          type="button"
          role="tab"
          aria-selected={selected}
          title={name}
          onClick={onSelect}
          onDoubleClick={() => {
            setDraft(terminal.name ?? '')
            setEditing(true)
          }}
          className="flex h-full min-w-0 cursor-pointer items-center gap-2 pr-1 pl-3 outline-none focus-visible:shadow-focus"
        >
          <span
            aria-hidden="true"
            className={cn(
              'size-[7px] shrink-0 rounded-full',
              ended ? 'bg-ink-500' : reconnecting ? 'bg-riso-yellow' : 'bg-green',
            )}
          />
          <span className="min-w-0 truncate">{name}</span>
        </button>
      )}
      {selected && !editing && (
        <button
          type="button"
          aria-label={t.terminal.renameLabel(name)}
          title={t.terminal.rename}
          onClick={() => {
            setDraft(terminal.name ?? '')
            setEditing(true)
          }}
          className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-stamp text-white/60 hover:bg-white/10 hover:text-white"
        >
          <PencilIcon aria-hidden="true" className="size-3" strokeWidth={2.4} />
        </button>
      )}
      {!editing && (
        <button
          type="button"
          aria-label={t.terminal.closeTab(name)}
          title={t.terminal.closeTab(name)}
          onClick={onClose}
          className={cn(
            'mr-1 inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-stamp',
            selected ? 'text-white/60 hover:bg-white/10 hover:text-white' : 'text-ink-500 hover:bg-surface-hover hover:text-ink',
          )}
        >
          <XIcon aria-hidden="true" className="size-3.5" strokeWidth={2.6} />
        </button>
      )}
    </div>
  )
}

// The screen of an Agent's terminal that is about to come up.
function Starting({ screen }: { screen: string }) {
  return (
    <div className="relative min-h-0 flex-1" style={{ background: screen }}>
      <ScreenStatus status={undefined} />
    </div>
  )
}

function Empty({ agent, onOpen, pending, error }: { agent: boolean; onOpen: () => void; pending: boolean; error: unknown }) {
  const copy = t.terminal.empty
  return (
    <div className="flex flex-1 items-start justify-center overflow-auto p-4 sm:items-center sm:p-10">
      <section aria-labelledby="terminal-empty-title" className="w-full max-w-[560px] rounded-card border border-hairline-strong bg-paper-raised p-6 shadow-print-rest sm:p-8">
        <PromptMark />
        <h2 id="terminal-empty-title" className="riso-misreg-sm mt-5 font-heading text-[22px] font-semibold text-ink">
          {copy.title}
        </h2>
        <p className="mt-2.5 max-w-[46ch] text-[14.5px] leading-[1.7] text-ink-700">{agent ? copy.bodyAgent : copy.body}</p>
        <Button type="button" className="mt-5" disabled={pending} onClick={onOpen}>
          <PlusIcon aria-hidden="true" />
          {copy.open}
        </Button>
        <ErrorAlert error={error} className="mt-4" />
        {agent && error instanceof ApiError && error.code === 'terminal_limit' && (
          <Link to="/terminal" className="mt-3 inline-block text-[13.5px] font-medium text-ink underline underline-offset-4 outline-none focus-visible:shadow-focus">
            {copy.all}
          </Link>
        )}
      </section>
    </div>
  )
}
