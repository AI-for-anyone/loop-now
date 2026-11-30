import { pendingTotal, type PendingCounts } from '@/api/console-inbox'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'

const text = t.consoleInbox

// The "needs your reply" count: sum of open questions and unread messages sent to you, hidden when 0.
// In mono skin it renders as a crisp red pill (matching the sidebar mockup); in Plate skin it keeps the tilted riso-pink sticker.
export function PendingBadge({ counts, sticker = false, className }: { counts: PendingCounts | undefined; sticker?: boolean; className?: string }) {
  const total = pendingTotal(counts)
  if (!counts || total === 0) return null
  const label = text.badgeLabel(text.badge(counts.questions, counts.unread))
  return (
    <span title={label} className={cn('inline-flex shrink-0', className)}>
      <span className="sr-only">{label}</span>
      <span
        aria-hidden="true"
        className={cn(
          'inline-flex items-center justify-center rounded-full font-bold tabular-nums',
          sticker
            ? 'riso-tilt h-[19px] min-w-[19px] px-1.5 text-[11px] leading-none text-white [--tilt-bg:var(--red)] [--tilt-shadow:none] [[data-skin=plate]_&]:text-ink [[data-skin=plate]_&]:[--tilt-bg:var(--riso-pink)] [[data-skin=plate]_&]:[--tilt-shadow:inset_0_0_0_1.5px_var(--ink)] [[data-skin=plate]_&]:[--tilt:-6deg]'
            : 'h-[21px] min-w-[21px] bg-red px-1.5 text-[12px] text-white [[data-skin=plate]_&]:bg-riso-pink [[data-skin=plate]_&]:text-ink',
        )}
      >
        {total}
      </span>
    </span>
  )
}
