import type { Parent, Root } from 'mdast'
import type { VFile } from 'vfile'

// Raw HTML stays text in replies, with one exception: a bare <br>, <br/> or <br /> (any case, no attributes) becomes a line break.
// Writers use it to put several lines in one GFM table cell, which cannot hold a newline. An HTML block made only of such tags
// (a <br> on its own line) becomes that many breaks. Code never holds html nodes, so <br> inside code stays literal.
const ONLY_BREAK_TAGS = /^\s*(?:<br\s*\/?>\s*)+$/i
const BREAK_TAG = /<br\s*\/?>/gi
// The start of a break tag still being typed at the very end of a streaming reply.
const PARTIAL_BREAK_TAG = /<(?:b(?:r\s*\/?)?)?$/i

export function remarkBreakTags({ streaming = false }: { streaming?: boolean } = {}) {
  return (tree: Root, file: VFile) => {
    const visit = (parent: Parent) => {
      for (let i = 0; i < parent.children.length; i++) {
        const node = parent.children[i]!
        if (node.type === 'html' && ONLY_BREAK_TAGS.test(node.value)) {
          const breaks = node.value.match(BREAK_TAG)!.map(() => ({ type: 'break' as const }))
          parent.children.splice(i, 1, ...breaks)
          i += breaks.length - 1
        } else if ('children' in node) {
          visit(node)
        }
      }
    }
    visit(tree)
    if (streaming) holdBackPartialTag(tree, String(file.value ?? ''))
  }
}

// While a reply streams, a half-typed tag at its end (<, <b, <br, <br /) is left out until the next chunk shows what it is, so
// "<br" does not flash as text just before it becomes a line break. Only plain text that ends exactly where the reply ends is
// shortened: code, and anything a closing delimiter follows, is left alone.
function holdBackPartialTag(tree: Root, source: string) {
  const end = source.trimEnd()
  const partial = PARTIAL_BREAK_TAG.exec(end)?.[0]
  if (!partial) return
  let parent: Parent = tree
  for (;;) {
    const last = parent.children.at(-1)
    if (!last) return
    if (last.type === 'text') {
      if (last.position?.end.offset !== end.length || !last.value.endsWith(partial)) return
      last.value = last.value.slice(0, -partial.length)
      if (!last.value) parent.children.pop()
      return
    }
    if (!('children' in last)) return
    parent = last
  }
}
