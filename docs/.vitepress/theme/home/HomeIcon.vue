<script setup lang="ts">
// Small inline icons for the buttons, so no font has to carry the star, arrow and play glyphs.
defineProps<{ name: 'star' | 'download' | 'play' }>()
</script>

<template>
  <svg class="lnh-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    <path v-if="name === 'star'" d="M12 2.4l2.95 6.3 6.85.8-5.08 4.68 1.36 6.8L12 17.6 5.92 21l1.36-6.82L2.2 9.5l6.85-.8z" />
    <path v-else-if="name === 'play'" d="M7 3.6l13.2 8.4L7 20.4z" />
    <path v-else d="M10.6 3h2.8v9.3l3.5-3.5 2 2L12 17.7l-6.9-6.9 2-2 3.5 3.5zM4.5 19h15v2.6h-15z" />
  </svg>
</template>
