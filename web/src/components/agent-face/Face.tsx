import { useId } from 'react'
import type { AgentColor, AgentKind } from '@/lib/avatar'
import { cn } from '@/lib/utils'
import { FACE_COLORS } from './colors'
import type { AgentMood } from './mood'
import { Monster } from './Monster'

// One little monster, as large as its className says. Every face carries its own gradient, so that it does not lose its color when another
// one leaves the page.
export function Face({ kind, color, mood = 'idle', className }: { kind: AgentKind; color: AgentColor; mood?: AgentMood; className?: string }) {
  const gradient = useId()
  const { top, bottom, shade } = FACE_COLORS[color]
  return (
    <svg aria-hidden="true" viewBox="0 0 48 48" data-agent-face={`${kind}-${color}`} data-mood={mood} className={cn('inline-block shrink-0 select-none', className)}>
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
