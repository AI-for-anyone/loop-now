import { cn } from '@/lib/utils'

// On a drawing an Agent changed and the person has not looked at. What it says is in the name of the row or tab it stands on.
export const UnseenDot = ({ className }: { className?: string }) => <span aria-hidden="true" data-unseen-dot="" className={cn('block size-2 shrink-0 rounded-full bg-attention-dot', className)} />
