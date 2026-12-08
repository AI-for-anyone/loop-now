import { useSyncExternalStore, type ReactNode } from 'react'
import { Link } from 'react-router'
import {
  ChevronRightIcon,
  CpuIcon,
  DownloadIcon,
  FolderIcon,
  GlobeIcon,
  HandIcon,
  LanguagesIcon,
  MonitorSmartphoneIcon,
  PaletteIcon,
  ServerIcon,
  SquareTerminalIcon,
} from 'lucide-react'
import { serverVersionStore } from '@/api/client'
import { usePermissionSettings } from '@/api/permissions'
import { NavIcon, type NavIconName } from '@/components/NavIcon'
import { PageFrame, PageHeader } from '@/components/PageHeader'
import { t } from '@/i18n'
import { locale, localeNames } from '@/i18n/locale'
import { useTheme } from '@/theme/store'

const text = t.shell.phone.settings

interface Row {
  to: string
  label: string
  icon: ReactNode
  value?: string
}

const icon = (Icon: typeof CpuIcon) => <Icon aria-hidden="true" className="size-[17px]" strokeWidth={2} />
const navIcon = (name: NavIconName) => <NavIcon name={name} className="size-[17px] [stroke-width:1.9]" />

// The phone shell's Settings: grouped rows, one setting or page each, opening the tab that holds it (as a phone's own settings
// do). It also holds what the desktop keeps in the account menu: remote access, appearance and the platform pages.
export function PhoneSettingsList() {
  const version = useSyncExternalStore(serverVersionStore.subscribe, serverVersionStore.get)
  const permissions = usePermissionSettings()
  const { skin, mode, supportsDark } = useTheme()
  const appearance = supportsDark ? `${t.settings.appearance.skins[skin].name} · ${t.settings.appearance.modes[mode]}` : t.settings.appearance.skins[skin].name
  const groups: { title: string; rows: Row[] }[] = [
    {
      title: text.groups.devices,
      rows: [
        { to: '/settings/devices', label: t.settings.tabs.devices, icon: icon(MonitorSmartphoneIcon) },
        { to: '/settings/terminal', label: t.settings.tabs.terminal, icon: icon(SquareTerminalIcon) },
        { to: '/settings/browser', label: text.chrome, icon: icon(GlobeIcon) },
      ],
    },
    {
      title: text.groups.general,
      rows: [
        { to: '/settings/general#settings-language', label: text.language, icon: icon(LanguagesIcon), value: localeNames[locale] },
        { to: '/settings/general#settings-appearance', label: text.appearance, icon: icon(PaletteIcon), value: appearance },
        {
          to: '/settings/general#settings-permissions',
          label: text.permissions,
          icon: icon(HandIcon),
          value: permissions.data ? t.permissions.modes[permissions.data.defaultMode].name : undefined,
        },
        { to: '/import', label: text.importing, icon: icon(DownloadIcon) },
      ],
    },
    {
      title: text.groups.agents,
      rows: [
        { to: '/settings/runtimes', label: text.tools, icon: icon(CpuIcon) },
        { to: '/settings/workspace', label: t.settings.tabs.workspace, icon: icon(FolderIcon) },
      ],
    },
    {
      title: text.groups.platform,
      rows: [
        { to: '/plugins', label: t.shell.items.plugins, icon: navIcon('plugins') },
        { to: '/skills', label: t.shell.items.skills, icon: navIcon('skills') },
        { to: '/stats', label: t.shell.items.stats, icon: navIcon('stats') },
        { to: '/identities', label: t.shell.items.identities, icon: navIcon('identities') },
      ],
    },
    {
      title: text.groups.about,
      rows: [{ to: '/settings/server', label: text.server, icon: icon(ServerIcon), value: version ?? undefined }],
    },
  ]
  return (
    <PageFrame>
      <PageHeader crumbs={[{ label: t.shell.global }]} title={t.settings.title} />
      <div data-phone-settings className="min-h-0 flex-1 bg-surface-subtle px-3.5 pt-3 pb-8">
        {groups.map((group) => (
          <section key={group.title} aria-label={group.title} className="mb-4">
            <h2 className="mb-1.5 px-1 text-[12.5px] font-semibold tracking-[0.04em] text-ink-500 uppercase">{group.title}</h2>
            <ul className="overflow-hidden rounded-card border border-hairline bg-surface-elevated">
              {group.rows.map((row) => (
                <li key={row.to} className="border-b border-hairline last:border-0">
                  <Link
                    to={row.to}
                    className="flex min-h-[52px] min-w-0 items-center gap-3 px-3.5 py-1.5 text-ink no-underline outline-none active:bg-surface-hover focus-visible:shadow-focus"
                  >
                    <span aria-hidden="true" className="inline-flex size-8 shrink-0 items-center justify-center rounded-ticket bg-surface-control [box-shadow:inset_0_0_0_1px_var(--hairline)]">
                      {row.icon}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[15.5px] font-semibold">{row.label}</span>
                    {row.value && <span className="max-w-[45%] shrink-0 truncate text-[14px] text-ink-500">{row.value}</span>}
                    <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-ink-500" strokeWidth={2.4} />
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </PageFrame>
  )
}
