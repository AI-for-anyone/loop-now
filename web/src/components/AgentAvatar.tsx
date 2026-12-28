import { useId } from 'react'
import { FACE_COLORS } from '@/components/agent-face/colors'
import { Monster } from '@/components/agent-face/Monster'
import type { AgentMood } from '@/components/agent-face/mood'
import { agentFace } from '@/lib/avatar'
import { cn } from '@/lib/utils'

export type { AgentMood } from '@/components/agent-face/mood'

// 20, 24, 32, 40 and 64 px, square.
export type AgentAvatarSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl'

const BOX: Record<AgentAvatarSize, string> = { xs: 'size-5', sm: 'size-6', md: 'size-8', lg: 'size-10', xl: 'size-16' }

// An Agent's face: a little monster, whose kind and color come from the Agent's id and whose eyes and mouth show the mood. Purely
// decorative: the name is shown next to it as usual, and what the mood says is said in words elsewhere.
// Every face carries its own gradient, so that it does not lose its color when another one leaves the page.
export function AgentAvatar({ id, size = 'md', mood = 'idle', className }: { id: string; size?: AgentAvatarSize; mood?: AgentMood; className?: string }) {
  const gradient = useId()
  const { kind, color } = agentFace(id)
  const { top, bottom, shade } = FACE_COLORS[color]
  return (
    <svg aria-hidden="true" viewBox="0 0 48 48" data-agent-face={`${kind}-${color}`} data-mood={mood} className={cn('inline-block shrink-0 select-none', BOX[size], className)}>
      <defs>
        <linearGradient id={gradient} gradientUnits="userSpaceOnUse" x1="0" y1="6" x2="0" y2="44">
          <stop offset="0" stopColor={top} />
          <stop offset="1" stopColor={bottom} />
        </linearGradient>
      </defs>
      <Monster kind={kind} mood={mood} shade={shade} gradient={gradient} />
    </svg>
  )
}
