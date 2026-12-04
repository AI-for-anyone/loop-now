<script setup lang="ts">
// The video section's two columns (the text comes in the slot) and the 80-second intro: the poster with the riso play button until someone presses it, then the browser's own player.
// Both languages are offered; the page's language is picked first. preload="none" keeps the ~11 MB file off the first load.
import { nextTick, ref } from 'vue'
import { withBase } from 'vitepress'
import type { HomeCopy, HomeLocale } from './copy'

const props = defineProps<{ locale: HomeLocale; copy: HomeCopy['video'] }>()

const choices: { id: HomeLocale; label: string; lang: string }[] = [
  { id: 'en', label: 'English', lang: 'en' },
  { id: 'zh', label: '中文', lang: 'zh-CN' }
]
const current = ref<HomeLocale>(props.locale)
const started = ref(false)
const video = ref<HTMLVideoElement | null>(null)

const src = (id: HomeLocale) => withBase(`/home/intro-${id}.mp4`)
const poster = (id: HomeLocale) => withBase(`/home/intro-${id}.webp`)

function pick(id: HomeLocale) {
  if (id === current.value) return
  current.value = id
  started.value = false
}

async function play() {
  started.value = true
  await nextTick()
  video.value?.focus()
  void video.value?.play().catch(() => undefined)
}
</script>

<template>
  <div class="lnh-video-text">
    <slot />
    <div class="lnh-chips" role="group" :aria-label="copy.choose">
      <button
        v-for="c in [...choices].sort((a, b) => (a.id === locale ? -1 : b.id === locale ? 1 : 0))"
        :key="c.id"
        type="button"
        class="lnh-chip"
        :lang="c.lang"
        :aria-pressed="current === c.id"
        @click="pick(c.id)"
      >
        {{ c.label }}
      </button>
    </div>
  </div>
  <div class="lnh-video-art">
    <div class="lnh-frame lnh-video-frame">
      <video
        :key="current"
        ref="video"
        :src="src(current)"
        :poster="poster(current)"
        :controls="started"
        preload="none"
        playsinline
        width="1920"
        height="1080"
        :aria-label="copy.label"
      ></video>
      <button v-if="!started" type="button" class="lnh-play" :aria-label="`${copy.play} (${choices.find((c) => c.id === current)?.label})`" @click="play"></button>
      <span v-if="!started" class="lnh-dur" aria-hidden="true">1:20</span>
    </div>
  </div>
</template>
