import { useState } from 'react'
import { Popover as PopoverPrimitive } from 'radix-ui'
import { CheckIcon, ChevronDownIcon, ExternalLinkIcon, MonitorIcon } from 'lucide-react'
import type { Schemas } from '@/api/client'
import { inMobileApp } from '@/features/mobile/mobile-app'
import { t } from '@/i18n'
import { narrowQuery, useMediaQuery } from '@/lib/use-media-query'
import { cn } from '@/lib/utils'
import { useRelayHostsContext } from './relay-hosts-context'
import { isAllowedRelaySignInUrl } from './relayWindow'

function hostDisplayName(host: Schemas['RelayHost']): string {
  return host.name?.trim() || host.hostname
}

// Console header switcher for the Loop Now account's computers.
// Hidden while signed out or when there are no other computers on the account.
// Online computers link to https://loop-now.app/open/{id} in a new tab (which Electron's desktop shell hands off to the system browser);
// offline computers stay visible with an offline indicator and cannot be opened.
export function ComputerSwitcher({
  placement,
  tone = 'page',
  className,
}: {
  placement?: 'desktop' | 'mobile'
  tone?: 'page' | 'sidebar'
  className?: string
}) {
  const copy = t.devices.switcher
  const narrow = useMediaQuery(narrowQuery)
  const embedded = inMobileApp()
  const { hosts, refresh } = useRelayHostsContext()
  const [open, setOpen] = useState(false)

  // Inside the Loop Now mobile app WebView, the native app bar owns switching computers.
  if (embedded) return null
  if (placement === 'desktop' && narrow) return null
  if (placement === 'mobile' && !narrow) return null

  const others = hosts.filter((host) => !host.self)
  if (others.length === 0) return null

  const selfHost = hosts.find((host) => host.self) ?? null
  const currentName = selfHost ? hostDisplayName(selfHost) : copy.thisComputer

  const handleOpenChange = (next: boolean) => {
    setOpen(next)
    if (next) refresh()
  }

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={handleOpenChange}>
      <PopoverPrimitive.Trigger
        type="button"
        data-computer-switcher
        aria-label={copy.triggerLabel(currentName)}
        title={currentName}
        className={cn(
          'window-no-drag inline-flex h-8 min-w-0 cursor-pointer items-center gap-1.5 rounded-ticket border text-[13.5px] font-medium transition-colors outline-none focus-visible:shadow-focus',
          tone === 'sidebar'
            ? 'max-w-[160px] border-sidebar-border bg-sidebar-control-bg px-2 text-sidebar-control-fg hover:bg-sidebar-hover aria-expanded:bg-sidebar-hover'
            : 'max-w-[200px] border-hairline bg-surface-control px-2.5 text-ink hover:border-hairline-strong hover:bg-surface-hover aria-expanded:bg-surface-active',
          className,
        )}
      >
        <MonitorIcon
          aria-hidden="true"
          className={cn('size-3.5 shrink-0', tone === 'sidebar' ? 'text-sidebar-muted' : 'text-ink-500')}
          strokeWidth={1.9}
        />
        <span className="min-w-0 truncate">{currentName}</span>
        <ChevronDownIcon
          aria-hidden="true"
          className={cn('size-3.5 shrink-0', tone === 'sidebar' ? 'text-sidebar-muted' : 'text-ink-500')}
          strokeWidth={2}
        />
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          side="bottom"
          align="end"
          sideOffset={8}
          collisionPadding={12}
          aria-label={copy.listLabel}
          className="z-50 flex w-[min(300px,calc(100vw-24px))] flex-col gap-1 rounded-card border border-hairline-strong bg-surface-elevated p-2 text-ink shadow-floating outline-none"
        >
          <div className="px-2.5 pt-1 pb-0.5 text-[12px] font-semibold text-ink-500">{copy.title}</div>
          <div
            data-current-computer
            className="flex min-h-[36px] items-center gap-2 rounded-ticket bg-surface-active/60 px-2.5 py-1.5 text-[14px] font-semibold text-ink"
          >
            <CheckIcon aria-hidden="true" className="size-3.5 shrink-0 text-ink" strokeWidth={2.5} />
            <span title={currentName} className="min-w-0 flex-1 truncate">
              {currentName}
            </span>
            <span className="shrink-0 text-[12px] font-medium text-ink-500">{copy.thisComputer}</span>
          </div>
          <span aria-hidden="true" className="mx-1.5 my-0.5 border-t border-hairline" />
          <ul aria-label={copy.listLabel} className="flex max-h-[min(280px,50vh)] flex-col gap-0.5 overflow-y-auto">
            {others.map((host) => {
              const label = hostDisplayName(host)
              const openHref = host.online && isAllowedRelaySignInUrl(host.openUrl) ? host.openUrl : null
              return (
                <li key={host.id}>
                  {openHref ? (
                    <a
                      href={openHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => setOpen(false)}
                      className="flex min-h-[38px] items-center gap-2.5 rounded-ticket px-2.5 py-1.5 text-[14px] text-ink no-underline transition-colors outline-none hover:bg-surface-hover focus-visible:shadow-focus"
                    >
                      <span aria-hidden="true" data-online="true" className="size-2 shrink-0 rounded-full bg-green" />
                      <span title={label} className="min-w-0 flex-1 truncate font-medium">
                        {label}
                      </span>
                      <span className="shrink-0 text-[12.5px] font-medium text-green-text">{copy.online}</span>
                      <ExternalLinkIcon aria-hidden="true" className="size-3.5 shrink-0 text-ink-500" />
                    </a>
                  ) : (
                    <div
                      aria-disabled="true"
                      className="flex min-h-[38px] cursor-default items-center gap-2.5 rounded-ticket px-2.5 py-1.5 text-[14px] text-ink-500 opacity-75"
                    >
                      <span aria-hidden="true" data-online="false" className="size-2 shrink-0 rounded-full bg-ink-500/40" />
                      <span className="min-w-0 flex-1">
                        <span title={label} className="block truncate font-medium">
                          {label}
                        </span>
                        {host.lastSeenAt && (
                          <span className="block truncate font-mono text-[12px] text-ink-500">
                            {copy.lastSeen(host.lastSeenAt)}
                          </span>
                        )}
                      </span>
                      <span className="shrink-0 text-[12.5px]">{copy.offline}</span>
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  )
}
