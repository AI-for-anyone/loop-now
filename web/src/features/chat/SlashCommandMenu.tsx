import type { ReactElement } from 'react'
import { Popover as PopoverPrimitive } from 'radix-ui'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { commandDescription, commandText, type Command, type CommandGroup } from './slash-commands'

const text = t.chat.commands

// The start of a row: the command as it is written (/<name> or $<name>), then what it takes after it, in a lighter tone.
function CommandHead({ command }: { command: Command }) {
  return (
    <>
      <code className="min-w-0 font-mono text-[13px] font-semibold [overflow-wrap:anywhere]">{commandText(command)}</code>
      {command.argumentHint && <span data-command-hint className="min-w-0 font-mono text-[12px] text-ink-500 [overflow-wrap:anywhere]">{command.argumentHint}</span>}
    </>
  )
}

// Where a command comes from, in a small label: Loop Now's own white on navy, the CLI's on light paper; none when the CLI doesn't say.
function OriginLabel({ command, muted = false }: { command: Command; muted?: boolean }) {
  if (!command.origin) return null
  return (
    <span className={cn('px-2 text-[11px] leading-[18px]', muted
      ? 'rounded-full bg-surface-active font-semibold text-ink-700'
      : command.origin === 'loop_now' ? 'rounded-full bg-cta-bg font-semibold text-cta-fg' : 'rounded-stamp border border-hairline bg-surface-subtle font-medium text-ink-700')}>
      {text.origins[command.origin]}
    </span>
  )
}

// The command menu above the input box, in three groups, each under its header: Loop Now's own commands, the commands of the Agent's CLI
// (named by runtimeName), and its Skills. It is anchored to the input box's outer frame and pops upward; focus always stays in the
// input box (up/down, Enter, Tab and Esc are handled by the input box).
// The menu is a small sheet of paper (light paper fill, navy border, riso blue shadow), and the selected item is yellow.
// Each row has the command as written, what it takes (its argument hint), a label saying where it comes from, and its description
// (the CLI's own text, shown as plain text). items are already in group order (see matchCommands); option indexes run across groups.
// status: a one-line explanation while loading, when loading failed, when there's no list yet, or when nothing matches; when present,
// no commands are listed.
// blocked: Loop Now commands that match but can't be used right now (runtime doesn't support it, no session yet, session file
// missing), grayed out below with the reason, not selectable. runtimeName: the runtime the command list is for, naming the CLI's group
// and the reason a command is unsupported.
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
          className="z-50 flex max-h-[min(360px,var(--radix-popover-content-available-height))] w-(--radix-popover-trigger-width) min-w-0 flex-col overflow-hidden rounded-card border border-hairline-strong bg-surface-elevated text-ink shadow-floating outline-none"
        >
          {status ? (
            <p role="status" className="px-4 py-3 text-[13.5px] text-ink-700">
              {status}
            </p>
          ) : (
            <>
              <div className="min-h-0 overflow-y-auto">
              {items.length > 0 && <div id={listId} role="listbox" aria-label={text.menuLabel} className="p-1.5">
                {groupsOf(items).map(({ group, start, commands }) => {
                  const title = group === 'runtime' ? text.groups.runtime(runtimeName ?? text.cli) : text.groups[group]
                  return (
                    <div key={group} role="group" aria-label={title} className={cn(start > 0 && 'mt-1 border-t border-hairline pt-1')}>
                      <p aria-hidden="true" className="px-2.5 pt-1 pb-0.5 text-[11px] leading-[18px] font-semibold text-ink-500">{title}</p>
                      {commands.map((command, offset) => {
                        const index = start + offset
                        return (
                          <div
                            key={commandText(command)}
                            id={optionId(index)}
                            role="option"
                            aria-selected={index === active}
                            onMouseDown={(event) => event.preventDefault()}
                            onMouseEnter={() => onActive(index)}
                            onClick={() => onChoose(command)}
                            className="grid min-w-0 cursor-pointer gap-0.5 rounded-ticket px-2.5 py-2 aria-selected:bg-surface-active"
                          >
                            <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                              <CommandHead command={command} />
                              <OriginLabel command={command} />
                            </span>
                            {commandDescription(command) && <span className="line-clamp-2 text-[12.5px] leading-snug text-ink-700 [overflow-wrap:anywhere]">{commandDescription(command)}</span>}
                          </div>
                        )
                      })}
                    </div>
                  )
                })}
              </div>}
              {blocked.length > 0 && (
                // Clicking a grayed-out command does nothing, and focus stays in the input box.
                <div role="group" aria-label={text.unavailable.title} onMouseDown={(event) => event.preventDefault()} className={cn('px-1.5 pt-1.5 pb-1', items.length > 0 && 'border-t border-hairline')}>
                  <p aria-hidden="true" className="px-2.5 text-[11px] leading-[18px] font-semibold text-ink-500">{text.unavailable.title}</p>
                  <ul>
                    {blocked.map((command) => (
                      <li key={commandText(command)} className="grid min-w-0 gap-0.5 px-2.5 py-1.5 text-ink-500">
                        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                          <CommandHead command={command} />
                          <OriginLabel command={command} muted />
                        </span>
                        {command.unavailableReason && (
                          <span className="text-[12.5px] leading-snug [overflow-wrap:anywhere]">
                            {command.unavailableReason === 'runtime_unsupported' && runtimeName ? text.unavailable.runtimeUnsupported(runtimeName) : text.unavailable.reasons[command.unavailableReason]}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              </div>
              {/* When no command is selectable (all matches are unusable), the footer instead says Enter will send the text as typed;
                  this sentence is also read out to screen readers. */}
              {items.length > 0 ? (
                <p className="border-t border-hairline px-3 py-1.5 text-[11.5px] text-ink-500">{text.keys}</p>
              ) : (
                <p role="status" className="border-t border-hairline px-3 py-1.5 text-[11.5px] text-ink-500">{text.unavailable.onlyBlocked}</p>
              )}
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
