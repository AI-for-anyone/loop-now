import { useEffect, useState } from 'react'
import { agentPictureUrl } from '@/api/agent-avatars'
import { Face } from '@/components/agent-face/Face'
import type { AgentMood } from '@/components/agent-face/mood'
import { useChosenAvatar } from '@/features/avatar/context'
import { agentFace } from '@/lib/avatar'
import { cn } from '@/lib/utils'

export type { AgentMood } from '@/components/agent-face/mood'

// 20, 24, 32, 40 and 64 px, square.
export type AgentAvatarSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl'

const BOX: Record<AgentAvatarSize, string> = { xs: 'size-5', sm: 'size-6', md: 'size-8', lg: 'size-10', xl: 'size-16' }

// How long until a picture that did not load is tried again.
const RETRY_MS = 60_000

// Whether the picture at this address cannot be had right now. It is tried again in the background, out of sight.
function useBroken(src: string | null): [boolean, () => void] {
  const [broken, setBroken] = useState<string | null>(null)
  const isBroken = src !== null && broken === src
  useEffect(() => {
    if (!isBroken) return
    const timer = window.setInterval(() => {
      const again = new Image()
      again.onload = () => setBroken(null)
      again.src = src
    }, RETRY_MS)
    return () => window.clearInterval(timer)
  }, [isBroken, src])
  return [isBroken, () => setBroken(src)]
}

// An Agent's avatar: the picture or the little monster chosen for it, else the monster whose kind and color come from its id. A monster's
// eyes and mouth show the mood, a picture has none. Purely decorative: the name is shown next to it as usual, and what the mood says is
// said in words elsewhere. A row that can be dragged moves as a whole, so the picture itself is not something to drag.
export function AgentAvatar({ id, size = 'md', mood = 'idle', className }: { id: string; size?: AgentAvatarSize; mood?: AgentMood; className?: string }) {
  const chosen = useChosenAvatar(id)
  const src = chosen?.picture ? agentPictureUrl(id, chosen.picture.version) : null
  const [broken, onBroken] = useBroken(src)
  if (src && !broken) {
    return (
      <img
        src={src}
        alt=""
        aria-hidden="true"
        draggable={false}
        decoding="sync"
        data-agent-picture
        onError={onBroken}
        className={cn('inline-block shrink-0 rounded-[22%] object-cover select-none', BOX[size], className)}
      />
    )
  }
  return <Face {...(chosen?.face ?? agentFace(id))} mood={mood} className={cn(BOX[size], className)} />
}
