<script setup lang="ts">
// A console screenshot from docs/public/home/shots: WebP at half, 1x and 2x the CSS width it was taken at, PNG (1x, 256
// colours) as the fallback. The phone shot exists at 2x only (`wide` false).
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
  (props.wide ? [props.width / 2, props.width, props.width * 2] : [props.width * 2]).map((w) => `${stem.value}-${w}.webp ${w}w`).join(', ')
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
