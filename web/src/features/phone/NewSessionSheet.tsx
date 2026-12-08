import { LoaderCircleIcon, RotateCcwIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ErrorAlert } from '@/components/ErrorAlert'
import { t } from '@/i18n'
import { BottomSheet } from './BottomSheet'

const text = t.shell.phone.newChat

// ✎ in the phone top bar: a new conversation with the same Agent is a new session (the /new command), asked once; another
// Agent is made from here too.
export function NewSessionSheet({
  open,
  onOpenChange,
  agentName,
  pending,
  error,
  onConfirm,
  onCreateAgent,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  agentName: string
  pending: boolean
  error: unknown
  onConfirm: () => void
  onCreateAgent?: () => void
}) {
  return (
    <BottomSheet open={open} onOpenChange={onOpenChange} title={text.title} showTitle description={text.body(agentName)}>
      <ErrorAlert error={error} className="mb-2" />
      <div className="mt-2 grid grid-cols-[1fr_1.6fr] gap-2.5">
        <Button variant="secondary" className="h-12 text-[16px]" onClick={() => onOpenChange(false)}>
          {text.cancel}
        </Button>
        <Button className="h-12 text-[16px]" disabled={pending} onClick={onConfirm}>
          {pending ? (
            <LoaderCircleIcon aria-hidden="true" className="riso-spin size-4 motion-reduce:animate-none" strokeWidth={3} />
          ) : (
            <RotateCcwIcon aria-hidden="true" className="size-4" strokeWidth={2.6} />
          )}
          {text.confirm}
        </Button>
      </div>
      {onCreateAgent && (
        <button
          type="button"
          onClick={onCreateAgent}
          className="mt-1.5 h-11 w-full cursor-pointer rounded-ticket text-center text-[14px] font-medium text-ink-500 outline-none active:bg-surface-hover focus-visible:shadow-focus"
        >
          {text.newAgent}
        </button>
      )}
    </BottomSheet>
  )
}
