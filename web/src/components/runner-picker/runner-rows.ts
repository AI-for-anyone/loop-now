import type { Schemas } from '@/api/client'

type Provider = Schemas['ModelProvider']
type Model = Schemas['Model']

// The rows of the picker's model list. A runtime with one model provider lists its models directly; a runtime with several (Pi) puts a
// provider row above each provider's models, and a provider shows its models only when expanded or when a search finds some of them.
export type Row =
  // matched: while searching, how many of the provider's models the search found.
  | { kind: 'provider'; key: string; provider: Provider; expanded: boolean; matched: number | null }
  | { kind: 'model'; key: string; provider: Provider; model: Model; grouped: boolean; section: Section }

// Where a list has both names that follow the newest version (Model.followsLatest) and versions that stay as they are, its models are drawn
// in these two groups, each under a heading; null in every other list. A heading is not a row: the keyboard moves from model to model.
export type Section = 'latest' | 'version' | null

export const providerKey = (providerId: string) => `p:${providerId}`
export const modelKey = (providerId: string, modelId: string) => `m:${providerId}/${modelId}`

const words = (query: string) => query.trim().toLowerCase().split(/\s+/).filter(Boolean)
const haystack = (provider: Provider, model?: Model) => [provider.id, provider.name ?? '', model?.name ?? '', model?.id ?? ''].join(' ').toLowerCase()
const matches = (terms: string[], text: string) => terms.every((term) => text.includes(term))

// Whether a list is drawn in the two groups: it has names that follow the newest version, and versions.
export const inSections = (models: readonly Model[]) => models.some((model) => model.followsLatest) && models.some((model) => !model.followsLatest)

// A name that follows the newest version, without the "(latest)" its group's heading already says: Claude Opus.
export const followingName = (model: Model) => model.name.replace(/\s*\(latest\)$/i, '')

// The version such a name stands for now, without the words the name already says: 5.6. Null when it is not known.
export function versionNow(model: Model): string | null {
  const now = model.followsLatest?.now
  if (!now) return null
  const name = `${followingName(model)} `
  return now.name.startsWith(name) ? now.name.slice(name.length) : now.name
}

export interface RowsInput {
  providers: readonly Provider[]
  // Each provider's models; undefined while they are being read.
  models: ReadonlyMap<string, readonly Model[] | undefined>
  expanded: ReadonlySet<string>
  grouped: boolean
  query: string
  // At most this many model rows; the rest are counted in hidden.
  limit: number
}

export function buildRows({ providers, models, expanded, grouped, query, limit }: RowsInput): { rows: Row[]; hidden: number } {
  const terms = words(query)
  const rows: Row[] = []
  let shown = 0, hidden = 0
  for (const provider of providers) {
    const list = models.get(provider.id)
    const open = terms.length > 0 || expanded.has(provider.id)
    // Told from the whole list, so a search that leaves one group keeps that group's heading.
    const sections = !grouped && inSections(list ?? [])
    const found = terms.length === 0 ? (list ?? []) : (list ?? []).filter((model) => matches(terms, haystack(provider, model)))
    if (grouped) {
      const show = terms.length === 0 || found.length > 0 || (list === undefined && matches(terms, haystack(provider)))
      if (!show) continue
      rows.push({ kind: 'provider', key: providerKey(provider.id), provider, expanded: open, matched: terms.length > 0 ? found.length : null })
      if (!open) continue
    }
    for (const model of found) {
      if (shown >= limit) {
        hidden += 1
        continue
      }
      shown += 1
      rows.push({ kind: 'model', key: modelKey(provider.id, model.id), provider, model, grouped, section: sections ? (model.followsLatest ? 'latest' : 'version') : null })
    }
  }
  return { rows, hidden }
}

// The order of the providers under a runtime: the one in use leads, then the catalog's order.
export function orderProviders(providers: readonly Provider[], current: string | undefined): Provider[] {
  const rank = (provider: Provider) => (provider.id === current ? 0 : 1)
  return providers.map((provider, index) => ({ provider, index })).sort((a, b) => rank(a.provider) - rank(b.provider) || a.index - b.index).map(({ provider }) => provider)
}
