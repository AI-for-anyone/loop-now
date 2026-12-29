import { useState, useSyncExternalStore, type ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { DropdownMenu } from 'radix-ui'
import { ListChecks, Puzzle, Settings, Smartphone, SquareTerminal, Sun } from 'lucide-react'
import { serverVersionStore } from '@/api/client'
import { useComputer, useRelayAccount } from '@/api/devices'
import { useTerminalAccess } from '@/api/terminal'
import { useContextInfo } from '@/api/queries'
import { NavIcon, type NavIconName } from '@/components/NavIcon'
import { mac } from '@/features/chat/composer-style'
import { accountIdentity, maskEmail } from '@/features/devices/account-identity'
import { ComputerMenuGroup } from '@/features/devices/ComputerMenuGroup'
import { hasOtherComputers, useRelayHostsContext } from '@/features/devices/relay-hosts-context'
import { useFirstRunMenu } from '@/features/onboarding/menu-state'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { useTheme } from '@/theme/store'
import { useConnectionStatus } from './connection-status'

const text = t.shell

const platformMenuEntries: readonly { to: string; key: string; icon: NavIconName; label: string }[] = [
  { to: '/plugins', key: 'plugins', icon: 'plugins', label: text.items.plugins },
  { to: '/skills', key: 'skills', icon: 'skills', label: text.items.skills },
  { to: '/stats', key: 'stats', icon: 'stats', label: text.items.stats },
  { to: '/identities', key: 'identities', icon: 'identities', label: text.items.identities },
]

function avatarInitial(name: string): string {
  const match = /[\p{L}\p{N}]/u.exec(name)
  return (match?.[0] ?? 'L').toUpperCase()
}

// A short state after a menu entry, with a dot: green when it is on or ready.
function Hint({ on, children }: { on: boolean; children: ReactNode }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 text-[12px] text-ink-500">
      <span aria-hidden="true" className={cn('size-[7px] rounded-full', on ? 'bg-green' : 'bg-ink-500/40')} />
      {children}
    </span>
  )
}

const menuItemClass = (active: boolean) =>
  cn(
    'flex h-[34px] w-full cursor-pointer items-center gap-2.5 rounded-ticket px-2.5 text-[14px] transition-colors outline-none select-none data-[highlighted]:bg-surface-hover data-[highlighted]:text-ink',
    active ? 'bg-surface-active font-semibold text-ink' : 'font-medium text-ink-700',
  )

// Bottom-left account row and upward-opening menu (replaces ScopeSwitcher + Settings gear).
// Shows the signed-in Loop Now account by name, else by email (masked on the row, which stays on screen; in full in the
// opened menu), else as "Loop Now account" (never its id); when not signed in, this computer's name and "Not signed in",
// paired with the live connection dot. Names and emails are shown isolated (<bdi>), as they may run right to left. Opens Overview
// (with the unread messages from outside: plugins, outside identities, the platform; a dot on the row says that there are some), Tasks
// and Terminal, Get started
// (while the first run is not done, with how far it got), Settings, AI coding tools, Chrome extension, Remote access, Appearance, Platform management
// (Plugin market, Skills library, Stats, External identities), and a connection + server version footer.
export function UserMenu({ onNavigate, outside = 0 }: { onNavigate?: () => void; outside?: number }) {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const connection = useConnectionStatus()
  const context = useContextInfo()
  const isLocal = context.data?.door === 'local'
  const computer = useComputer(isLocal)
  const relayAccount = useRelayAccount(isLocal)
  const { hosts, refresh } = useRelayHostsContext()
  const version = useSyncExternalStore(serverVersionStore.subscribe, serverVersionStore.get)
  const { skin, mode, supportsDark } = useTheme()
  const terminal = useTerminalAccess().data?.allowed === true
  const [open, setOpen] = useState(false)
  const firstRun = useFirstRunMenu(open, isLocal)
  const onboarding = t.onboarding.menu

  const selfHost = hosts.find((host) => host.self)
  const computerName = computer.data?.name || selfHost?.name || selfHost?.hostname || t.devices.switcher.thisComputer
  const signedIn = isLocal && relayAccount.data?.signedIn === true
  const account = accountIdentity(signedIn ? relayAccount.data : null)
  const accountFallback = t.devices.account.title
  // The row stays on screen, so a bare email is masked there; the opened menu shows it in full.
  const primaryName = signedIn
    ? (account.name ?? (account.email ? maskEmail(account.email) : accountFallback))
    : computerName
  const headerName = signedIn ? (account.name ?? account.email ?? accountFallback) : computerName
  // With more than one computer on the account the row says which one this is; the dot on the picture shows the connection.
  const several = hasOtherComputers(hosts)
  const secondaryLine = signedIn
    ? several && connection.state === 'connected'
      ? computerName
      : text.userMenu.signedInLine(connection.state === 'connected', connection.style.label)
    : isLocal
      ? text.userMenu.notSignedIn
      : connection.style.label
  const headerSubline = signedIn
    ? account.name && account.email
      ? account.email
      : text.userMenu.signedInHeader
    : isLocal
      ? text.userMenu.notSignedIn
      : connection.style.label

  const initial = avatarInitial(headerName)
  const appearanceHint = supportsDark ? t.settings.appearance.modes[mode] : t.settings.appearance.skins[skin].name
  const formattedVersion = version ? (version.startsWith('v') ? version : `v${version}`) : null
  const connectionSummary =
    connection.state === 'connected'
      ? isLocal
        ? text.userMenu.connectedLocal
        : `${connection.style.label} · ${connection.host}`
      : connection.style.label
  const footerLine = formattedVersion ? `${connectionSummary} · ${formattedVersion}` : connectionSummary

  const firstSegment = pathname.split('/').filter(Boolean)[0] ?? null
  const go = (to: string) => {
    onNavigate?.()
    void navigate(to)
  }

  return (
    <DropdownMenu.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) refresh()
      }}
    >
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          aria-label={[text.userMenu.trigger(primaryName), outside > 0 && t.leftSide.outside(outside)].filter(Boolean).join(' · ')}
          className="group flex h-14 w-full min-w-0 cursor-pointer items-center gap-3 px-4 text-left transition-colors outline-none hover:bg-sidebar-hover focus-visible:shadow-focus data-[state=open]:bg-sidebar-hover"
        >
          <span
            aria-hidden="true"
            className="relative inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-sidebar-raised text-[13px] leading-5 font-semibold text-sidebar-fg [[data-skin=plate]_&]:bg-riso-blue [[data-skin=plate]_&]:text-white [[data-skin=plate]_&]:ring-1 [[data-skin=plate]_&]:ring-ink"
          >
            {initial}
            <span
              className={cn(
                'absolute -right-0.5 -bottom-0.5 size-[9px] rounded-full border-2 border-sidebar-bg',
                connection.style.dot,
              )}
            />
          </span>
          <span className="flex min-w-0 flex-1 flex-col leading-tight">
            <span title={primaryName} className="min-w-0 truncate text-[13px] leading-5 font-medium text-sidebar-fg">
              <bdi>{primaryName}</bdi>
            </span>
            <span title={secondaryLine} className="min-w-0 truncate text-[12px] leading-4 text-sidebar-group">
              {secondaryLine}
            </span>
          </span>
          {outside > 0 && <span aria-hidden="true" data-outside-dot title={t.leftSide.outside(outside)} className="size-2 shrink-0 rounded-full bg-fresh-text" />}
          <NavIcon name="updown" className="size-4 shrink-0 text-sidebar-group [stroke-width:1.75]" />
        </button>
      </DropdownMenu.Trigger>

      <DropdownMenu.Portal>
        <DropdownMenu.Content
          side="top"
          align="start"
          sideOffset={8}
          collisionPadding={8}
          className="riso-scrollbar z-[60] max-h-(--radix-dropdown-menu-content-available-height) w-[min(280px,calc(100vw-24px))] overflow-y-auto overscroll-contain rounded-panel border border-hairline-strong bg-surface-elevated p-1.5 text-ink shadow-floating outline-none"
        >
          {/* Account header */}
          <div className="mb-1 flex items-center gap-2.5 border-b border-hairline px-2.5 pt-2 pb-3">
            <span
              aria-hidden="true"
              className="inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-[#0066DB] to-[#7C3AED] text-[14px] font-bold text-white [[data-skin=plate]_&]:bg-riso-blue [[data-skin=plate]_&]:bg-none [[data-skin=plate]_&]:ring-1 [[data-skin=plate]_&]:ring-ink"
            >
              {initial}
            </span>
            <div className="min-w-0 flex-1 leading-tight">
              <p title={headerName} className="truncate text-[14.5px] font-semibold text-ink">
                <bdi>{headerName}</bdi>
              </p>
              <p title={headerSubline} className="mt-0.5 truncate text-[12px] text-ink-500">
                <bdi>{headerSubline}</bdi>
              </p>
            </div>
          </div>

          <ComputerMenuGroup />

          <DropdownMenu.Item onSelect={() => go('/')} className={menuItemClass(pathname === '/')}>
            <NavIcon name="overview" className="size-4 text-ink-500 [stroke-width:1.9]" />
            <span className="min-w-0 flex-1 truncate">{text.items.overview}</span>
            {outside > 0 && (
              <span className="inline-flex shrink-0 items-center gap-1.5 text-[12px] text-fresh-text tabular-nums">
                <span aria-hidden="true" className="size-2 rounded-full bg-current" />
                <span aria-hidden="true">{outside}</span>
                <span className="sr-only">{t.leftSide.outside(outside)}</span>
              </span>
            )}
          </DropdownMenu.Item>
          <DropdownMenu.Item onSelect={() => go('/tasks')} className={menuItemClass(pathname === '/tasks')}>
            <NavIcon name="tasks" className="size-4 text-ink-500 [stroke-width:1.9]" />
            <span className="min-w-0 flex-1 truncate">{text.items.tasks}</span>
          </DropdownMenu.Item>
          {/* Only when this console may use the terminal (the switch on, and at the remote door a device allowed to). */}
          {terminal && (
            <DropdownMenu.Item onSelect={() => go('/terminal')} className={menuItemClass(firstSegment === 'terminal')}>
              <NavIcon name="terminal" className="size-4 text-ink-500 [stroke-width:1.9]" />
              <span className="min-w-0 flex-1 truncate">{text.items.terminal}</span>
            </DropdownMenu.Item>
          )}
          <DropdownMenu.Separator className="my-1.5 h-px bg-hairline" />

          {firstRun.start && (
            <>
              <DropdownMenu.Item onSelect={() => go('/start')} className={cn(menuItemClass(pathname === '/start'), 'h-auto flex-wrap gap-y-1.5 bg-tint-blue py-2 data-[highlighted]:bg-tint-blue')}>
                <ListChecks aria-hidden="true" className="size-4 shrink-0 text-riso-blue" strokeWidth={2} />
                <span className="min-w-0 flex-1 truncate font-semibold text-ink">{onboarding.start}</span>
                <span className="shrink-0 text-[12px] font-medium text-riso-blue">{onboarding.startLeft(firstRun.start.left)}</span>
                <span aria-hidden="true" className="ml-[26px] flex basis-full gap-1">
                  {firstRun.start.steps.map((done, index) => (
                    <span key={index} className={cn('h-1 flex-1 rounded-full', done ? 'bg-riso-blue' : 'bg-riso-blue/20')} />
                  ))}
                </span>
              </DropdownMenu.Item>
              <DropdownMenu.Separator className="my-1.5 h-px bg-hairline" />
            </>
          )}

          <DropdownMenu.Item onSelect={() => go('/settings')} className={menuItemClass(pathname === '/settings')}>
            <Settings aria-hidden="true" className="size-4 shrink-0 text-ink-500" strokeWidth={1.8} />
            <span className="min-w-0 flex-1 truncate">{text.userMenu.settings}</span>
            <kbd className="shrink-0 font-sans text-[11.5px] text-ink-500">{text.settingsShortcut(mac)}</kbd>
          </DropdownMenu.Item>

          <DropdownMenu.Item onSelect={() => go('/settings/runtimes')} className={menuItemClass(pathname === '/settings/runtimes')}>
            <SquareTerminal aria-hidden="true" className="size-4 shrink-0 text-ink-500" strokeWidth={1.8} />
            <span className="min-w-0 flex-1 truncate">{onboarding.tools}</span>
            {firstRun.tools !== undefined && <Hint on={firstRun.tools !== null}>{firstRun.tools ? onboarding.toolsReady(firstRun.tools) : onboarding.toolsNone}</Hint>}
          </DropdownMenu.Item>

          <DropdownMenu.Item onSelect={() => go('/settings/browser')} className={menuItemClass(pathname === '/settings/browser')}>
            <Puzzle aria-hidden="true" className="size-4 shrink-0 text-ink-500" strokeWidth={1.8} />
            <span className="min-w-0 flex-1 truncate">{onboarding.chrome}</span>
            {firstRun.chrome !== undefined && <Hint on={firstRun.chrome}>{firstRun.chrome ? onboarding.chromeOn : onboarding.chromeOff}</Hint>}
          </DropdownMenu.Item>

          <DropdownMenu.Item onSelect={() => go('/settings/devices')} className={menuItemClass(pathname === '/settings/devices')}>
            <Smartphone aria-hidden="true" className="size-4 shrink-0 text-ink-500" strokeWidth={1.8} />
            <span className="min-w-0 flex-1 truncate">{t.devices.title}</span>
            {firstRun.remote !== undefined && <Hint on={firstRun.remote}>{firstRun.remote ? onboarding.remoteOn : onboarding.remoteOff}</Hint>}
          </DropdownMenu.Item>

          <DropdownMenu.Item onSelect={() => go('/settings#settings-appearance')} className={menuItemClass(false)}>
            <Sun aria-hidden="true" className="size-4 shrink-0 text-ink-500" strokeWidth={1.8} />
            <span className="min-w-0 flex-1 truncate">{t.settings.appearance.title}</span>
            <span className="shrink-0 text-[12px] text-ink-500">{appearanceHint}</span>
          </DropdownMenu.Item>

          <DropdownMenu.Separator className="my-1.5 h-px bg-hairline" />

          <DropdownMenu.Group>
            <DropdownMenu.Label className="px-2.5 pt-1 pb-1 text-[11.5px] font-semibold tracking-[0.06em] text-ink-500 uppercase">
              {text.groups.platform}
            </DropdownMenu.Label>
            {platformMenuEntries.map((entry) => (
              <DropdownMenu.Item key={entry.key} onSelect={() => go(entry.to)} className={menuItemClass(firstSegment === entry.key)}>
                <NavIcon name={entry.icon} className="size-4 text-ink-500 [stroke-width:1.9]" />
                <span className="min-w-0 flex-1 truncate">{entry.label}</span>
              </DropdownMenu.Item>
            ))}
          </DropdownMenu.Group>

          <DropdownMenu.Separator className="my-1.5 h-px bg-hairline" />

          {/* Connection + version footer */}
          <div className="flex items-center gap-2 px-2.5 py-1.5 text-[12px] text-ink-500">
            <span aria-hidden="true" className={cn('size-[7px] shrink-0 rounded-full', connection.style.dot)} />
            <span title={footerLine} className="min-w-0 truncate">
              {footerLine}
            </span>
          </div>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
