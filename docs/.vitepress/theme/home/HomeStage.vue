<script setup lang="ts">
// The top of the page: the headline and the section about the agents, in front of one canvas that stays in place while
// they scroll past. The mark (mark3d.ts) comes together when the page opens, stands apart in its five parts, each with
// an agent's name, beside the agents section, and closes again before the canvas scrolls away.
//
// The text is in the page's HTML and never waits for the 3D: its script is fetched after the page has started. Without
// WebGL (or with only a slow, software one) a picture of the mark takes its place, and someone who asked for less motion
// gets still frames.
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { withBase } from 'vitepress'
import type { Mark, MarkState } from './mark3d'

defineProps<{ names: string[] }>()

const stage = ref<HTMLElement | null>(null)
const canvas = ref<HTMLCanvasElement | null>(null)
const labels = ref<HTMLElement[]>([])
const flat = ref(false)

let mark: Mark | null = null
let left = false
let calm = false
const undo: (() => void)[] = []

const ramp = (value: number, from: number, to: number) => {
  const t = Math.max(0, Math.min(1, (value - from) / (to - from)))
  return t * t * (3 - 2 * t)
}
const mix = (a: number, b: number, t: number) => a + (b - a) * t

/** Height of the bar at the top of the page. */
const BAR = 68

/** What the scroll position asks of the mark. */
function wanted(): MarkState {
  const box = stage.value!.getBoundingClientRect()
  const width = window.innerWidth
  const height = window.innerHeight
  const passed = -box.top / height
  const over = ramp(passed, 0.15, 0.95)
  // The section's own scroll, up to where the canvas leaves with it.
  const end = (box.height - height) / height
  const apart = calm ? (passed > 0.5 ? 1 : 0) : ramp(passed, 0.25, 0.95) * (1 - ramp(passed, end - 0.42, end - 0.02))
  if (width < 960 && height <= 560) {
    // A phone on its side: the mark on the right, the words on the left (home.css has the same two limits).
    return { apart, x: 0.55, y: -0.1, size: mix(0.6, 0.38, over), turn: mix(-0.5, 0.38, over), tilt: 0.18 }
  }
  if (width < 960) {
    // One column: the mark above, the words below. Standing apart, the parts fill what the bar at the top and the
    // section's heading leave free.
    const fit = Math.min(1, (width * 1.5) / height)
    const hold = stage.value!.querySelector('.lnh-agents-hold')!
    const heading = hold.querySelector('h2')!.getBoundingClientRect().top - hold.getBoundingClientRect().top
    const free = (heading - BAR) / height
    const middle = BAR / height + Math.min(free, 0.4) / 2
    return { apart, x: 0.04, y: mix(0.44, 1 - 2 * middle, over), size: mix(0.32 * fit, Math.min(0.2 * fit, free / 1.7), over), turn: mix(-0.5, 0.38, over), tilt: 0.18 }
  }
  const fit = Math.min(1, width / height / 1.55)
  return { apart, x: mix(0.46, 0.44, over), y: mix(-0.02, -0.04, over), size: mix(0.6, 0.35, over) * fit, turn: mix(-0.52, 0.4, over), tilt: mix(0.2, 0.14, over) }
}

// Where each name goes from its part's middle: a share of the mark's size to the right and down.
const beside: [number, number][] = [
  [0, -0.36],
  [-0.44, -0.2],
  [-0.4, 0.34],
  [0.3, 0.42],
  [0.32, 0.02]
]

function place(parts: { x: number; y: number }[], apart: number) {
  const reach = wanted().size * window.innerHeight
  const shown = String(Math.max(0, Math.min(1, (apart - 0.55) / 0.35)))
  labels.value.forEach((label, i) => {
    const part = parts[i]
    if (!part) return
    label.style.opacity = shown
    label.style.transform = `translate(${(part.x + beside[i]![0] * reach).toFixed(1)}px, ${(part.y + beside[i]![1] * reach).toFixed(1)}px) translate(-50%, -50%)`
  })
}

function follow() {
  if (!mark) return
  mark.set(wanted())
  if (calm) mark.still()
  // In one column the headline scrolls over the mark: it steps back until the next section is in place.
  const passed = -stage.value!.getBoundingClientRect().top / window.innerHeight
  canvas.value!.style.opacity = window.innerWidth < 960 && window.innerHeight > 560 ? String(1 - ramp(passed, 0.06, 0.34) + ramp(passed, 0.74, 0.98)) : ''
}

onMounted(async () => {
  calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const { createMark } = await import('./mark3d')
  if (left || !canvas.value) return
  mark = createMark(canvas.value, { state: wanted(), assemble: !calm && window.scrollY < window.innerHeight * 0.4, still: calm, onParts: place, onLost: () => (flat.value = true) })
  if (!mark) {
    flat.value = true
    return
  }
  follow()
  const listen = (type: string, run: (event: Event) => void) => {
    window.addEventListener(type, run, { passive: true })
    undo.push(() => window.removeEventListener(type, run))
  }
  listen('scroll', follow)
  listen('resize', follow)
  if (!calm && window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
    listen('pointermove', (event) => {
      const { clientX, clientY } = event as PointerEvent
      mark?.point((clientX / window.innerWidth) * 2 - 1, 1 - (clientY / window.innerHeight) * 2)
    })
  }
})
onBeforeUnmount(() => {
  left = true
  for (const stop of undo) stop()
  mark?.destroy()
})
</script>

<template>
  <div ref="stage" class="lnh-stage">
    <div class="lnh-stage-back" aria-hidden="true">
      <div class="lnh-stage-view">
        <img v-if="flat" class="lnh-stage-flat" :src="withBase('/home/mark.webp')" alt="" width="900" height="900" />
        <canvas v-else ref="canvas"></canvas>
        <span v-for="name in names" :key="name" ref="labels" class="lnh-part">{{ name }}</span>
      </div>
    </div>
    <slot />
  </div>
</template>
