import { useCallback, useRef, type ComponentProps, type Ref } from 'react'
import { Textarea } from '@/components/ui/textarea'
import { useAutoGrowTextarea } from '@/lib/auto-grow-textarea'
import { cn } from '@/lib/utils'

interface AutoGrowTextareaProps extends ComponentProps<typeof Textarea> {
  ref?: Ref<HTMLTextAreaElement>
  // Maximum border-box height in CSS pixels; defaults to the element's CSS max-height.
  maxHeight?: number | (() => number)
  extraDep?: unknown
  watchViewport?: boolean
  respectManualResize?: boolean
}

// Auto-growing textarea that keeps overflow-y hidden while content fits within its cap and switches to a thin
// themed scrollbar only once content genuinely exceeds the cap.
export function AutoGrowTextarea({
  ref,
  className,
  value,
  defaultValue,
  maxHeight,
  extraDep,
  watchViewport,
  respectManualResize,
  ...props
}: AutoGrowTextareaProps) {
  const innerRef = useRef<HTMLTextAreaElement | null>(null)
  const setRef = useCallback(
    (node: HTMLTextAreaElement | null) => {
      innerRef.current = node
      if (typeof ref === 'function') ref(node)
      else if (ref) ref.current = node
    },
    [ref],
  )
  const textValue = typeof value === 'string' ? value : typeof defaultValue === 'string' ? defaultValue : ''
  useAutoGrowTextarea(innerRef, {
    value: textValue,
    maxHeight,
    extraDep,
    watchViewport,
    respectManualResize,
  })
  return (
    <Textarea
      ref={setRef}
      value={value}
      defaultValue={defaultValue}
      className={cn('field-sizing-fixed overflow-y-hidden', className)}
      {...props}
    />
  )
}
