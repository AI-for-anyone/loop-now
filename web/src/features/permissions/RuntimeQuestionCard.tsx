import { immediateQuestion } from './runtime-question'
import { useImperativeHandle, useState, type ReactNode, type Ref } from 'react'
import { CheckIcon } from 'lucide-react'
import type { Schemas } from '@/api/client'
import { AskTile } from '@/components/AskMarks'
import { ErrorAlert } from '@/components/ErrorAlert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import type { BoxAskHandle } from '@/features/chat/box-ask'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { askButtonClass, askChoiceClass } from './ApprovalAsk'
import { usePermissionAnswer, type PermissionAnswer } from './usePermissionAnswer'

type Request = Schemas['PermissionRequest']
type Item = Schemas['RuntimeQuestionItem']
type Answer = Schemas['RuntimeQuestionItemAnswer']
const copy = t.permissions.question
// check-english: zh (runtime labels can carry a Chinese recommendation)
const prefix = /^\s*(?:\(Recommended\)|（推荐）)\s*/i

function outcome(request: Request) {
  const summary = request.questionAnswer?.answers.flatMap(({ id, selected, other }) => {
    const item = request.question?.questions.find(q => q.id === id)
    return [...(selected ?? []).map(key => item?.options.find(o => o.id === key)?.label.replace(prefix, '')), other]
  }).filter(Boolean).join(' · ')
  return summary ? copy.answered(summary) : copy.states[request.state]
}

export function RuntimeQuestionCard({ request, layout = 'inline', ref, position }: {
  request: Request
  layout?: 'inline' | 'dock' | 'box'
  ref?: Ref<BoxAskHandle>
  position?: { index: number; total: number }
}) {
  const answer = usePermissionAnswer(request)
  const single = immediateQuestion(request)
  const done = answer.done ?? (request.state !== 'pending' ? request : null)
  useImperativeHandle(ref, () => ({
    answer: async text => single?.allowOther ? answer.answer('approve', [{ id: single.id, other: text.trim() }]) : false,
  }))
  return (
    <section data-permission-request={request.id} data-state={done?.state ?? 'pending'} data-layout={layout}
      className={cn('min-h-0 min-w-0 overflow-y-auto p-3.5 text-[13px] leading-5 text-ink [overflow-wrap:anywhere]',
        layout !== 'box' && 'rounded-card border border-hairline-strong bg-surface-elevated shadow-surface',
        layout !== 'inline' && 'max-h-[42dvh]')}>
      {done ? <span role="status" className="rounded-ticket bg-surface-raised px-2 py-1 font-medium">{outcome(done)}</span> : (
        <div className="flex items-start gap-3">
          <AskTile approval={false} />
          <div className="min-w-0 flex-1">
            {position && position.total > 1 && <p className="text-xs text-ink-500">{t.leftSide.ask.position(position.index, position.total)}</p>}
            <RuntimeQuestionFields request={request} answer={answer} layout={layout} />
          </div>
        </div>
      )}
    </section>
  )
}

export function RuntimeQuestionFields({ request, answer, layout, children }: {
  request: Request
  answer: PermissionAnswer
  layout: 'box' | 'inline' | 'dock' | 'waiting'
  children?: ReactNode
}) {
  const [draft, setDraft] = useState(new Map<string, Answer>())
  const single = immediateQuestion(request)
  const disabled = !!answer.sending || !!answer.done
  const answers = [...draft.values()].filter(a => a.selected?.length || a.other?.trim())
  const submit = (items: Answer[]) => void answer.answer('approve', items)
  const update = (item: Answer) => setDraft(new Map(draft).set(item.id, item))
  const choose = (item: Item, option: string) => {
    const id = item.id
    if (single) return submit([{ id, selected: [option] }])
    const selected = draft.get(id)?.selected ?? []
    const next = selected.includes(option) ? selected.filter(key => key !== option) : item.multiSelect ? [...selected, option] : [option]
    update({ id, ...(item.multiSelect && draft.get(id)), selected: next })
  }
  const waiting = layout === 'waiting'
  const skip = <Button type="button" size="sm" variant="ghost" className={cn(askButtonClass, layout === 'dock' && 'min-h-10')} disabled={disabled} onClick={() => void answer.answer('reject')}>{copy.skip}</Button>
  return (
    <div className={cn('grid min-w-0 gap-3', waiting && 'mt-3 min-h-0 overflow-y-auto text-[13px]')}>
      <div className={cn('grid min-w-0 gap-3', !single && (layout === 'dock' || layout === 'box') && '-m-1 max-h-[calc(42dvh-88px)] overflow-y-auto p-1')}>
        {request.question?.questions.map(item => {
          const { id, options, allowOther, multiSelect } = item
          const custom = allowOther && (!single || layout === 'inline')
          return (
            <div key={id} className="grid min-w-0 gap-2">
              {!(waiting && single) && <h3 className="font-semibold whitespace-pre-wrap [overflow-wrap:anywhere]">{item.question}{multiSelect && <span className="ml-2 text-xs font-medium text-ink-500">{copy.multi}</span>}</h3>}
              {single && (layout === 'box' || layout === 'dock') && allowOther && <p className="text-xs text-ink-500">{options.length ? copy.hint : copy.writeBelow}</p>}
              <div className="flex flex-wrap gap-2">
                {options.map(({ id: key, label }, index) => {
                  const name = label.replace(prefix, '')
                  const recommended = prefix.test(label)
                  const active = draft.get(id)?.selected?.includes(key) ?? false
                  return (
                    <Button key={key} type="button" size="sm" variant={active ? 'default' : 'secondary'} disabled={disabled}
                      aria-label={recommended ? `${name} ${copy.recommended}` : undefined}
                      aria-pressed={single ? undefined : active} onClick={() => choose(item, key)}
                      className={cn(askButtonClass, !active && askChoiceClass, 'h-auto min-h-8 max-w-full flex-wrap border-0 px-3 py-1.5 text-left whitespace-normal', layout === 'dock' && 'min-h-10')}>
                      {waiting && single && index < 9 && <kbd aria-hidden="true" className="font-sans text-xs opacity-70">{index + 1}</kbd>}
                      {!single && <span aria-hidden="true" className={cn('size-3.5 border border-current', multiSelect ? 'rounded-sm' : 'rounded-full')}>{active && <CheckIcon className="size-3" strokeWidth={3} />}</span>}
                      <span className="min-w-0 [overflow-wrap:anywhere]">{name}</span>
                      {recommended && <span className="rounded-full bg-tint-yellow px-1.5 text-[11px] font-semibold text-ink">{copy.recommended}</span>}
                    </Button>
                  )
                })}
                {single && skip}
                {single && children}
              </div>
              {custom && (
                <div className="flex gap-2">
                  <Input aria-label={item.question} placeholder={options.length ? copy.other : t.leftSide.ask.writeOnly} disabled={disabled} value={draft.get(id)?.other ?? ''}
                    onChange={event => update({ id, ...(multiSelect && draft.get(id)), other: event.target.value })}
                    onKeyDown={event => {
                      if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
                      event.preventDefault()
                      if (single && answers.length) submit(answers)
                    }} />
                  {single && <Button type="button" size="sm" disabled={disabled || !answers.length} onClick={() => submit(answers)}>{copy.submit}</Button>}
                </div>
              )}
            </div>
          )
        })}
      </div>
      {!single && <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" className={askButtonClass} disabled={disabled || !answers.length} onClick={() => submit(answers)}>{copy.submit}</Button>
        {skip}
        {children}
      </div>}
      {answer.error != null && <ErrorAlert error={answer.error} />}
    </div>
  )
}
