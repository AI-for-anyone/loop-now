import { useEffect, useState } from 'react'
import { t } from '@/i18n'
import { copyText } from '@/lib/clipboard'
import { useCopiedFlag } from '@/lib/use-copied-flag'
import { useTheme } from '@/theme/store'
import { MermaidEnlarged } from './MermaidEnlarged'
import { mermaidKind } from './mermaid-kind'
import { renderMermaid, type MermaidDrawing } from './mermaid-renderer'

// The smallest share of its natural width a diagram shrinks to in the reply column; narrower columns scroll it sideways.
const minShrink = 0.7

// A Mermaid diagram in a reply: a card named by the kind of diagram, with the drawing at its natural size, and buttons to read the
// source in its place, copy it, or enlarge the drawing. While the block streams, or when it cannot be drawn, the card shows the source.
export function MermaidBlock({ source, pending }: { source: string; pending: boolean }) {
  const { skin, resolvedTheme } = useTheme()
  const [result, setResult] = useState<{ source: string; drawing?: MermaidDrawing; failed?: boolean } | null>(null)
  const [showSource, setShowSource] = useState(false)
  const [copied, flashCopied] = useCopiedFlag()
  useEffect(() => {
    if (pending) return
    let active = true
    const timer = setTimeout(() => {
      void renderMermaid(source, { skin, resolvedTheme }).then(
        drawing => { if (active) setResult({ source, drawing }) },
        () => { if (active) setResult({ source, failed: true }) },
      )
    }, 300)
    return () => { active = false; clearTimeout(timer) }
  }, [source, pending, skin, resolvedTheme])

  // Source changes synchronously hide the previous diagram, before effects or async work run.
  const current = !pending && result?.source === source ? result : null
  const drawing = current?.drawing
  const kind = t.chat.mermaid.kinds[mermaidKind(source)]
  const counts = drawing?.boxes !== undefined && drawing.lines !== undefined ? t.chat.mermaid.counts(drawing.boxes, drawing.lines) : undefined
  const copy = async () => {
    const ok = await copyText(source)
    if (!ok) return
    flashCopied()
  }
  const code = <div className="mermaid-card-code bg-code-bg text-code-fg"><pre><code className="language-mermaid">{source}</code></pre></div>
  return <section className="mermaid-card" aria-label={kind}>
    <div className="mermaid-card-head">
      <span className="mermaid-card-tag">{kind}</span>
      {counts && <span className="mermaid-card-meta">{counts}</span>}
      <span className="flex-1" />
      {drawing && <button type="button" className="mermaid-card-button" onClick={() => setShowSource(shown => !shown)}>
        {showSource ? t.chat.mermaid.showDiagram : t.chat.mermaid.showSource}
      </button>}
      <button type="button" className="mermaid-card-button" onClick={() => void copy()}>{copied ? t.common.copied : t.chat.mermaid.copy}</button>
      {drawing && <MermaidEnlarged
        drawing={drawing}
        title={kind}
        meta={counts}
        trigger={<button type="button" className="mermaid-card-button">{t.chat.mermaid.enlarge}</button>}
      />}
    </div>
    {drawing
      ? showSource
        ? code
        : <div className="mermaid-card-canvas overflow-x-auto px-3.5 py-[18px]">
          <div
            className="mermaid-drawing mx-auto"
            data-mermaid-diagram
            style={{ width: '100%', maxWidth: `${drawing.width}px`, minWidth: `${Math.round(drawing.width * minShrink * 100) / 100}px` }}
            dangerouslySetInnerHTML={{ __html: drawing.svg }}
          />
        </div>
      : <>
        <p className="mermaid-card-status" role="status">{current?.failed ? t.chat.mermaid.failed : pending ? t.chat.mermaid.streaming : t.chat.mermaid.rendering}</p>
        {code}
      </>}
  </section>
}
