import { Badge } from '@/components/ui/badge'
import { RuntimeGlyph } from '@/components/runner-picker/RuntimeMark'
import type { Schemas } from '@/api/client'
import { t } from '@/i18n'
import { useRuntimeLookup } from '@/lib/runtime'

// The Agent's runtime marker: every runtime whose definition is known is marked; nothing is shown until the runtime definitions have
// been read, or for an unknown runtime id.
// The badge uses a pill with the runtime's mark and name; the mark alone is 16 px for tighter places like a sidebar row or Agent
// header (hover and screen readers give the full name). Every runtime shares the same ink frame with its one-color shape inside
// (lib/runtime.ts).
function useMarkedRuntime(runtime: Schemas['AgentRuntime']) {
  return useRuntimeLookup().get(runtime)
}

export function RuntimeBadge({ runtime }: { runtime: Schemas['AgentRuntime'] }) {
  const definition = useMarkedRuntime(runtime)
  if (!definition) return null
  return (
    <Badge tone="info" title={t.runtime.badgeTitle(definition.name)} className="gap-1.5 pr-[9px] pl-1 text-[12px] [&>svg]:size-4!">
      <RuntimeGlyph runtime={definition} />
      {definition.name}
    </Badge>
  )
}

export function RuntimeMark({ runtime }: { runtime: Schemas['AgentRuntime'] }) {
  const definition = useMarkedRuntime(runtime)
  if (!definition) return null
  return (
    <span title={t.runtime.badgeTitle(definition.name)} className="inline-flex shrink-0">
      <RuntimeGlyph runtime={definition} className="size-4" />
      <span className="sr-only">{t.runtime.badgeTitle(definition.name)}</span>
    </span>
  )
}
