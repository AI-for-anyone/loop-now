import { DropdownMenu } from 'radix-ui'
import { CheckIcon, ExternalLinkIcon } from 'lucide-react'
import type { Schemas } from '@/api/client'
import { inMobileApp } from '@/features/mobile/mobile-app'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { useRelayHostsContext } from './relay-hosts-context'
import { isAllowedRelaySignInUrl } from './relayWindow'

const copy = t.devices.switcher
const rowClass = 'flex min-h-[34px] w-full items-center gap-2.5 rounded-ticket px-2.5 text-[14px] no-underline outline-none select-none'
const markClass = 'grid size-4 shrink-0 place-items-center'

const nameOf = (host: Schemas['RelayHost']) => host.name?.trim() || host.hostname

// The account's computers in the menu at the bottom left: this one, and the others, which open in a new tab (the desktop app hands it to
// the browser) while they are online. Not there without another computer, nor in the mobile app, whose own bar switches computers.
export function ComputerMenuGroup() {
  const { hosts } = useRelayHostsContext()
  const others = hosts.filter((host) => !host.self)
  if (others.length === 0 || inMobileApp()) return null
  const self = hosts.find((host) => host.self)
  return (
    <>
      <DropdownMenu.Group data-computers aria-label={copy.listLabel}>
        <DropdownMenu.Label className="px-2.5 pt-1 pb-1 text-[11.5px] font-semibold text-ink-500">{copy.title}</DropdownMenu.Label>
        <div data-current-computer className={cn(rowClass, 'font-semibold text-ink')}>
          <span aria-hidden="true" className={markClass}>
            <CheckIcon className="size-3.5" strokeWidth={2.5} />
          </span>
          <span className="min-w-0 flex-1 truncate">{self ? nameOf(self) : copy.thisComputer}</span>
          {self && <span className="shrink-0 text-[12px] font-normal text-ink-500">{copy.thisComputer}</span>}
        </div>
        {others.map((host) => {
          const href = host.online && isAllowedRelaySignInUrl(host.openUrl) ? host.openUrl : null
          const name = <span className="min-w-0 flex-1 truncate">{nameOf(host)}</span>
          const dot = (
            <span aria-hidden="true" className={markClass}>
              <span data-online={host.online} className={cn('size-[7px] rounded-full', host.online ? 'bg-green' : 'bg-ink-500/40')} />
            </span>
          )
          return href ? (
            <DropdownMenu.Item key={host.id} asChild title={nameOf(host)} className={cn(rowClass, 'cursor-pointer font-medium text-ink-700 data-[highlighted]:bg-surface-hover data-[highlighted]:text-ink')}>
              <a href={href} target="_blank" rel="noopener noreferrer">
                {dot}
                {name}
                <span className="sr-only">{copy.online}</span>
                <ExternalLinkIcon aria-hidden="true" className="size-3.5 shrink-0 text-ink-500" />
              </a>
            </DropdownMenu.Item>
          ) : (
            <DropdownMenu.Item
              key={host.id}
              disabled
              title={[nameOf(host), host.lastSeenAt && copy.lastSeen(host.lastSeenAt)].filter(Boolean).join(' · ')}
              className={cn(rowClass, 'cursor-default text-ink-500')}
            >
              {dot}
              {name}
              <span className="shrink-0 text-[12px]">{copy.offline}</span>
            </DropdownMenu.Item>
          )
        })}
      </DropdownMenu.Group>
      <DropdownMenu.Separator className="my-1.5 h-px bg-hairline" />
    </>
  )
}
