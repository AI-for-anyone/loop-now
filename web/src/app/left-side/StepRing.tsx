import type { Schemas } from '@/api/client'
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

// A piece of the ring, from one share of it on, as long as another.
const piece = (from: number, share: number) => ({ strokeDasharray: `${(share * ROUND).toFixed(2)} ${ROUND.toFixed(2)}`, strokeDashoffset: (-from * ROUND).toFixed(2) })

// A task's mark: a small ring, filled as far as its steps are done. While it works, the steps it is at follow in a pale blue, so that it
// shows that it works from its first step on; without steps yet the whole ring is pale.
export function StepRing({ steps, tone }: { steps: Schemas['TaskSummary']['steps']; tone: TaskRowState['tone'] }) {
  const count = (which: Schemas['TaskSummaryStep']['state']) => steps.filter(({ state }) => state === which).length
  const done = count('done')
  const works = tone === 'busy' || tone === 'fresh'
  const doneShare = steps.length > 0 ? done / steps.length : 0
  const currentShare = !works ? 0 : steps.length > 0 ? count('current') / steps.length : 1
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true" data-step-ring={`${done}/${steps.length}`} className="block size-5 shrink-0">
      <g transform="rotate(-90 10 10)" fill="none" strokeWidth={2}>
        <circle cx={10} cy={10} r={R} className="stroke-ring-rest" />
        {currentShare > 0 && <circle data-arc="current" cx={10} cy={10} r={R} {...piece(doneShare, currentShare)} className="stroke-busy-soft" />}
        {doneShare > 0 && <circle data-arc="done" cx={10} cy={10} r={R} {...piece(0, doneShare)} className={arc[tone]} />}
      </g>
    </svg>
  )
}
