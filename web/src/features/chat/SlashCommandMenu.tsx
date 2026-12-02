import { useLayoutEffect, useRef, type ReactElement } from 'react'
import { Popover as PopoverPrimitive } from 'radix-ui'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { commandDescription, commandText, type Command, type CommandGroup } from './slash-commands'

const text = t.chat.commands

// One command on one line: the command as it is written (/<name> or $<name>), what it takes after it (mono, lighter), its description
// (the CLI's own text, plain, cut with an ellipsis; the row's tooltip gives it in full when cut), and for the CLI's commands and Skills
// a small chip at the right end saying where it comes from (Loop Now's own commands need none: their header says so). In a menu
// narrower than 320px (a phone narrower than about 350px) the description gives way, leaving only the command, its hint and chip.
function CommandRow({ command, id, selected, onActive, onChoose }: { command: Command; id: string; selected: boolean; onActive: () => void; onChoose: () => void }) {
  const description = commandDescription(command)
  const origin = command.group !== 'platform' && command.origin ? text.origins[command.origin] : null
  return (
    <div
      id={id}
      role="option"
      aria-selected={selected}
      onMouseDown={(event) => event.preventDefault()}
      // Only a pointer that moves selects a row: when the menu grows as its list loads it can slide under a pointer resting on the
      // input box, and that alone must not move the selection off the first command.
      onMouseMove={() => {
        if (!selected) onActive()
      }}
      onMouseEnter={(event) => {
        // The full description as a tooltip, only when the row cuts it short.
        const shown = event.currentTarget.querySelector<HTMLElement>('[data-command-description]')
        if (shown && shown.scrollWidth > shown.clientWidth) event.currentTarget.title = description
        else event.currentTarget.removeAttribute('title')
      }}
      onClick={onChoose}
      className="group flex h-[30px] min-w-0 cursor-pointer items-baseline gap-2.5 overflow-hidden rounded-[7px] px-2.5 whitespace-nowrap aria-selected:bg-surface-active"
    >
      <code className="max-w-[70%] shrink-0 truncate font-mono text-[13.5px] leading-[30px] font-semibold text-ink">{commandText(command)}</code>
      {command.argumentHint && <span data-command-hint className="min-w-0 shrink truncate font-mono text-[12.5px] text-ink-500">{command.argumentHint}</span>}
      <span data-command-description className="min-w-0 flex-1 truncate text-[12.5px] text-ink-500 group-aria-selected:text-ink-700 @max-[320px]:invisible">{description}</span>
      {origin && <span data-command-origin className="shrink-0 rounded-[5px] border border-hairline px-[5px] text-[11px] leading-4 text-ink-500">{origin}</span>}
    </div>
  )
}

// Why a command can't be used now: the full reason (a tooltip) and the few words the footer line says after the commands it covers.
function unavailableText(reason: Command['unavailableReason'], runtimeName: string | undefined): { full: string | undefined; brief: string } {
  if (!reason) return { full: undefined, brief: text.unavailable.brief.unknown }
  const full = reason === 'runtime_unsupported' && runtimeName ? text.unavailable.runtimeUnsupported(runtimeName) : text.unavailable.reasons[reason]
  return { full, brief: text.unavailable.brief[reason] }
}

// The commands that match but can't be used now, in one line for the footer: grouped by reason in the order they first come
// (“/compact no session yet; /export · /resume not supported by this CLI”); hovering a command or its reason gives the full reason. The
// line never wraps (a second line would cost a row of commands): when it doesn't fit it is cut with an ellipsis, and its tooltip has
// every group with its full reason.
function UnavailableLine({ blocked, runtimeName }: { blocked: Command[]; runtimeName: string | undefined }) {
  const byReason = new Map<Command['unavailableReason'], Command[]>()
  for (const command of blocked) byReason.set(command.unavailableReason, [...(byReason.get(command.unavailableReason) ?? []), command])
  const groups = [...byReason].map(([reason, commands]) => ({ reason, commands, ...unavailableText(reason, runtimeName) }))
  const whole = groups.map(({ commands, full, brief }) => `${commands.map(commandText).join(' · ')}: ${full ?? brief}`).join('\n')
  return (
    // Clicking a command that can't be used does nothing, and focus stays in the input box.
    <span role="group" aria-label={text.unavailable.title} title={whole} onMouseDown={(event) => event.preventDefault()} className="min-w-0 truncate">
      {groups.map(({ reason, commands, full, brief }, index) => (
        <span key={reason ?? 'none'}>
          {index > 0 && text.unavailable.separator}
          {commands.map((command, offset) => (
            <span key={commandText(command)}>
              {offset > 0 && ' · '}
              <span title={full}>{commandText(command)}</span>
            </span>
          ))}
          {' '}
          <span title={full}>{brief}</span>
        </span>
      ))}
    </span>
  )
}

// The command menu above the input box, in three groups, each under a small-caps header: Loop Now's own commands, the commands of the
// Agent's CLI (named by runtimeName), and its Skills. It is anchored to the input box's outer frame and pops upward; focus always stays in
// the input box (up/down, Enter, Tab and Esc are handled by the input box, which also scrolls the selected command into view).
// The menu is a small sheet of paper (light paper fill, navy border, riso blue shadow), and the selected item is yellow. Each command is
// one line (CommandRow), so about ten fit before the list scrolls inside the menu. items are already in group order (see matchCommands);
// option indexes run across groups.
// status: a one-line explanation while loading, when loading failed, when there's no list yet, or when nothing matches; when present,
// no commands are listed.
// blocked: commands that match but can't be used right now (runtime doesn't support it, no session yet, session file missing), named in
// one line of the footer with the reason, not selectable. runtimeName: the runtime the command list is for, naming the CLI's group and
// the reason a command is unsupported.
export function SlashCommandMenu({ runtimeName, open, listId, optionId, items, blocked = [], active, status, onActive, onChoose, onDismiss, children }: {
  runtimeName?: string
  open: boolean
  listId: string
  optionId: (index: number) => string
  items: Command[]
  blocked?: Command[]
  active: number
  status: string | null
  onActive: (index: number) => void
  onChoose: (command: Command) => void
  onDismiss: () => void
  children: ReactElement
}) {
  // A new list (the typed word changed) starts at its top, where the selection goes back to.
  const scroller = useRef<HTMLDivElement>(null)
  const shown = items.map(commandText).join('\n')
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0
  }, [shown])
  return (
    <PopoverPrimitive.Root open={open} onOpenChange={(next) => !next && onDismiss()}>
      <PopoverPrimitive.Anchor asChild>{children}</PopoverPrimitive.Anchor>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          role="presentation"
          side="top"
          align="start"
          sideOffset={8}
          collisionPadding={8}
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          // Clicking inside the input box (to move the caret) doesn't count as clicking outside.
          onInteractOutside={(event) => {
            if (event.target instanceof Element && event.target.closest('[data-chat-composer]')) event.preventDefault()
          }}
          className="@container z-50 flex max-h-[min(400px,var(--radix-popover-content-available-height))] w-(--radix-popover-trigger-width) min-w-0 flex-col overflow-hidden rounded-card border border-hairline-strong bg-surface-elevated text-ink shadow-floating outline-none"
        >
          {status ? (
            <p role="status" className="px-4 py-3 text-[13.5px] text-ink-700">
              {status}
            </p>
          ) : (
            <>
              {items.length > 0 && (
                <div ref={scroller} className="min-h-0 overflow-y-auto overscroll-contain">
                  <div id={listId} role="listbox" aria-label={text.menuLabel} className="p-[5px]">
                    {groupsOf(items).map(({ group, start, commands }) => {
                      const title = group === 'runtime' ? text.groups.runtime(runtimeName ?? text.cli) : text.groups[group]
                      return (
                        <div key={group} role="group" aria-label={title}>
                          <p aria-hidden="true" className="scroll-mt-[5px] px-[7px] pt-2 pb-[3px] text-[11.5px] leading-4 font-bold tracking-[0.04em] text-ink-500 uppercase">{title}</p>
                          {commands.map((command, offset) => (
                            <CommandRow
                              key={commandText(command)}
                              command={command}
                              id={optionId(start + offset)}
                              selected={start + offset === active}
                              onActive={() => onActive(start + offset)}
                              onChoose={() => onChoose(command)}
                            />
                          ))}
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}
              {/* Key hints on the left (or, when no command is selectable, that Enter sends the text as typed, also read out to screen
                  readers); the commands that can't be used now on the right. Under a list the footer is one line, so the list keeps its
                  rows: in a menu narrower than 640px (a phone) the key hints give way while commands are named there. */}
              <div
                data-command-footer
                className={cn(
                  'flex shrink-0 items-baseline justify-between gap-x-4 px-3 py-[5px] text-[11.5px] leading-[18px] text-ink-500',
                  items.length > 0 ? 'flex-nowrap border-t border-hairline whitespace-nowrap' : 'flex-wrap gap-y-0.5',
                )}
              >
                {items.length > 0 ? <span className={cn('shrink-0', blocked.length > 0 && '@max-[640px]:hidden')}>{text.keys}</span> : <span role="status">{text.unavailable.onlyBlocked}</span>}
                {blocked.length > 0 && <UnavailableLine blocked={blocked} runtimeName={runtimeName} />}
              </div>
            </>
          )}
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  )
}

// The runs of items that share a group, with the option index each run starts at.
function groupsOf(items: Command[]): { group: CommandGroup; start: number; commands: Command[] }[] {
  const out: { group: CommandGroup; start: number; commands: Command[] }[] = []
  items.forEach((command, index) => {
    const last = out[out.length - 1]
    if (last && last.group === command.group) last.commands.push(command)
    else out.push({ group: command.group, start: index, commands: [command] })
  })
  return out
}
