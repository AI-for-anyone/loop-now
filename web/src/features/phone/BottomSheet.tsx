import type { ReactNode } from 'react'
import { Dialog as DialogPrimitive } from 'radix-ui'
import { cn } from '@/lib/utils'

// A sheet that rises from the bottom of a phone screen: a grab handle, a title (shown or only read out), and content within
// thumb reach. Tapping outside or swiping it down closes it.
export function BottomSheet({
  open,
  onOpenChange,
  title,
  showTitle = false,
  description,
  children,
  className,
  onCloseAutoFocus,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  showTitle?: boolean
  description?: string
  children: ReactNode
  className?: string
  // Where focus goes when the sheet closes (by default back to what opened it).
  onCloseAutoFocus?: (event: Event) => void
}) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/35" />
        <DialogPrimitive.Content
          data-bottom-sheet
          onCloseAutoFocus={onCloseAutoFocus}
          onTouchStart={(event) => {
            const sheet = event.currentTarget
            const start = event.touches[0]?.clientY ?? 0
            // Swipe down from the top part of the sheet closes it; scrolling inside its content does not.
            if (start - sheet.getBoundingClientRect().top > 56) return
            const move = (moveEvent: TouchEvent) => {
              if ((moveEvent.touches[0]?.clientY ?? start) - start > 64) {
                cleanup()
                onOpenChange(false)
              }
            }
            const cleanup = () => {
              sheet.removeEventListener('touchmove', move)
              sheet.removeEventListener('touchend', cleanup)
            }
            sheet.addEventListener('touchmove', move, { passive: true })
            sheet.addEventListener('touchend', cleanup)
          }}
          className={cn(
            'fixed inset-x-0 bottom-0 z-50 flex max-h-[min(86dvh,640px)] flex-col rounded-t-[22px] border-t border-hairline-strong bg-surface-elevated text-ink shadow-dialog outline-none',
            className,
          )}
        >
          <div aria-hidden="true" className="mx-auto mt-2 mb-1 h-1.5 w-10 shrink-0 rounded-full bg-hairline-strong" />
          <DialogPrimitive.Title className={showTitle ? 'shrink-0 px-5 pt-1.5 pb-1 text-[17px] leading-6 font-semibold' : 'sr-only'}>
            {title}
          </DialogPrimitive.Title>
          {description ? (
            <DialogPrimitive.Description className={showTitle ? 'shrink-0 px-5 pb-1 text-[14.5px] leading-[22px] text-ink-700' : 'sr-only'}>
              {description}
            </DialogPrimitive.Description>
          ) : (
            <DialogPrimitive.Description className="sr-only">{title}</DialogPrimitive.Description>
          )}
          <div className="min-h-0 overflow-y-auto overscroll-contain px-4 pt-2 pb-[max(16px,env(safe-area-inset-bottom))]">{children}</div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

// A large tile in a sheet: an icon over a label.
export const sheetTileClass =
  'flex h-[84px] cursor-pointer flex-col items-center justify-center gap-2 rounded-card border border-hairline-strong bg-surface-control text-[14px] font-semibold text-ink shadow-surface outline-none transition-colors active:bg-surface-active focus-visible:shadow-focus disabled:pointer-events-none disabled:opacity-40'
