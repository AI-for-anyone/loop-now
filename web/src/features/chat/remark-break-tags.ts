import type { Parent, Root } from 'mdast'
import { htmlFlow } from 'micromark-core-commonmark'
import type { Code, Construct, State } from 'micromark-util-types'
import type {} from 'remark-parse'
import type { Processor } from 'unified'
import type { VFile } from 'vfile'

// Raw HTML stays text in replies, with one exception: exactly <br>, <br/> or <br /> (any case) becomes a line break. Writers use
// it to put several lines in one GFM table cell, which cannot hold a newline. Code never holds html nodes, so <br> inside code
// stays literal, and any other spelling (<br >, <br class="x">, </br>) stays text.
const BREAK_TAG = /^<br(?: ?\/)?>$/i
// The start of a break tag still being typed at the very end of a streaming reply.
const PARTIAL_BREAK_TAG = /<(?:b(?:r(?: ?\/?)?)?)?$/i

const LESS_THAN = 60
const GREATER_THAN = 62
const SLASH = 47
const SPACE = 32
const isSpaceOrTab = (code: Code) => code === SPACE || code === -2 || code === -1
const isLineEnd = (code: Code) => code === null || code < -2

// A line holding only a break tag (spaces after it allowed).
const breakTagLine: Construct = {
  partial: true,
  tokenize(effects, ok, nok) {
    const char = (lower: number, next: State): State => (code) => {
      if (code !== lower && code !== lower - 32) return nok(code)
      effects.consume(code)
      return next
    }
    const after: State = (code) => {
      if (isSpaceOrTab(code)) {
        effects.consume(code)
        return after
      }
      if (!isLineEnd(code)) return nok(code)
      effects.exit('htmlFlowData')
      return ok(code)
    }
    const close: State = (code) => {
      if (code !== GREATER_THAN) return nok(code)
      effects.consume(code)
      return after
    }
    const slash: State = (code) => {
      if (code !== SLASH) return nok(code)
      effects.consume(code)
      return close
    }
    const afterName: State = (code) => {
      if (code === GREATER_THAN) return close(code)
      if (code !== SLASH && code !== SPACE) return nok(code)
      effects.consume(code)
      return code === SLASH ? close : slash
    }
    return (code) => {
      if (code !== LESS_THAN) return nok(code)
      effects.enter('htmlFlowData')
      effects.consume(code)
      return char(98, char(114, afterName))
    }
  },
}

// CommonMark makes a line that starts with a complete tag an HTML block that runs to the next blank line, so "<br>" on its own line
// would swallow the lines after it as raw text. A line holding only a break tag is not an HTML block here: it stays in a paragraph,
// where it is an inline tag, and the lines after it stay Markdown. Every other HTML block is parsed as before.
const htmlFlowExceptBreakTag: Construct = {
  ...htmlFlow,
  name: 'htmlFlowExceptBreakTag',
  tokenize(effects, ok, nok) {
    const html = htmlFlow.tokenize.call(this, effects, ok, nok)
    return (code) => effects.check(breakTagLine, nok, html)(code)
  },
}

export function remarkBreakTags(this: Processor, { streaming = false }: { streaming?: boolean } = {}) {
  const data = this.data()
  ;(data.micromarkExtensions ??= []).push({ disable: { null: ['htmlFlow'] }, flow: { [LESS_THAN]: htmlFlowExceptBreakTag } })

  return (tree: Root, file: VFile) => {
    const visit = (parent: Parent) => {
      parent.children.forEach((node, i) => {
        if (node.type === 'html' && BREAK_TAG.test(node.value)) parent.children[i] = { type: 'break' }
        else if ('children' in node) visit(node)
      })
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
