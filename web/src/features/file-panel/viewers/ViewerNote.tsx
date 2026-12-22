import type { ReactNode } from 'react'

// In place of a file that cannot be shown: why, and what can be done.
export function ViewerNote({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div role="note" className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-8 text-center text-[13.5px] break-words text-ink-700">
      <p className="max-w-full">{children}</p>
      {action}
    </div>
  )
}
