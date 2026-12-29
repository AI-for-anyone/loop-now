import { useId, useState, type FormEvent } from 'react'
import { useRenameDrawing } from '@/api/drawing-changes'
import type { Drawing } from '@/api/drawings'
import { ErrorAlert } from '@/components/ErrorAlert'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { t } from '@/i18n'
import { drawingText } from '@/i18n/drawing-parts'
import { ApiError } from '@/api/client'
import { fieldError } from '@/lib/errors'

const text = drawingText.rename

// The rules of DrawingName that can be told apart here; the server has the last word.
// eslint-disable-next-line no-control-regex
const isDrawingName = (name: string) => name !== '' && [...name].length <= 80 && !/[\u0000-\u001f\u007f/\\:*?"<>|]|^\./.test(name)

export function RenameDrawingDialog({ drawing, onClose }: { drawing: Drawing; onClose: () => void }) {
  const rename = useRenameDrawing(drawing.id)
  const [name, setName] = useState(drawing.name)
  const [invalid, setInvalid] = useState(false)
  const inputId = useId()
  const errorId = useId()

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const next = name.trim()
    if (!isDrawingName(next)) {
      setInvalid(true)
      return
    }
    if (next === drawing.name) onClose()
    else rename.mutate(next, { onSuccess: onClose })
  }

  const taken = rename.error instanceof ApiError && rename.error.code === 'name_conflict'
  const nameError = invalid || fieldError(rename.error, 'name') ? text.rules : taken ? text.taken : undefined
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle>{text.title}</DialogTitle>
        </DialogHeader>
        <form className="grid gap-[18px]" onSubmit={submit} noValidate>
          <div className="grid gap-1.5">
            <Label htmlFor={inputId}>{text.name}</Label>
            <Input
              id={inputId}
              value={name}
              readOnly={rename.isPending}
              aria-invalid={nameError ? true : undefined}
              aria-describedby={nameError ? errorId : undefined}
              onFocus={(event) => event.target.select()}
              onChange={(event) => {
                setName(event.target.value)
                setInvalid(false)
                rename.reset()
              }}
            />
            {nameError && (
              <p id={errorId} role="alert" className="text-[12.5px] leading-snug font-medium text-red-text">
                {nameError}
              </p>
            )}
          </div>
          {!nameError && <ErrorAlert error={rename.error} />}
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              {t.common.cancel}
            </Button>
            <Button type="submit" disabled={rename.isPending}>
              {rename.isPending ? text.submitting : text.submit}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
