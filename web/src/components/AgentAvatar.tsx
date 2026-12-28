import { avatarPair, translucentAvatarPalette } from '@/lib/avatar'
import { cn } from '@/lib/utils'
import { useTheme } from '@/theme/store'

// 20, 24, 32, 40 and 64 px, square.
export type AgentAvatarSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl'

// How the Agent is doing: resting, at work, finished something the person has not seen, waiting for the person, asleep.
export type AgentMood = 'idle' | 'busy' | 'happy' | 'wait' | 'sleep'

const BOX: Record<AgentAvatarSize, string> = { xs: 'size-5', sm: 'size-6', md: 'size-8', lg: 'size-10', xl: 'size-16' }
const BACK = 'absolute top-[15%] left-0 size-[70%] rounded-full'
const FRONT = 'absolute top-[15%] left-[30%] size-[70%] rounded-full'

// An Agent's face, purely decorative; the name is shown next to it as usual, and what the mood says is said in words elsewhere.
// For now it is two overlapping circles that only show busy and sleep: translucent color pairs in the mono skin, Risograph
// ink pairs in the Plate skin.
export function AgentAvatar({
  id,
  size = 'md',
  mood = 'idle',
  className,
}: {
  id: string
  size?: AgentAvatarSize
  mood?: AgentMood
  className?: string
}) {
  const { skin, resolvedTheme } = useTheme()
  const plate = skin === 'plate'
  const palette = plate ? null : translucentAvatarPalette(id)
  const [back, front] = palette ? palette[resolvedTheme] : avatarPair(id)
  const pulse = !plate && mood === 'busy' && 'motion-safe:animate-pulse'
  return (
    <span
      aria-hidden="true"
      data-avatar-palette={palette?.name}
      className={cn('relative isolate inline-block shrink-0 select-none', BOX[size], mood === 'sleep' && 'opacity-55', className)}
    >
      <span className={cn(BACK, pulse)} style={{ background: back }} />
      <span className={cn(FRONT, !plate && resolvedTheme === 'dark' ? 'mix-blend-screen' : 'mix-blend-multiply', pulse)} style={{ background: front }} />
    </span>
  )
}
