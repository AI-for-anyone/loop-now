import { useEffect, useEffectEvent, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { ImageUpIcon } from 'lucide-react'
import { agentPictureUrl, fetchWebPicture, getAgentPicture, useSaveAgentAvatar, type AgentFace } from '@/api/agent-avatars'
import { ApiError } from '@/api/client'
import { Spinner } from '@/app/left-side/SideRow'
import { Face } from '@/components/agent-face/Face'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { t } from '@/i18n'
import { agentFace } from '@/lib/avatar'
import { describeError } from '@/lib/errors'
import { useMediaQuery } from '@/lib/use-media-query'
import { cn } from '@/lib/utils'
import { useChosenAvatar } from './context'
import { firstCut, sameCut, type Cut } from './cut'
import { Cutter, CutView } from './Cutter'
import { dataPicture, incoming, isDataPicture, webAddress, type Incoming } from './incoming'
import { Choice, MonsterPicker } from './MonsterPicker'
import { cutPicture, GROUNDS, readPicture, type Ground, type Picture } from './picture'

const text = t.avatar

// The picture in the square and how it lies there. `kept`: it is the avatar the Agent has already, as it was when the dialog opened.
interface Work { picture: Picture; cut: Cut; ground: Ground; kept: boolean }
const WHOLE: Cut = { width: 1, x: 0, y: 0 }

const sameFace = (a: AgentFace, b: AgentFace) => a.kind === b.kind && a.color === b.color

// Why there is no picture, said where it was put in: at the place for files, or at the address.
interface Problem { at: 'file' | 'address'; words: string }

class Unreadable extends Error {}

function wordsFor(error: unknown): string {
  if (error instanceof Unreadable) return text.problems.unreadable
  if (error instanceof ApiError) {
    if (error.code === 'validation_failed') return text.problems.noAddress
    if (error.code === 'payload_too_large') return text.problems.tooBig
    // What to do instead; the site's own answer ("404") does not help with that.
    if (error.code === 'not_a_picture' || error.code === 'picture_refused' || error.code === 'picture_unreachable' || error.code === 'picture_address_not_allowed') return t.errors.code[error.code]
  }
  return describeError(error)
}

const read = (blob: Blob) => readPicture(blob).catch(() => Promise.reject(new Unreadable()))

// Changes an Agent's avatar: a picture (pasted, dropped, from a file or from an address on the web) moved and sized in a square, or a little
// monster. Nothing changes before "Use this".
export function AvatarDialog({ agent, onClose }: { agent: { id: string; name: string }; onClose: () => void }) {
  const save = useSaveAgentAvatar()
  const chosen = useChosenAvatar(agent.id)
  const [had] = useState(chosen)
  const own = agentFace(agent.id)
  const [tab, setTab] = useState<'picture' | 'monster'>(had?.face ? 'monster' : 'picture')
  const [face, setFace] = useState<AgentFace>(had?.face ?? own)
  const [work, setWork] = useState<Work | null>(null)
  const [address, setAddress] = useState('')
  const [fetching, setFetching] = useState(false)
  const [problem, setProblem] = useState<Problem | null>(null)
  const [dropping, setDropping] = useState(false)
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const touch = useMediaQuery('(pointer: coarse)')
  const addressId = useId()
  const hintId = useId()
  const field = useRef<HTMLInputElement>(null)
  const files = useRef<HTMLInputElement>(null)
  const use = useRef<HTMLButtonElement>(null)
  // The picture being read or fetched; another one, or closing, takes its place.
  const job = useRef<AbortController | null>(null)
  const open = useRef(true)

  useEffect(() => {
    open.current = true
    return () => {
      open.current = false
      job.current?.abort()
    }
  }, [])

  // The avatar it has now can be cut anew. Only the square of it was kept, so it is there as a whole.
  const version = had?.picture?.version
  useEffect(() => {
    if (!version) return
    const stop = new AbortController()
    void getAgentPicture(agent.id, version, stop.signal)
      .then(readPicture)
      .then((picture) => {
        if (!stop.signal.aborted) setWork((now) => now ?? { picture, cut: WHOLE, ground: 'none', kept: true })
      })
      // It still stands in the square as it is, and another one can be chosen.
      .catch(() => {})
    return () => stop.abort()
  }, [agent.id, version])

  const take = async (from: Incoming) => {
    job.current?.abort()
    const mine = (job.current = new AbortController())
    const isStale = () => mine.signal.aborted
    const web = 'address' in from && !isDataPicture(from.address)
    setTab('picture')
    setProblem(null)
    setFailure(null)
    setFetching(web)
    if ('address' in from) setAddress(web ? from.address : '')
    try {
      const blob = 'file' in from ? from.file : web ? await fetchWebPicture(from.address, mine.signal) : dataPicture(from.address)
      if (!blob) throw new Unreadable()
      const picture = await read(blob)
      if (isStale()) return
      setWork({ picture, cut: firstCut(picture, picture.transparent, picture.ground !== 'none'), ground: picture.ground, kept: false })
    } catch (error) {
      if (!isStale()) setProblem({ at: 'file' in from ? 'file' : 'address', words: wordsFor(error) })
    } finally {
      if (!isStale()) setFetching(false)
    }
  }

  const takeAddress = (event: FormEvent) => {
    event.preventDefault()
    if (!address.trim()) return
    const found = isDataPicture(address.trim()) ? address.trim() : webAddress(address, true)
    if (found) void take({ address: found })
    else setProblem({ at: 'address', words: text.problems.noAddress })
  }

  // A paste counts wherever the focus is, a drop wherever it lands: beside the dialog the browser would open the file and leave the page.
  const onPaste = useEffectEvent((event: ClipboardEvent) => {
    const found = event.clipboardData && incoming(event.clipboardData)
    if (found) {
      event.preventDefault()
      event.stopPropagation()
      void take(found)
    } else if (event.target !== field.current) {
      setTab('picture')
      setProblem({ at: 'file', words: text.problems.noPicture })
    }
  })
  const onDrag = useEffectEvent((event: DragEvent) => {
    event.preventDefault()
    event.stopPropagation()
    if (event.type === 'dragleave') {
      if (!event.relatedTarget) setDropping(false)
      return
    }
    if (event.type !== 'drop') {
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
      setTab('picture')
      setDropping(true)
      return
    }
    setDropping(false)
    const found = event.dataTransfer && incoming(event.dataTransfer)
    if (found) void take(found)
    else setProblem({ at: 'file', words: text.problems.noPicture })
  })
  useEffect(() => {
    const paste = (event: ClipboardEvent) => onPaste(event)
    const drag = (event: DragEvent) => onDrag(event)
    const kinds = ['dragenter', 'dragover', 'dragleave', 'drop'] as const
    document.addEventListener('paste', paste, true)
    for (const kind of kinds) window.addEventListener(kind, drag, true)
    return () => {
      document.removeEventListener('paste', paste, true)
      for (const kind of kinds) window.removeEventListener(kind, drag, true)
    }
  }, [])

  const changed = tab === 'picture' ? work !== null && !(work.kept && sameCut(work.cut, WHOLE) && work.ground === 'none') : had?.picture ? true : !sameFace(face, had?.face ?? own)
  // What stands in the square is the Agent's own monster.
  const isOwn = tab === 'monster' ? sameFace(face, own) : !work && !had

  const submit = async () => {
    setSaving(true)
    setFailure(null)
    try {
      if (tab === 'monster') await save(agent.id, { face: sameFace(face, own) ? null : face })
      else if (work) await save(agent.id, { picture: await cutPicture(work.picture, work.cut, work.ground) })
      if (open.current) onClose()
    } catch (error) {
      setFailure(error instanceof ApiError && error.code === 'not_found' ? text.problems.agentGone : describeError(error))
    } finally {
      setSaving(false)
    }
  }

  // What the square holds, small or large.
  const shown = (side: number, className: string): ReactNode => {
    if (tab === 'monster') return <Face {...face} className={cn('block', className)} />
    if (work) return <CutView picture={work.picture} cut={work.cut} ground={work.ground} side={side} className={className} />
    if (version) return <img src={agentPictureUrl(agent.id, version)} alt="" aria-hidden="true" draggable={false} className={cn('block shrink-0 rounded-[22%] object-cover', className)} />
    return <Face {...(had?.face ?? own)} className={cn('block', className)} />
  }

  const fileProblem = problem?.at === 'file' ? problem.words : null
  const addressProblem = problem?.at === 'address' ? problem.words : null

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        kind="edit"
        paperClassName="max-sm:pb-0"
        className="focus-visible:shadow-none sm:max-w-[580px]"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          // In the address field ⌘V takes a picture and an address alike. On a touch screen a field would bring up the keyboard.
          if (tab === 'picture' && !touch) field.current?.focus()
          else (event.currentTarget as HTMLElement | null)?.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle>{text.change}</DialogTitle>
          <DialogDescription className="truncate">{agent.name}</DialogDescription>
        </DialogHeader>

        {/* As high as its highest state on a computer, so that the dialog does not jump while the person chooses. */}
        <div className="grid content-start gap-6 max-sm:gap-4 sm:min-h-[272px] sm:grid-cols-[176px_minmax(0,1fr)]">
          <div className="grid min-w-0 content-start justify-items-center gap-2">
            {tab === 'picture' && work ? (
              <Cutter picture={work.picture} cut={work.cut} ground={work.ground} touch={touch} onChange={(cut) => setWork({ ...work, cut })} />
            ) : (
              <div className="grid size-44 place-items-center rounded-[22%] bg-surface-subtle [box-shadow:inset_0_0_0_1px_var(--hairline)]">
                {shown(528, tab === 'picture' && version ? 'size-full' : 'size-28')}
              </div>
            )}
          </div>

          <div className="grid min-w-0 content-start gap-4">
            <ToggleGroup value={tab} onValueChange={(next) => setTab(next as typeof tab)} aria-label={text.source} className="justify-self-start">
              <ToggleGroupItem value="picture">{text.picture}</ToggleGroupItem>
              <ToggleGroupItem value="monster">{text.monster}</ToggleGroupItem>
            </ToggleGroup>

            {tab === 'monster' ? (
              <MonsterPicker face={face} onChange={setFace} />
            ) : (
              <>
                <input
                  ref={files}
                  type="file"
                  accept="image/*,.svg,.ico"
                  hidden
                  data-avatar-file
                  onChange={(event) => {
                    const file = event.target.files?.[0]
                    // The same file may be chosen again.
                    event.target.value = ''
                    if (file) void take({ file })
                  }}
                />
                {touch ? (
                  <div className="grid gap-1.5">
                    <Button type="button" variant="secondary" onClick={() => files.current?.click()}>
                      <ImageUpIcon aria-hidden="true" className="size-4" strokeWidth={1.8} />
                      {text.choosePhoto}
                    </Button>
                    {fileProblem && <p role="alert" className="text-[12.5px] leading-[1.5] text-red-text">{fileProblem}</p>}
                  </div>
                ) : (
                  <div
                    data-drop-zone={dropping || undefined}
                    className={cn(
                      'flex min-h-[58px] items-center justify-between gap-3 rounded-card border border-dashed px-3.5 py-2 transition-colors',
                      dropping ? 'border-cta-bg bg-surface-hover' : 'border-hairline-strong',
                    )}
                  >
                    <span role={fileProblem ? 'alert' : undefined} className={cn('flex min-w-0 items-center gap-2.5 text-[13.5px] leading-5', fileProblem && !dropping ? 'text-red-text' : 'text-ink-700')}>
                      <ImageUpIcon aria-hidden="true" className={cn('size-4 shrink-0', !(fileProblem && !dropping) && 'text-ink-500')} strokeWidth={1.8} />
                      {dropping ? text.dropNow : (fileProblem ?? text.drop)}
                    </span>
                    <Button type="button" variant="secondary" size="sm" onClick={() => files.current?.click()}>
                      {text.chooseFile}
                    </Button>
                  </div>
                )}

                <form onSubmit={takeAddress} className="grid gap-1.5">
                  <Label htmlFor={addressId}>{text.address}</Label>
                  <div className="flex gap-2">
                    <Input
                      ref={field}
                      id={addressId}
                      inputMode="url"
                      autoComplete="off"
                      autoCapitalize="off"
                      spellCheck={false}
                      placeholder="https://"
                      value={address}
                      aria-invalid={addressProblem ? true : undefined}
                      aria-describedby={hintId}
                      onChange={(event) => {
                        setAddress(event.target.value)
                        if (fetching) job.current?.abort()
                        setFetching(false)
                        if (addressProblem) setProblem(null)
                      }}
                    />
                    <Button type="submit" variant="secondary" disabled={!address.trim() || fetching} className="relative">
                      <span className={cn(fetching && 'invisible')}>{text.fetch}</span>
                      {fetching && <Spinner className="absolute" />}
                    </Button>
                  </div>
                  {/* Room for two lines, so that a longer sentence moves nothing. */}
                  <p id={hintId} role={addressProblem ? 'alert' : 'status'} className={cn('min-h-[38px] text-[12.5px] leading-[1.5]', addressProblem ? 'text-red-text' : 'text-ink-500')}>
                    {addressProblem ?? (fetching ? text.fetching : touch ? text.addressHintTouch : text.addressHint)}
                  </p>
                </form>

                {work?.picture.transparent && (
                  <div role="radiogroup" aria-label={text.ground} className="-mt-1 flex items-center gap-2 text-[13.5px] text-ink-700">
                    <span className="mr-1">{text.ground}</span>
                    {(['none', 'white', 'black'] as const).map((ground) => (
                      <Choice
                        key={ground}
                        name="avatar-ground"
                        label={text.grounds[ground]}
                        checked={work.ground === ground}
                        onChoose={() => setWork({ ...work, ground })}
                        className={cn('inline-flex h-7 items-center gap-1.5 rounded-ticket border px-2 text-[12.5px]', work.ground === ground ? 'border-ink/60 text-ink' : 'border-hairline text-ink-500 hover:border-hairline-strong')}
                      >
                        <span
                          aria-hidden="true"
                          className="size-3 rounded-[3px] [box-shadow:inset_0_0_0_1px_var(--hairline-strong)]"
                          style={{ background: GROUNDS[ground] ?? 'linear-gradient(to top right, transparent 46%, var(--ink-500) 46% 54%, transparent 54%)' }}
                        />
                        <span aria-hidden="true">{text.grounds[ground]}</span>
                      </Choice>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        <div className="grid gap-2 max-sm:hidden">
          <span className="text-[12.5px] leading-4 text-ink-500">{text.preview}</span>
          <div data-avatar-preview className="grid grid-cols-2 gap-1 rounded-card border border-hairline bg-sidebar-bg p-1.5">
            {[false, true].map((busy) => (
              <span key={String(busy)} className="flex h-8 min-w-0 items-center gap-2 px-2 text-[13px] text-sidebar-fg">
                {shown(60, cn('size-5', !busy && 'opacity-75 grayscale'))}
                <span className="min-w-0 truncate">{agent.name}</span>
                <span className="ml-auto flex shrink-0 items-center gap-1.5 text-[12px] text-sidebar-muted">
                  {busy && <Spinner />}
                  {busy ? text.atWork : text.atRest}
                </span>
              </span>
            ))}
          </div>
        </div>

        {/* On a phone the buttons stay in view while the rest scrolls. */}
        <DialogFooter className="items-center max-sm:sticky max-sm:bottom-0 max-sm:z-10 max-sm:-mx-[18px] max-sm:bg-surface-elevated max-sm:px-[18px] max-sm:pb-4 max-sm:rounded-b-dialog">
          {failure ? (
            <p role="alert" className="mr-auto min-w-0 flex-1 basis-40 text-[12.5px] leading-[1.5] text-red-text">
              {failure}
            </p>
          ) : (
            !isOwn && (
              <Button
                type="button"
                variant="ghost"
                disabled={saving}
                className="mr-auto -ml-2 px-2"
                onClick={() => {
                  setTab('monster')
                  setFace(own)
                  // This button goes; the next step is the one that applies it.
                  window.requestAnimationFrame(() => use.current?.focus())
                }}
              >
                {text.backToOwn}
              </Button>
            )
          )}
          <Button type="button" variant="secondary" onClick={onClose}>
            {t.common.cancel}
          </Button>
          <Button ref={use} type="button" disabled={!changed || saving} aria-label={saving ? text.saving : undefined} onClick={() => void submit()} className="relative">
            <span className={cn(saving && 'invisible')}>{text.save}</span>
            {saving && <Spinner className="absolute border-cta-fg/30 border-t-cta-fg" />}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
