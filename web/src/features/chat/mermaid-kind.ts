export type MermaidKind = 'flowchart' | 'sequence' | 'class' | 'state' | 'er' | 'gantt' | 'pie' | 'mindmap' | 'timeline' | 'other'

// The keyword that opens each kind, matched like Mermaid's own detectors (case-sensitive, at the start of the first diagram line).
const keywords: Array<[RegExp, MermaidKind]> = [
  [/^(?:flowchart(?:-elk)?|graph)\b(?!-)/, 'flowchart'],
  [/^sequenceDiagram\b/, 'sequence'],
  [/^classDiagram(?:-v2)?\b/, 'class'],
  [/^stateDiagram(?:-v2)?\b/, 'state'],
  [/^erDiagram\b/, 'er'],
  [/^gantt\b/, 'gantt'],
  [/^pie\b/, 'pie'],
  [/^mindmap\b/, 'mindmap'],
  [/^timeline\b/, 'timeline'],
]

// Names the kind of diagram from the first keyword of the source, after any front matter, comments and %%{init}%% directives.
export function mermaidKind(source: string): MermaidKind {
  const text = source
    .replace(/^\s*---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, '')
    .replace(/%%\{[\s\S]*?\}%%/g, '')
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (line === '' || line.startsWith('%%')) continue
    return keywords.find(([pattern]) => pattern.test(line))?.[1] ?? 'other'
  }
  return 'other'
}
