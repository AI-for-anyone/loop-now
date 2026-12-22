import { useEffect, useRef, useState, type FormEvent } from 'react'
import { MoveHorizontal, ZoomIn, ZoomOut } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Pending } from '@/features/folders/FolderContent'
import { t } from '@/i18n'
import type { PanelFile } from '../types'
import { newest } from './newest'
import { isLocked, openPdf, type PdfPlace, type PdfView } from './pdf-view'
import { ViewerNote } from './ViewerNote'

const linkOf = (suffix: string) => /#(.+)$/.exec(suffix)?.[1] ?? ''

// A PDF, drawn by pdf.js as wide as the panel. A new version is opened and drawn out of sight, then takes the place of the old one.
export function PdfViewer({ file, bytes }: { file: PanelFile; bytes: ArrayBuffer }) {
  const hostRef = useRef<HTMLDivElement>(null)
  const show = useRef<(bytes: ArrayBuffer) => void>(undefined)
  const link = linkOf(file.suffix)
  const linkRef = useRef(link)
  const [view, setView] = useState<PdfView | null>(null)
  const [place, setPlace] = useState<PdfPlace>({ page: 1, scale: 1, fit: true })
  const [problem, setProblem] = useState<'broken' | 'locked' | null>(null)

  useEffect(() => {
    const closing = new AbortController()
    let current: PdfView | null = null
    show.current = newest(async (wanted) => {
      if (closing.signal.aborted) return
      try {
        const next = await openPdf(hostRef.current!, wanted, { like: current, link: current ? '' : linkRef.current, signal: closing.signal, onPlace: setPlace })
        if (closing.signal.aborted) return next.destroy()
        next.reveal()
        current?.destroy()
        current = next
        setView(next)
        setPlace(next.place())
        setProblem(null)
      } catch (error) {
        if (!closing.signal.aborted) setProblem(isLocked(error) ? 'locked' : 'broken')
      }
    })
    return () => {
      closing.abort()
      current?.destroy()
    }
  }, [])

  useEffect(() => show.current?.(bytes), [bytes])

  useEffect(() => {
    if (linkRef.current === link) return
    linkRef.current = link
    if (link) view?.goToLink(link)
  }, [link, view])

  return (
    <>
      {view && <Controls view={view} place={place} />}
      {view && problem && (
        <p role="note" className="shrink-0 border-b border-hairline bg-surface-subtle px-4 py-2 text-[12.5px] text-ink-700">
          {problem === 'locked' ? t.fileViewers.pdf.locked : t.fileViewers.pdf.stale}
        </p>
      )}
      <div ref={hostRef} className={view ? 'relative min-h-0 flex-1' : 'invisible absolute inset-0'} />
      {!view && (problem ? <ViewerNote>{t.fileViewers.pdf[problem]}</ViewerNote> : <Pending />)}
    </>
  )
}

function Controls({ view, place }: { view: PdfView; place: PdfPlace }) {
  // What is being typed; null shows the page in view.
  const [draft, setDraft] = useState<string | null>(null)
  const go = (event?: FormEvent) => {
    event?.preventDefault()
    if (draft !== null && /^\d+$/.test(draft.trim())) view.goTo(Math.min(Math.max(Number(draft), 1), view.pages))
    setDraft(null)
  }
  const texts = t.fileViewers.pdf
  return (
    <div role="group" aria-label={texts.controls} className="flex shrink-0 items-center gap-1 border-b border-hairline px-3 py-1.5 text-[12.5px] text-ink-700 tabular-nums">
      <form onSubmit={go} className="flex items-center gap-1.5">
        <Input
          aria-label={texts.page}
          inputMode="numeric"
          autoComplete="off"
          value={draft ?? String(place.page)}
          onFocus={(event) => event.target.select()}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => go()}
          className="h-7 w-12 px-1 text-center text-[12.5px]"
        />
        <span className="whitespace-nowrap">{texts.pages(view.pages)}</span>
      </form>
      <span className="flex-1" />
      <Button variant="ghost" size="icon-sm" aria-label={texts.zoomOut} title={texts.zoomOut} onClick={() => view.zoom(-1)}><ZoomOut /></Button>
      <span className="w-11 text-center">{Math.round(place.scale * 100)}%</span>
      <Button variant="ghost" size="icon-sm" aria-label={texts.zoomIn} title={texts.zoomIn} onClick={() => view.zoom(1)}><ZoomIn /></Button>
      <Button variant="ghost" size="icon-sm" aria-label={texts.fitWidth} title={texts.fitWidth} aria-pressed={place.fit} className="aria-pressed:bg-surface-hover aria-pressed:text-ink" onClick={() => view.fitWidth()}><MoveHorizontal /></Button>
    </div>
  )
}
