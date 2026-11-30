import type { Schemas } from '@/api/client'
import { cn } from '@/lib/utils'

type DiffLineKind = 'path' | 'note' | 'hunk' | 'add' | 'remove' | 'context' | 'blank'

interface DiffLine {
  kind: DiffLineKind
  text: string
}

// Unknown file_change shapes fall back to indented JSON on the server; render those as a plain code block.
function isJsonFallback(detail: string): boolean {
  const first = detail.replace(/\r\n/g, '\n').split('\n', 1)[0]?.trim() ?? ''
  return first === '{' || first === '[' || first === '{}' || first === '[]'
}

// Classify lines of a file_change detail (see PermissionRequest.detail in api/openapi.yaml): one block per file
// separated by an empty line, starting with the path, optional notes, @@ part/hunk headers, and -, + or space lines.
function classifyFileChangeLines(detail: string): DiffLine[] {
  const rawLines = detail.replace(/\r\n/g, '\n').split('\n')
  const result: DiffLine[] = []
  let blockStart = true
  for (const text of rawLines) {
    if (text === '') {
      result.push({ kind: 'blank', text })
      blockStart = true
      continue
    }
    if (text.startsWith('+')) {
      result.push({ kind: 'add', text })
      blockStart = false
    } else if (text.startsWith('-')) {
      result.push({ kind: 'remove', text })
      blockStart = false
    } else if (text.startsWith('@@')) {
      result.push({ kind: 'hunk', text })
      blockStart = false
    } else if (text.startsWith(' ')) {
      result.push({ kind: 'context', text })
      blockStart = false
    } else if (text.startsWith('… ')) {
      result.push({ kind: 'note', text })
      blockStart = false
    } else if (blockStart) {
      result.push({ kind: 'path', text })
      blockStart = false
    } else {
      result.push({ kind: 'note', text })
    }
  }
  return result
}

const lineClass: Record<Exclude<DiffLineKind, 'blank'>, string> = {
  path: 'border-l-transparent pb-0.5 font-semibold text-diff-fg',
  note: 'border-l-transparent text-diff-muted',
  hunk: 'border-l-transparent bg-diff-hunk-bg text-diff-hunk-fg',
  add: 'border-l-diff-add-fg bg-diff-add-bg text-diff-add-fg',
  remove: 'border-l-diff-del-fg bg-diff-del-bg text-diff-del-fg',
  context: 'border-l-transparent text-diff-fg',
}

// The scrollable detail body of a permission request card: colored diff lines for file changes, plain monospace text for
// commands, generic tools and JSON fallbacks.
export function PermissionDetail({ kind, detail }: { kind: Schemas['PermissionRequest']['kind']; detail: string }) {
  if (kind !== 'file_change' || isJsonFallback(detail)) {
    return (
      <pre className="max-h-60 min-w-0 overflow-auto rounded-input border border-code-border bg-code-bg px-3.5 py-2.5 font-mono text-[13.5px] leading-[1.55] whitespace-pre-wrap text-code-fg [overflow-wrap:anywhere]">
        {detail}
      </pre>
    )
  }
  const lines = classifyFileChangeLines(detail)
  return (
    <pre
      data-diff=""
      className="max-h-60 min-w-0 overflow-auto rounded-input border border-diff-border bg-diff-bg py-2 font-mono text-[13.5px] leading-[1.55] whitespace-pre-wrap text-diff-fg [overflow-wrap:anywhere]"
    >
      {lines.map((line, index) =>
        line.kind === 'blank' ? (
          <span key={index} data-diff-line="blank" aria-hidden="true" className="my-1.5 block border-t border-diff-border" />
        ) : (
          <span
            key={index}
            data-diff-line={line.kind}
            className={cn(
              'block min-h-[1.55em] border-l-2 pr-3.5 pl-3',
              lineClass[line.kind],
              line.kind === 'note' && line.text.startsWith('… ') && 'pt-1',
            )}
          >
            {line.text}
          </span>
        ),
      )}
    </pre>
  )
}
