// Where the person is reading: the piece of text at the top edge of the conversation. When the conversation gets narrower or wider (a
// page opens beside it, the splitter is dragged), the text above wraps anew and the same scrollTop shows something else.
export interface ReadingPlace {
  // The elements around the text at the top edge, the outermost first: when an inner one is drawn anew, the next outer one still tells.
  marks: { element: Element; share: number; below: number }[]
}

const height = (rect: DOMRect) => rect.bottom - rect.top

export function readingPlace(area: HTMLElement, content: HTMLElement): ReadingPlace | null {
  const edge = area.getBoundingClientRect().top
  const marks: ReadingPlace['marks'] = []
  let parent: Element = content
  for (;;) {
    const element = Array.from(parent.children).find((child) => child.getBoundingClientRect().bottom > edge)
    // Within a line of text (a link, bold words) there is nothing more to find.
    if (!element || getComputedStyle(element).display.startsWith('inline')) break
    const rect = element.getBoundingClientRect()
    const above = edge - rect.top
    // Taller text keeps the share that is above the edge; what starts below the edge keeps its distance.
    marks.push(above > 0 ? { element, share: above / height(rect), below: 0 } : { element, share: 0, below: -above })
    if (above <= 0) break
    parent = element
  }
  return marks.length > 0 ? { marks } : null
}

// An element and how far its top is to be from the top edge.
export interface HeldElement {
  element: Element
  top: number
}

// What to hold, at the present width, so that the place shows as it was; null when nothing of it is left.
export function heldAt(area: HTMLElement, place: ReadingPlace): HeldElement | null {
  const mark = place.marks.findLast(({ element }) => area.contains(element))
  return mark ? { element: mark.element, top: mark.below - mark.share * height(mark.element.getBoundingClientRect()) } : null
}

// The scrollTop that puts it there; null when it is gone.
export function scrollTopOf(area: HTMLElement, held: HeldElement): number | null {
  if (!area.contains(held.element)) return null
  return area.scrollTop + held.element.getBoundingClientRect().top - area.getBoundingClientRect().top - held.top
}
