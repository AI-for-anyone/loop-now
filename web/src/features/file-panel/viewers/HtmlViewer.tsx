import { useEffect, useRef, useState } from 'react'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { decodePercent } from '@/features/chat/local-images'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import type { PanelFile } from '../types'
import { ViewerNote } from './ViewerNote'

// The frame's name tells the script the server adds to the page (internal/server/httpapi/folder_raw_frame.js) that it is in the preview.
const FRAME_NAME = 'loop-now-preview'
// A new version takes over when it has loaded, or after this long: a page may wait for another server for a minute.
const PATIENCE_MS = 2500
// A page that goes on asking while the question is open, which a person cannot do, gets no new one for this long after the answer: there
// is always time to get out.
const QUIET_MS = 1000

// The address in a message of the added script. The page itself can send such a message too: all it gets is a question to the person.
function askedAddress(data: unknown): URL | null {
  if (typeof data !== 'object' || data === null) return null
  const { type, url } = data as Record<string, unknown>
  if (type !== 'loop-now:leave' || typeof url !== 'string' || !URL.canParse(url)) return null
  const address = new URL(url)
  return ['http:', 'https:', 'mailto:'].includes(address.protocol) ? address : null
}

// What the question calls an address in the page at src: a file of a folder by its name, a site by its host.
function nameOf(address: URL, src: string): string {
  if (address.protocol === 'mailto:') return decodePercent(address.pathname)
  const file = address.origin === new URL(src, window.location.href).origin && /\/raw\/(?:.*\/)?([^/]+)$/.exec(address.pathname)?.[1]
  return file ? decodePercent(file) : address.host
}

export function HtmlViewer({ file, revision }: { file: PanelFile; revision: string }) {
  return <PageFrame src={file.rawURL + file.suffix} title={file.name} revision={revision} className="bg-white" />
}

// A web page of a folder, running in a frame. It cannot touch the console: the sandbox makes it an origin of its own, and the console's
// policy (frame-src 'self', internal/server/webui) keeps the frame from showing another site. A link that is not to another page of the
// folder asks the person.
export function PageFrame({ src, title, revision = '', className }: { src: string; title: string; revision?: string; className?: string }) {
  const [attempt, setAttempt] = useState(0)
  const wanted = `${revision}\n${attempt}\n${src}`
  const [shown, setShown] = useState({ id: wanted, src })
  // The version whose page sent itself away, and where to.
  const [left, setLeft] = useState<{ id: string; site: string } | null>(null)
  const [question, setQuestion] = useState<URL | null>(null)
  const area = useRef<HTMLDivElement>(null)
  const asking = useRef({ open: false, pushy: false, quietUntil: 0 })
  const stopped = useRef<{ site: string; at: number } | null>(null)

  useEffect(() => {
    if (shown.id === wanted) return
    const timer = setTimeout(() => setShown({ id: wanted, src }), PATIENCE_MS)
    return () => clearTimeout(timer)
  }, [shown.id, wanted, src])

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const frames = [...(area.current?.querySelectorAll('iframe') ?? [])]
      if (!event.source || !frames.some((frame) => frame.contentWindow === event.source)) return
      const address = askedAddress(event.data)
      if (!address) return
      if (asking.current.open) asking.current.pushy = true
      else if (performance.now() >= asking.current.quietUntil) {
        asking.current = { open: true, pushy: false, quietUntil: 0 }
        setQuestion(address)
      }
    }
    // The browser stopped a frame of the console from going to another site; its error page loads in that frame right after.
    const onStopped = (event: SecurityPolicyViolationEvent) => {
      if (event.effectiveDirective === 'frame-src') stopped.current = { site: event.blockedURI, at: event.timeStamp }
    }
    window.addEventListener('message', onMessage)
    document.addEventListener('securitypolicyviolation', onStopped)
    return () => {
      window.removeEventListener('message', onMessage)
      document.removeEventListener('securitypolicyviolation', onStopped)
    }
  }, [])

  const onLoad = (id: string, at: number) => {
    if (stopped.current && at - stopped.current.at < 1000) setLeft({ id, site: stopped.current.site })
    stopped.current = null
    if (id === wanted) setShown({ id, src })
  }
  const closeQuestion = () => {
    asking.current = { open: false, pushy: false, quietUntil: asking.current.pushy ? performance.now() + QUIET_MS : 0 }
    setQuestion(null)
  }

  if (left?.id === wanted) {
    return (
      <ViewerNote action={<Button variant="secondary" size="xs" onClick={() => setAttempt((count) => count + 1)}>{t.fileViewers.page.again}</Button>}>
        {t.fileViewers.page.left(left.site)}
      </ViewerNote>
    )
  }
  const next = { id: wanted, src }
  const frames = shown.id === wanted || left?.id === shown.id ? [next] : [shown, next]
  const visible = frames[0]!.id
  return (
    <div ref={area} className={cn('relative min-h-0 w-full flex-1 overflow-hidden', className)}>
      {frames.map((frame) => (
        <iframe
          key={frame.id}
          name={FRAME_NAME}
          title={title}
          src={frame.src}
          // Forms for the page's own scripts: without it their submit handlers never run. Never allow-same-origin.
          sandbox="allow-scripts allow-forms"
          onLoad={(event) => onLoad(frame.id, event.timeStamp)}
          className="absolute inset-0 size-full border-0"
          style={frame.id === visible ? undefined : { visibility: 'hidden' }}
        />
      ))}
      <LeaveQuestion address={question} src={src} onClose={closeQuestion} />
    </div>
  )
}

function LeaveQuestion({ address, src, onClose }: { address: URL | null; src: string; onClose: () => void }) {
  // The address stays while the dialog closes.
  const [last, setLast] = useState(address)
  if (address && address !== last) setLast(address)
  const copy = t.fileViewers.page
  return (
    <AlertDialog open={address !== null} onOpenChange={(open) => !open && onClose()}>
      {last && (
        <AlertDialogContent kind="confirm" className="data-[size=default]:sm:max-w-[470px]" paperClassName="gap-3.5">
          <AlertDialogHeader className="gap-3">
            <AlertDialogTitle className="pr-12 leading-[1.2] break-words">
              {last.protocol === 'mailto:' ? copy.writeTo(nameOf(last, src)) : copy.open(nameOf(last, src))}
            </AlertDialogTitle>
            <AlertDialogDescription className="text-[14.5px] leading-[1.75]">{copy.leaves}</AlertDialogDescription>
          </AlertDialogHeader>
          <p className="max-h-40 overflow-y-auto rounded-card border border-hairline bg-surface-subtle px-3 py-2 font-mono text-[12.5px] leading-5 break-all text-ink select-text">{last.href}</p>
          <AlertDialogFooter className="mt-2">
            <AlertDialogCancel>{t.common.cancel}</AlertDialogCancel>
            <Button asChild>
              <a href={last.href} target="_blank" rel="noopener noreferrer" onClick={onClose}>{copy.inBrowser}</a>
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      )}
    </AlertDialog>
  )
}
