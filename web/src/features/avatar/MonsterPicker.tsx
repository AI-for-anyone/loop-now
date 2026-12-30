import type { ReactNode } from 'react'
import type { AgentFace } from '@/api/agent-avatars'
import { FACE_COLORS } from '@/components/agent-face/colors'
import { Face } from '@/components/agent-face/Face'
import { t } from '@/i18n'
import { AGENT_COLORS, AGENT_KINDS } from '@/lib/avatar'
import { cn } from '@/lib/utils'

// One of several choices drawn as its content: a radio button that is there for the keyboard and screen readers only.
export function Choice({ name, label, checked, onChoose, className, children }: { name: string; label: string; checked: boolean; onChoose: () => void; className?: string; children: ReactNode }) {
  return (
    <label title={label} className={cn('relative cursor-pointer has-focus-visible:shadow-focus', className)}>
      <input type="radio" name={name} aria-label={label} checked={checked} onChange={onChoose} className="absolute inset-0 size-full cursor-pointer appearance-none opacity-0" />
      {children}
    </label>
  )
}

export function MonsterPicker({ face, onChange }: { face: AgentFace; onChange: (face: AgentFace) => void }) {
  return (
    <>
      <div role="radiogroup" aria-label={t.avatar.kind} className="grid grid-cols-8 gap-1">
        {AGENT_KINDS.map((kind) => (
          <Choice
            key={kind}
            name="avatar-kind"
            label={t.avatar.kinds[kind]}
            checked={face.kind === kind}
            onChoose={() => onChange({ ...face, kind })}
            className={cn('grid aspect-square place-items-center rounded-ticket', face.kind === kind ? 'bg-surface-active [box-shadow:inset_0_0_0_1px_var(--ink-500)]' : 'hover:bg-surface-hover')}
          >
            <Face kind={kind} color={face.color} className="size-[30px]" />
          </Choice>
        ))}
      </div>
      <div role="radiogroup" aria-label={t.avatar.color} className="flex items-center justify-between">
        {AGENT_COLORS.map((color) => (
          <Choice
            key={color}
            name="avatar-color"
            label={t.avatar.colors[color]}
            checked={face.color === color}
            onChoose={() => onChange({ ...face, color })}
            className={cn('grid size-7 place-items-center rounded-full', face.color === color && '[box-shadow:inset_0_0_0_1.5px_var(--ink-500)]')}
          >
            <span className="size-[18px] rounded-full" style={{ background: `linear-gradient(${FACE_COLORS[color].top}, ${FACE_COLORS[color].bottom})` }} />
          </Choice>
        ))}
      </div>
    </>
  )
}
