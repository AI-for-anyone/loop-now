// The moving eyes of Agents at work. All faces share one clock, which moves the eyes on screen four times in a round: the page is
// drawn 1.25 times a second, however many Agents work. A CSS animation, even one of four steps, has the browser work on every frame
// instead (20 faces: 6.5 % of a core against 0.6 %). Nothing runs while no working face is on screen, while the window is
// hidden, or for someone who asked for less motion.

const LEFT = 'translate(-2.6 0)'
const RIGHT = 'translate(0.6 0)'
const DOWN = 'translate(-1 1)'
const LOOKS = [LEFT, RIGHT, DOWN, RIGHT]
const HOLD_MS = [1216, 768, 704, 512]

export const ROUND_MS = HOLD_MS.reduce((sum, ms) => sum + ms, 0)

// Where working eyes look before they move, or when they may not.
export const AT_WORK = LEFT

interface Eyes {
  element: SVGGElement
  // Faces start at different points of the round, so that a list of them does not look around like one.
  offset: number
  onScreen: boolean
}

const faces = new Map<Element, Eyes>()
let observer: IntersectionObserver | null = null
let lessMotion: MediaQueryList | null = null
let clock: ReturnType<typeof setTimeout> | null = null
let step = 0
let mounted = 0

const look = ({ element, offset }: Eyes) => element.setAttribute('transform', LOOKS[(step + offset) % LOOKS.length])

function tick() {
  step = (step + 1) % LOOKS.length
  for (const eyes of faces.values()) if (eyes.onScreen) look(eyes)
  clock = setTimeout(tick, HOLD_MS[step])
}

// Starts or stops the clock, whichever fits now.
function update() {
  const run = !document.hidden && lessMotion?.matches === false && Array.from(faces.values()).some((eyes) => eyes.onScreen)
  if (run && clock === null) clock = setTimeout(tick, HOLD_MS[step])
  if (!run && clock !== null) {
    clearTimeout(clock)
    clock = null
  }
}

function seen(entries: IntersectionObserverEntry[]) {
  for (const { target, isIntersecting } of entries) {
    const eyes = faces.get(target)
    if (eyes) eyes.onScreen = isIntersecting
  }
  update()
}

// A ref for the pupils of a working face: they look around until the element goes.
export function lookAround(element: SVGGElement | null) {
  const face = element?.ownerSVGElement
  if (!element || !face || typeof IntersectionObserver === 'undefined') return
  if (faces.size === 0) {
    observer = new IntersectionObserver(seen)
    lessMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
    lessMotion.addEventListener('change', update)
    document.addEventListener('visibilitychange', update)
  }
  const eyes = { element, offset: mounted++ % LOOKS.length, onScreen: false }
  faces.set(face, eyes)
  observer?.observe(face)
  return () => {
    faces.delete(face)
    observer?.unobserve(face)
    if (faces.size === 0) {
      observer?.disconnect()
      lessMotion?.removeEventListener('change', update)
      document.removeEventListener('visibilitychange', update)
      observer = null
      lessMotion = null
    }
    update()
  }
}
