<script setup lang="ts">
// The mark on its own, for the end of the page. Its script and its canvas start only when the reader gets close.
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { withBase } from 'vitepress'
import type { Mark } from './mark3d'

const canvas = ref<HTMLCanvasElement | null>(null)
const flat = ref(false)
let mark: Mark | null = null
let near: IntersectionObserver | undefined
let left = false

async function start() {
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const { createMark } = await import('./mark3d')
  if (left || !canvas.value) return
  const state = { apart: 0, x: 0, y: -0.02, size: 0.7, turn: -0.5, tilt: 0.2 }
  mark = createMark(canvas.value, { state, assemble: !calm, still: calm, onLost: () => (flat.value = true) })
  if (!mark) flat.value = true
  else if (calm) mark.still()
  else mark.set(state)
}
onMounted(() => {
  near = new IntersectionObserver((entries) => {
    if (!entries.some((entry) => entry.isIntersecting)) return
    near?.disconnect()
    void start()
  })
  near.observe(canvas.value!)
})
onBeforeUnmount(() => {
  left = true
  near?.disconnect()
  mark?.destroy()
})
</script>

<template>
  <div class="lnh-mark" aria-hidden="true">
    <img v-if="flat" :src="withBase('/home/mark.webp')" alt="" width="900" height="900" loading="lazy" />
    <canvas v-else ref="canvas"></canvas>
  </div>
</template>
