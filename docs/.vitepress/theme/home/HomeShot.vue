<script setup lang="ts">
// A console screenshot from docs/public/home/shots: WebP at 1x and 2x of the CSS size it was taken at, PNG as the fallback.
// The phone shot exists at 2x only (`wide` false).
import { computed } from 'vue'
import { withBase } from 'vitepress'
import type { HomeLocale } from './copy'

const props = withDefaults(
  defineProps<{
    name: string
    locale: HomeLocale
    alt: string
    sizes: string
    width?: number
    height?: number
    wide?: boolean
    eager?: boolean
  }>(),
  { width: 1440, height: 900, wide: true, eager: false }
)

const stem = computed(() => withBase(`/home/shots/${props.name}.${props.locale}`))
const srcset = computed(() =>
  props.wide ? `${stem.value}.webp ${props.width}w, ${stem.value}@2x.webp ${props.width * 2}w` : `${stem.value}.webp ${props.width * 2}w`
)
</script>

<template>
  <picture>
    <source type="image/webp" :srcset="srcset" :sizes="sizes" />
    <img
      :src="`${stem}.png`"
      :width="width"
      :height="height"
      :alt="alt"
      :loading="eager ? 'eager' : 'lazy'"
      :fetchpriority="eager ? 'high' : undefined"
      decoding="async"
    />
  </picture>
</template>
