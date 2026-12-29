export type HastNode = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: HastNode[] }

const ADDRESS = /^\/drawings\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/?(?:[?#].*)?$/i

// The drawing an address leads to, as an Agent writes it (/drawings/<id>) or as “Copy link” gives it, with this console's origin before it.
export function drawingIdOf(address: unknown): string | null {
  if (typeof address !== 'string') return null
  const { origin } = window.location
  return ADDRESS.exec(address.startsWith(`${origin}/`) ? address.slice(origin.length) : address)?.[1]?.toLowerCase() ?? null
}

const isElement = (node: HastNode, tag: string) => node.type === 'element' && node.tagName === tag
const isBlank = (node: HastNode) => node.type === 'text' && !node.value?.trim()
const textOf = (node: HastNode): string => (node.type === 'text' ? (node.value ?? '') : (node.children ?? []).map(textOf).join(''))

const imagesOf = (node: HastNode): HastNode[] => (isElement(node, 'img') ? [node] : (node.children ?? []).flatMap(imagesOf))
const card = (id: string, name: string): HastNode => ({ type: 'element', tagName: 'drawing-card', properties: { dataDrawingId: id, dataName: name }, children: [] })
const imageCard = (image: HastNode): HastNode | null => {
  const id = drawingIdOf(image.properties?.src)
  return id === null ? null : card(id, String(image.properties?.alt ?? ''))
}

// The end of a line and the beginning of one, as they stand beside a node of a paragraph.
const endsLine = (before: HastNode | undefined) => !before || isElement(before, 'br') || isElement(before, 'drawing-card') || (before.type === 'text' && /\n[ \t]*$/.test(before.value ?? ''))
const startsLine = (after: HastNode | undefined) => !after || isElement(after, 'br') || isElement(after, 'drawing-card') || (after.type === 'text' && /^[ \t]*\n/.test(after.value ?? ''))

// A card stands on lines of its own: the breaks and the empty text beside it would only be empty lines.
function trimBreaks(children: HastNode[]): HastNode[] {
  const isCard = (node: HastNode | undefined) => node !== undefined && isElement(node, 'drawing-card')
  const isGap = (node: HastNode) => isElement(node, 'br') || isBlank(node)
  const kept = children.filter((node, index) => {
    if (!isGap(node)) return true
    const before = children.slice(0, index).findLast((other) => !isGap(other))
    const after = children.slice(index + 1).find((other) => !isGap(other))
    return !isCard(before) && !isCard(after)
  })
  return kept.map((node, index) => {
    if (node.type !== 'text') return node
    let value = node.value ?? ''
    if (isCard(kept[index - 1])) value = value.trimStart()
    if (isCard(kept[index + 1])) value = value.trimEnd()
    return { ...node, value }
  })
}

// Marks the drawings a reply names: a picture whose address is a drawing's, or a link to one on a line of its own, becomes a
// <drawing-card>; any other link to one a <drawing-link>. It runs before the local files, which would take the address for a path on the
// computer. While the reply is still written, a link at its very end stays a link: words may follow it.
export function rehypeDrawings({ streaming = false }: { streaming?: boolean } = {}) {
  return (tree: HastNode) => {
    const visit = (parent: HastNode, last: boolean, lines: boolean) => {
      const children = (parent.children ?? []).flatMap((node): HastNode[] => {
        if (isElement(node, 'img')) return [imageCard(node) ?? node]
        if (!isElement(node, 'a')) return [node]
        // A card is a link itself, so it does not stand in another one.
        const cards = imagesOf(node).map(imageCard).filter((found) => found !== null)
        return cards.length > 0 ? cards : [node]
      })
      const lastIndex = children.findLastIndex((node) => !isBlank(node))
      const marked = children.map((node, index) => {
        const id = isElement(node, 'a') ? drawingIdOf(node.properties?.href) : null
        if (id === null) return node
        const written = streaming && last && index >= lastIndex
        if (lines && !written && endsLine(children[index - 1]) && startsLine(children[index + 1])) return card(id, textOf(node))
        return { ...node, tagName: 'drawing-link', properties: { dataDrawingId: id, title: node.properties?.title } }
      })
      parent.children = marked.some((node) => isElement(node, 'drawing-card')) ? trimBreaks(marked) : marked
      const end = parent.children.findLastIndex((node) => !isBlank(node))
      parent.children.forEach((node, index) => {
        if (node.type === 'element' && node.tagName !== 'pre' && node.tagName !== 'code') visit(node, last && index === end, isElement(node, 'p') && !isElement(parent, 'li'))
      })
    }
    visit(tree, true, false)
  }
}
