import { useMemo, useRef } from 'react'
import { ScrollRuler } from '@/components/PrecisionRuler'
import { languageOf } from './folder-source'
import { highlightCode } from './highlight'

// Read-only code view: line numbers plus highlighting, no wrapping, long lines scroll horizontally.
export function CodeView({ path, text }: { path: string; text: string }) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const html = useMemo(() => highlightCode(text, languageOf(path)), [text, path])
  // One text for all the numbers: an element per line made a file of 100,000 lines slow.
  const numbers = useMemo(() => {
    const count = Math.max(1, text.split('\n').length - (text.endsWith('\n') ? 1 : 0))
    return Array.from({ length: count }, (_, index) => index + 1).join('\n')
  }, [text])
  return (
    <div className="relative flex min-h-0 flex-1 overflow-hidden">
      <div ref={scrollRef} className="code-view flex min-h-0 flex-1 overflow-auto bg-surface-control font-mono text-[12.5px] leading-5">
        <div aria-hidden="true" className="sticky left-0 shrink-0 border-r border-hairline bg-surface-subtle py-3 pr-3 pl-4 text-right whitespace-pre text-ink-500/70 tabular-nums select-none">
          {numbers}
        </div>
        <pre className="min-w-0 flex-1 py-3 pr-6 pl-4"><code className="hljs" dangerouslySetInnerHTML={{ __html: html }} /></pre>
      </div>
      <ScrollRuler targetRef={scrollRef} />
    </div>
  )
}
