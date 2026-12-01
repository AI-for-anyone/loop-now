import { expect, it } from 'vitest'
import { mermaidKind } from './mermaid-kind'

it('names the kind of diagram from the first keyword of the source', () => {
  const cases: Array<[string, ReturnType<typeof mermaidKind>]> = [
    ['flowchart TD\n A-->B', 'flowchart'],
    ['flowchart-elk LR\n A-->B', 'flowchart'],
    ['graph LR\n A-->B', 'flowchart'],
    ['sequenceDiagram\n A->>B: Hi', 'sequence'],
    ['classDiagram\n class A', 'class'],
    ['classDiagram-v2\n class A', 'class'],
    ['stateDiagram-v2\n [*] --> A', 'state'],
    ['stateDiagram\n [*] --> A', 'state'],
    ['erDiagram\n A ||--o{ B : has', 'er'],
    ['gantt\n title Plan', 'gantt'],
    ['pie title Pets\n "Dogs" : 3', 'pie'],
    ['pie\n "Dogs" : 3', 'pie'],
    ['mindmap\n  root', 'mindmap'],
    ['timeline\n 2024 : Start', 'timeline'],
    ['journey\n title Day', 'other'],
    ['quadrantChart\n x-axis Low --> High', 'other'],
    ['flowchartish\n A', 'other'],
    ['', 'other'],
  ]
  for (const [source, kind] of cases) expect(mermaidKind(source), source).toBe(kind)
})

it('skips blank lines, comments, init directives and front matter before the keyword', () => {
  expect(mermaidKind('\n\n  %% a comment\n%%{init: {"theme": "dark"}}%%\n  sequenceDiagram\n A->>B: Hi')).toBe('sequence')
  expect(mermaidKind('---\ntitle: Pipeline\nconfig:\n  look: classic\n---\nflowchart LR\n A-->B')).toBe('flowchart')
  expect(mermaidKind('%%{\n  init: {"theme": "forest"}\n}%%\npie\n "a" : 1')).toBe('pie')
})
