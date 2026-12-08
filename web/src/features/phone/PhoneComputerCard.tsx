import { useState } from 'react'
import { Link } from 'react-router'
import { ChevronDownIcon, MonitorIcon, RefreshCwIcon, SettingsIcon, SmartphoneIcon } from 'lucide-react'
import { useComputer } from '@/api/devices'
import { useContextInfo } from '@/api/queries'
import { useConnectionStatus } from '@/app/connection-status'
import type { Schemas } from '@/api/client'
import { useRelayHostsContext } from '@/features/devices/relay-hosts-context'
import { isAllowedRelaySignInUrl } from '@/features/devices/relayWindow'
import { appActionsAvailable, postToApp } from '@/features/mobile/app-bridge'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { BottomSheet } from './BottomSheet'

const text = t.shell.phone.computer

const hostName = (host: Schemas['RelayHost']) => host.name?.trim() || host.hostname

// The computer this console runs on, at the top of the phone drawer. Tapping it lists the account's computers: another one
// opens through the relay (the phone app switches to it in place), and in the app its own actions sit here too.
export function PhoneComputerCard({ onNavigate }: { onNavigate?: () => void }) {
  const [open, setOpen] = useState(false)
  const context = useContextInfo()
  const isLocal = context.data?.door === 'local'
  const computer = useComputer(isLocal)
  const connection = useConnectionStatus()
  const { hosts, refresh } = useRelayHostsContext()
  const self = hosts.find((host) => host.self)
  const name = computer.data?.name || (self ? hostName(self) : null) || t.devices.switcher.thisComputer
  const others = hosts.filter((host) => !host.self)
  const appActions = appActionsAvailable()
  const line = `${isLocal ? text.local : text.remote} · ${connection.style.label}`
  const act = (message: Parameters<typeof postToApp>[0]) => {
    setOpen(false)
    onNavigate?.()
    postToApp(message)
  }

  return (
    <>
      <button
        type="button"
        data-phone-computer
        aria-label={text.open(name)}
        onClick={() => {
          refresh()
          setOpen(true)
        }}
        className="flex h-[52px] w-full min-w-0 cursor-pointer items-center gap-3 rounded-card border border-sidebar-border bg-sidebar-control-bg px-3 text-left text-sidebar-fg outline-none transition-colors active:bg-sidebar-hover focus-visible:shadow-focus"
      >
        <span aria-hidden="true" className="relative inline-flex size-8 shrink-0 items-center justify-center rounded-ticket bg-sidebar-hover">
          <MonitorIcon className="size-[18px]" strokeWidth={2} />
          <span className={cn('absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-sidebar-control-bg', connection.style.dot)} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[15.5px] leading-5 font-semibold">
            <bdi>{name}</bdi>
          </span>
          <span className="truncate text-[12px] leading-4 text-sidebar-muted">{line}</span>
        </span>
        <ChevronDownIcon aria-hidden="true" className="size-4 shrink-0 text-sidebar-muted" strokeWidth={2.4} />
      </button>
      <BottomSheet open={open} onOpenChange={setOpen} title={text.title} showTitle>
        <ul aria-label={text.title} className="flex flex-col gap-0.5">
          <li
            data-current-computer
            className="flex min-h-[54px] items-center gap-3 rounded-ticket bg-surface-active px-3"
          >
            <span aria-hidden="true" className={cn('size-2.5 shrink-0 rounded-full', connection.style.dot)} />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-[15.5px] font-semibold">
                <bdi>{name}</bdi>
              </span>
              {self && <span className="truncate text-[12px] text-ink-500">{self.hostname}</span>}
            </span>
            <span className="shrink-0 text-[13px] font-semibold text-cta-bg">{text.current}</span>
          </li>
          {others.map((host) => {
            const href = host.online && isAllowedRelaySignInUrl(host.openUrl) ? host.openUrl : null
            const body = (
              <>
                <span aria-hidden="true" className={cn('size-2.5 shrink-0 rounded-full', host.online ? 'bg-green' : 'bg-ink-500/45')} />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className={cn('truncate text-[15.5px] font-semibold', !host.online && 'text-ink-500')}>
                    <bdi>{hostName(host)}</bdi>
                  </span>
                  <span className="truncate text-[12px] text-ink-500">
                    {host.online ? host.hostname : host.lastSeenAt ? `${text.offline} · ${t.devices.switcher.lastSeen(host.lastSeenAt)}` : text.offline}
                  </span>
                </span>
                {host.online && <span className="shrink-0 text-[12.5px] font-semibold text-green-text">{text.online}</span>}
              </>
            )
            return (
              <li key={host.id}>
                {href ? (
                  <a
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => setOpen(false)}
                    className="flex min-h-[54px] items-center gap-3 rounded-ticket px-3 text-ink no-underline outline-none active:bg-surface-hover focus-visible:shadow-focus"
                  >
                    {body}
                  </a>
                ) : (
                  <div aria-disabled="true" className="flex min-h-[54px] items-center gap-3 rounded-ticket px-3">
                    {body}
                  </div>
                )}
              </li>
            )
          })}
        </ul>
        {others.length === 0 && !appActions && (
          <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 px-1 text-[13.5px] text-ink-700">
            {text.signInHint}
            {isLocal && (
              <Link
                to="/settings/devices"
                onClick={() => {
                  setOpen(false)
                  onNavigate?.()
                }}
                className="font-semibold text-cta-bg underline-offset-4 hover:underline"
              >
                {text.signIn}
              </Link>
            )}
          </p>
        )}
        {appActions && (
          <div data-app-actions className="mt-3 grid grid-cols-3 gap-2 border-t border-hairline pt-3">
            {[
              { icon: SmartphoneIcon, label: text.allComputers, message: { type: 'show-computers' } as const },
              { icon: RefreshCwIcon, label: text.reload, message: { type: 'reload' } as const },
              { icon: SettingsIcon, label: text.appSettings, message: { type: 'open-settings' } as const },
            ].map(({ icon: Icon, label, message }) => (
              <button
                key={message.type}
                type="button"
                onClick={() => act(message)}
                className="inline-flex h-11 cursor-pointer items-center justify-center gap-1.5 rounded-ticket border border-hairline-strong bg-surface-control px-2 text-[13.5px] font-semibold text-ink outline-none active:bg-surface-active focus-visible:shadow-focus"
              >
                <Icon aria-hidden="true" className="size-4 shrink-0" strokeWidth={2.2} />
                <span className="truncate">{label}</span>
              </button>
            ))}
          </div>
        )}
      </BottomSheet>
    </>
  )
}
