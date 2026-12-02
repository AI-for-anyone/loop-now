<script setup lang="ts">
// A ```mermaid block of the guides, drawn in the browser. config.ts turns the fence into <Mermaid graph="…"> with
// vitepress-plugin-mermaid's markdown step. This component stands in for the plugin's own, which the plugin's Vite step
// registers in the app's entry, so Mermaid (about 700 KB) would load on every page, the home page too. Here Mermaid
// loads only on a page that has a diagram. Until it has drawn, and without JavaScript, the block shows its source.
import { onMounted, onUnmounted, ref } from 'vue'

const props = defineProps<{ id: string; graph: string }>()
const source = decodeURIComponent(props.graph)
const svg = ref<string | null>(null)
let observer: MutationObserver | undefined
let drawnDark: boolean | undefined
let turn = 0

async function draw() {
  // The theme's appearance switch toggles the dark class on <html>; draw again only when that changed.
  const dark = document.documentElement.classList.contains('dark')
  if (dark === drawnDark) return
  drawnDark = dark
  const mine = ++turn
  try {
    const { default: mermaid } = await import('mermaid')
    mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: dark ? 'dark' : 'default' })
    const { svg: drawn } = await mermaid.render(props.id, source)
    if (mine === turn) svg.value = drawn
  } catch (error) {
    // The source stays on the page.
    console.error('Mermaid could not draw the diagram', error)
  }
}

onMounted(() => {
  observer = new MutationObserver(() => void draw())
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
  void draw()
})

onUnmounted(() => observer?.disconnect())
</script>

<template>
  <div v-if="svg" class="ln-mermaid" v-html="svg" />
  <div v-else class="language-mermaid"><pre><code>{{ source }}</code></pre></div>
</template>
