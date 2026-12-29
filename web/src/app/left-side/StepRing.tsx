import type { Schemas } from '@/api/client'
import { cn } from '@/lib/utils'
import type { TaskRowState } from './row-state'

const R = 6
const ROUND = 2 * Math.PI * R

const arc: Record<TaskRowState['tone'], string> = {
  wait: 'stroke-sidebar-group',
  busy: 'stroke-busy-text',
  fresh: 'stroke-busy-text',
  failed: 'stroke-sidebar-group',
  rest: 'stroke-sidebar-group',
}

// A task's mark: a small ring, filled as far as its steps are done.
export function StepRing({ steps, tone }: { steps: Schemas['TaskSummary']['steps']; tone: TaskRowState['tone'] }) {
  const done = steps.filter(({ state }) => state === 'done').length
  const share = steps.length > 0 ? done / steps.length : 0
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true" data-step-ring={`${done}/${steps.length}`} className="block size-5 shrink-0">
      <g transform="rotate(-90 10 10)" fill="none" strokeWidth={2}>
        <circle cx={10} cy={10} r={R} className="stroke-ring-rest" />
        {share > 0 && <circle cx={10} cy={10} r={R} strokeDasharray={`${(share * ROUND).toFixed(2)} ${ROUND.toFixed(2)}`} className={cn(arc[tone])} />}
      </g>
    </svg>
  )
}
