<script setup lang="ts">
// The 80-second intro and its text (in the slot): the poster until someone presses it, then the browser's own player.
// Both languages are offered; the page's language is picked first. preload="none" keeps the ~11 MB file off the first load.
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { withBase } from 'vitepress'
import type { HomeCopy, HomeLocale } from './copy'
import HomeIcon from './HomeIcon.vue'

const props = defineProps<{ locale: HomeLocale; copy: HomeCopy['video'] }>()

const choices: { id: HomeLocale; label: string; lang: string }[] = [
  { id: 'en', label: 'English', lang: 'en' },
  { id: 'zh', label: '中文', lang: 'zh-CN' }
]
const current = ref<HomeLocale>(props.locale)
const started = ref(false)
const video = ref<HTMLVideoElement | null>(null)
// The poster (about 100 KB) is asked for only when the film is near: a video has no loading="lazy".
const near = ref(false)
let watch: IntersectionObserver | undefined
onMounted(() => {
  watch = new IntersectionObserver(
    (entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return
      near.value = true
      watch?.disconnect()
    },
    { rootMargin: '800px' }
  )
  watch.observe(video.value!)
})
onBeforeUnmount(() => watch?.disconnect())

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
  <div class="lnh-head">
    <slot />
  </div>
  <div class="lnh-plate lnh-film">
    <div class="lnh-plate-bar" role="group" :aria-label="copy.choose">
      <button
        v-for="c in [...choices].sort((a, b) => (a.id === locale ? -1 : b.id === locale ? 1 : 0))"
        :key="c.id"
        type="button"
        class="lnh-tab"
        :lang="c.lang"
        :aria-pressed="current === c.id"
        @click="pick(c.id)"
      >
        {{ c.label }}
      </button>
    </div>
    <button type="button" class="lnh-corner" :disabled="started" :aria-label="`${copy.play} (${choices.find((c) => c.id === current)?.label})`" @click="play"><HomeIcon name="play" /></button>
    <video
      :key="current"
      ref="video"
      :src="src(current)"
      :poster="near ? poster(current) : undefined"
      :controls="started"
      preload="none"
      playsinline
      width="1920"
      height="1080"
      :aria-label="copy.label"
      @click="started || play()"
    ></video>
  </div>
</template>
