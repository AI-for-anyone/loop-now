import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { ScrollRuler } from '@/components/PrecisionRuler'
import { Button } from '@/components/ui/button'
import { Markdown } from '@/features/chat/Markdown'
import { decodePercent, type ReplyFolderContext } from '@/features/chat/local-images'
import { CodeView } from '@/features/folders/CodeView'
import { parentOf } from '@/features/folders/folder-source'
import { t } from '@/i18n'
import type { PanelFile } from '../types'

// Above this a document is shown as its source first: laying out a 5 MiB list froze the page for most of a minute.
const LARGE_BYTES = 1 << 20

// The name a heading is linked by (#the-name), as on GitHub: its text in lower case, without punctuation, with - for spaces.
const headingName = (text: string) => text.trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '').replace(/\s/g, '-')

// The element a #fragment of the document names: a footnote by its id, or a heading by its text (the second one of a name ends in -1).
function sectionOf(root: HTMLElement, fragment: string): Element | null {
  const name = decodePercent(fragment)
  const byId = [...root.querySelectorAll('[id]')].find((element) => element.id === fragment || element.id === name)
  if (byId) return byId
  const seen = new Map<string, number>()
  for (const heading of root.querySelectorAll('h1, h2, h3, h4, h5, h6')) {
    const base = headingName(heading.textContent ?? '')
    const count = seen.get(base) ?? 0
    seen.set(base, count + 1)
    if ((count ? `${base}-${count}` : base) === name.toLowerCase()) return heading
  }
  return null
}

export function MarkdownViewer({ file, revision, text, size }: { file: PanelFile; revision: string; text: string; size: number }) {
  const [anyway, setAnyway] = useState(false)
  if (size > LARGE_BYTES && !anyway) {
    return (
      <>
        <div role="note" className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b border-hairline bg-surface-subtle px-4 py-2 text-[12.5px] text-ink-700">
          <span className="min-w-0">{t.fileViewers.markdown.large(t.folders.size(size))}</span>
          <Button variant="secondary" size="xs" className="shrink-0" onClick={() => setAnyway(true)}>{t.fileViewers.markdown.anyway}</Button>
        </div>
        <CodeView path={file.path} text={text} />
      </>
    )
  }
  return <Document file={file} revision={revision} text={text} />
}

function Document({ file, revision, text }: { file: PanelFile; revision: string; text: string }) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const folder = useMemo<ReplyFolderContext>(
    () => ({ ...file.folder, document: { directory: parentOf(file.path), revision } }),
    [file.folder, file.path, revision],
  )

  const goTo = (fragment: string) => {
    if (scrollRef.current && fragment) sectionOf(scrollRef.current, fragment)?.scrollIntoView({ block: 'start' })
  }
  // The section the link to this document named.
  useEffect(() => goTo(/#(.+)$/.exec(file.suffix)?.[1] ?? ''), [file.suffix])

  // A link to a section moves this document only: the address of the console's page stays, and with it the panel.
  const onClick = (event: MouseEvent) => {
    const link = (event.target as Element).closest('a[href^="#"]')
    if (!link || event.metaKey || event.ctrlKey || event.shiftKey) return
    event.preventDefault()
    goTo(link.getAttribute('href')!.slice(1))
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      <div ref={scrollRef} onClick={onClick} className="min-h-0 flex-1 overflow-y-auto px-6 py-5 text-[14.5px]">
        <Markdown text={text} leadLabels={false} folder={folder} />
      </div>
      <ScrollRuler targetRef={scrollRef} />
    </div>
  )
}
