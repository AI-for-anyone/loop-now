<script setup lang="ts">
// The "let your agent install it" prompt card with a copy button that says "Copied" for two seconds.
import { computed, onBeforeUnmount, ref } from 'vue'
import type { HomeCopy } from './copy'

const props = defineProps<{ copy: HomeCopy['install']; url: string }>()

const text = computed(() => `${props.copy.prompt.before} ${props.url}${props.copy.prompt.after}`)
const state = ref<'idle' | 'copied' | 'failed'>('idle')
const pre = ref<HTMLElement | null>(null)
let timer: ReturnType<typeof setTimeout> | undefined

// navigator.clipboard needs a secure context; the selection fallback covers plain http (a local preview over the LAN).
async function write(value: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value)
    return true
  } catch {
    const area = document.createElement('textarea')
    area.value = value
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    let ok = false
    try {
      ok = document.execCommand('copy')
    } catch {
      ok = false
    }
    area.remove()
    return ok
  }
}

async function copyPrompt() {
  const ok = await write(text.value)
  state.value = ok ? 'copied' : 'failed'
  if (!ok && pre.value) {
    const range = document.createRange()
    range.selectNodeContents(pre.value)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
  }
  clearTimeout(timer)
  timer = setTimeout(() => (state.value = 'idle'), 2000)
}

onBeforeUnmount(() => clearTimeout(timer))
</script>

<template>
  <div class="lnh-prompt">
    <div class="lnh-prompt-hd">
      <span id="lnh-prompt-title">{{ copy.card }}</span>
      <span class="lnh-nav-sp"></span>
      <button type="button" class="lnh-copy" :class="{ 'is-done': state === 'copied' }" aria-describedby="lnh-prompt-title" @click="copyPrompt">
        <span aria-hidden="true">{{ state === 'copied' ? '✓ ' : '' }}</span>{{ state === 'copied' ? copy.copied : copy.copy }}
      </button>
    </div>
    <pre ref="pre" aria-labelledby="lnh-prompt-title">{{ copy.prompt.before }} <a :href="url">{{ url }}</a>{{ copy.prompt.after }}</pre>
    <span class="lnh-sr" role="status">{{ state === 'copied' ? copy.copied : state === 'failed' ? copy.copyFailed : '' }}</span>
  </div>
</template>
