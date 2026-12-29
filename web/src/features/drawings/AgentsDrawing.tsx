import type { Schemas } from '@/api/client'
import { AgentAvatar } from '@/components/AgentAvatar'
import { t } from '@/i18n'

const text = t.agentDrawings.now
const FACES = 3

// Who draws in the open drawing now, at its top right. It only tells: nothing in it can be clicked, and the drawing under it can.
export function AgentsDrawing({ agents }: { agents: readonly Schemas['DrawingActor'][] }) {
  const names = agents.map(({ agentName }) => agentName ?? text.unnamed)
  return (
    <span role="status" className="contents">
      {agents.length > 0 && (
        <span
          data-agents-drawing={agents.length}
          title={text.names(names)}
          className="pointer-events-none inline-flex h-7 max-w-[220px] items-center gap-1.5 rounded-full border border-hairline bg-surface-float pr-2.5 pl-1 text-[12px] leading-4 text-ink-700 shadow-surface"
        >
          <span className="flex shrink-0 -space-x-1.5">
            {agents.slice(0, FACES).map((agent, index) => (
              <AgentAvatar key={agent.agentId ?? index} id={agent.agentId ?? ''} size="xs" mood="busy" />
            ))}
          </span>
          <span className="min-w-0 truncate">{agents.length === 1 ? text.one(names[0]!) : text.several(agents.length)}</span>
        </span>
      )}
    </span>
  )
}
