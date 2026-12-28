<script setup lang="ts">
// One big task from start to end (flow.ts), drawn as a bundle of light that splits, curls back and comes together
// (flow3d.ts). This component keeps the clock, sets the steps' names over the drawing and the line below it. It runs
// only while it is in sight. The drawing's script is fetched when the section comes near; without WebGL a picture takes
// its place, and someone who asked for less motion gets one still moment.
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { withBase } from 'vitepress'
import type { HomeCopy } from './copy'
import { DONE, LENGTH, OUT, STILL, answered, captionTimes, stateOf, stepIds, steps, viewAt, worked, type AskId, type Step, type StepId, type StepState } from './flow'
import type { Flow } from './flow3d'

defineProps<{ copy: HomeCopy['tasks'] }>()

const box = ref<HTMLElement>()
const canvas = ref<HTMLCanvasElement>()
const names = ref<HTMLElement[]>([])
const icons = shallowRef<(typeof import('./cli-icons'))['cliIcons']>()
const flat = ref(false)
const ready = ref(false)

const step = (id: StepId) => steps[id] as Step

// What the words over and under the drawing say. It changes a few dozen times in a run; the names' places, on every
// frame, are set without rendering the component again.
interface Words {
  states: Record<StepId, StepState>
  caption: number
  done: number
  working: number
  asked: AskId | ''
  answered: boolean
}
function wordsAt(time: number): Words {
  const states = Object.fromEntries(stepIds.map((id) => [id, stateOf(id, time)])) as Record<StepId, StepState>
  const open = (['pick', 'launch'] as const).find((id) => states[id] === 'busy')
  return {
    states,
    caption: captionTimes.findLastIndex((from) => time >= from),
    done: worked.filter((id) => states[id] === 'done' || states[id] === 'failed').length,
    // An agent counts from the moment the work is on its way to it.
    working: new Set(worked.filter((id) => step(id).runs.some((run) => time >= run.from - 0.45 && time < run.to)).map((id) => step(id).agent)).size,
    asked: open ?? '',
    answered: !!open && time >= answered[open]
  }
}
const words = shallowRef(wordsAt(0))
const said = (w: Words) => [Object.values(w.states).join(), w.caption, w.done, w.working, w.asked, w.answered].join()
const asks = computed(() => stepIds.filter((id): id is AskId => id in answered))

let flow: Flow | null = null
let time = 0
let last = 0
let frame = 0
let sharp = 1
let slow = 0
let calm = false
let left = false
const pointer = { x: 0, y: 0, nowX: 0, nowY: 0 }
const undo: (() => void)[] = []

function paint() {
  if (!flow || !box.value) return
  const { clientWidth: width, clientHeight: height } = canvas.value!
  const view = viewAt(time, width, height)
  view.turn += pointer.nowX * 0.16
  view.tilt += pointer.nowY * 0.08
  flow.draw(time, view)

  const next = wordsAt(time)
  if (said(next) !== said(words.value)) words.value = next
  // The names leave before the camera moves away to show the whole task, and return with the next run.
  const spoken = calm ? 1 : Math.min(1, time / 0.5) * Math.max(0, Math.min(1, DONE + 1 - time))
  const rim = Math.min(90, width * 0.13)
  names.value.forEach((name) => {
    const id = name.dataset.step as StepId
    const { x, y, scale } = flow!.place(id)
    const shown = Math.max(0, Math.min(1, (Math.min(x, width - x) + 8) / rim))
    name.style.opacity = shown.toFixed(2)
    name.style.visibility = shown ? '' : 'hidden'
    name.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) scale(${Math.max(0.85, Math.min(1.2, scale)).toFixed(3)})`
    const now = step(id).runs.find((run) => time >= run.from && time < run.to)
    if (now) name.style.setProperty('--done', ((time - now.from) / (now.to - now.from)).toFixed(3))
  })
  box.value.style.setProperty('--spoken', spoken.toFixed(2))
}

function tick(ms: number) {
  frame = requestAnimationFrame(tick)
  const passed = last ? (ms - last) / 1000 : 1 / 60
  last = ms
  // A device that cannot keep up gets fewer pixels rather than fewer frames.
  slow = passed > 1 / 40 ? slow + 1 : Math.max(0, slow - 0.5)
  if (slow > 24 && sharp > 0.5) {
    sharp *= 0.75
    slow = 0
    flow!.resize(sharp)
  }
  time = (time + Math.min(passed, 0.1)) % LENGTH
  pointer.nowX += (pointer.x - pointer.nowX) * 0.06
  pointer.nowY += (pointer.y - pointer.nowY) * 0.06
  paint()
}
function rest() {
  cancelAnimationFrame(frame)
  frame = last = slow = 0
}

async function begin() {
  const [{ createFlow }, { cliIcons }] = await Promise.all([import('./flow3d'), import('./cli-icons')])
  if (left || !canvas.value) return
  const lost = () => {
    rest()
    flat.value = true
    ready.value = false
  }
  flow = createFlow(canvas.value, { threads: window.innerWidth < 760 ? 60 : 90, onLost: lost })
  if (!flow) return lost()
  icons.value = cliIcons
  ready.value = true
  if (calm) words.value = wordsAt((time = STILL))
  // Also runs once at the start, after the names are in the page.
  const sized = new ResizeObserver(() => {
    if (flat.value) return
    flow!.resize(sharp)
    if (!frame) paint()
  })
  sized.observe(canvas.value)
  undo.push(() => sized.disconnect())
  if (calm) return
  const seen = new IntersectionObserver(
    (entries) => {
      rest()
      if (entries[entries.length - 1]!.isIntersecting && !flat.value) frame = requestAnimationFrame(tick)
    },
    { threshold: 0.2 }
  )
  seen.observe(canvas.value)
  undo.push(() => seen.disconnect())
  if (window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
    const point = (event: PointerEvent) => {
      pointer.x = event.clientX / window.innerWidth - 0.5
      pointer.y = event.clientY / window.innerHeight - 0.5
    }
    window.addEventListener('pointermove', point, { passive: true })
    undo.push(() => window.removeEventListener('pointermove', point))
  }
}

onMounted(() => {
  calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const near = new IntersectionObserver(
    ([entry]) => {
      if (!entry!.isIntersecting) return
      near.disconnect()
      void begin()
    },
    { rootMargin: '100% 0px' }
  )
  near.observe(box.value!)
  undo.push(() => near.disconnect())
})
onBeforeUnmount(() => {
  left = true
  rest()
  for (const stop of undo) stop()
  flow?.destroy()
})
</script>

<template>
  <div ref="box" class="lnh-flow">
    <div class="lnh-flow-view" role="img" :aria-label="copy.alt">
      <img v-if="flat" class="lnh-flow-flat" :src="withBase('/home/flow.webp')" alt="" width="1600" height="640" />
      <canvas v-else ref="canvas"></canvas>
      <div v-if="ready" class="lnh-flow-names" aria-hidden="true">
        <div v-for="id in stepIds" :key="id" ref="names" :data-step="id" :class="['lnh-flow-step', `lnh-flow-${words.states[id]}`]">
          <i class="lnh-flow-halo" />
          <svg class="lnh-flow-ring" viewBox="0 0 34 34"><circle cx="17" cy="17" r="15" pathLength="100" /></svg>
          <i class="lnh-flow-dot" />
          <p>
            <b>{{ copy.steps[id] }}</b>
            <span v-if="step(id).cli"><svg :viewBox="icons![step(id).cli!].box"><path v-for="d in icons![step(id).cli!].paths" :key="d" :d="d" /></svg>{{ step(id).agent }}</span>
            <span v-else>{{ copy.you }}</span>
          </p>
        </div>
        <template v-for="id in asks" :key="id">
          <div ref="names" :data-step="id" class="lnh-flow-step">
            <div :class="['lnh-flow-ask', { 'lnh-flow-open': words.asked === id }]">
              <p>{{ copy.asks[id].question }}</p>
              <span v-for="(option, i) in copy.asks[id].options" :key="option" :class="{ 'lnh-flow-picked': !i && words.asked === id && words.answered }">{{ option }}</span>
            </div>
          </div>
        </template>
      </div>
    </div>
    <div v-if="!flat" class="lnh-flow-foot lnh-in" aria-hidden="true">
      <div>
        <p class="lnh-flow-job">{{ copy.job }}</p>
        <p class="lnh-flow-caption"><span v-for="(line, i) in copy.captions" :key="line" :class="{ 'lnh-flow-said': i === words.caption }">{{ line }}</span></p>
      </div>
      <div class="lnh-flow-count">
        <p><b>{{ words.done }} / {{ worked.length }}</b>{{ copy.done }}</p>
        <p><b>{{ words.working }}</b>{{ copy.working }}</p>
      </div>
    </div>
  </div>
</template>
