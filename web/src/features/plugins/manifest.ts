import type { Schemas } from '@/api/client'
import { t } from '@/i18n'
import { localizedText } from '@/lib/localized-text'

type Manifest = Schemas['PluginManifest']

// The row of small tags on a card: platform components, how many events it subscribes to, and how many permissions it asks for.
export function componentChips(manifest: Manifest): string[] {
  const c = manifest.components, chips = t.plugins.chips
  return [
    c.platform ? chips.platform : chips.noPlatform,
    ...c.channels.map((channel) => chips.channel(localizedText(channel.label))),
    c.channels.some((channel) => channel.manageIdentities) ? chips.manageIdentities : null,
    ...manifest.accounts.map((account) => chips.account(localizedText(account.label))),
    c.http ? chips.http : null,
    c.schedules.length ? chips.schedule : null,
    manifest.events.length ? chips.events(manifest.events.length) : null,
    manifest.permissions.length ? chips.permissions(manifest.permissions.length) : null,
  ].filter((chip): chip is string => chip !== null)
}
