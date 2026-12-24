<script setup lang="ts">
// A task moving through its workflow: the gold block leaves the plan, splits in two for the steps that run together,
// goes round once more when the review sends the work back, and ends in the merge. Two drawings of the same task, wide
// and tall; home.css shows the one that fits and moves the blocks (offset-path, no script).
import type { HomeCopy } from './copy'

const props = defineProps<{ copy: HomeCopy['tasks'] }>()

interface Step {
  id: keyof HomeCopy['tasks']['steps']
  x: number
  y: number
  by: string
}
interface Drawing {
  kind: 'wide' | 'tall'
  box: string
  step: [width: number, height: number]
  rails: string[]
  steps: Step[]
  back: [number, number]
  pass: [number, number]
}

const drawings: Drawing[] = [
  {
    kind: 'wide',
    box: '0 0 1240 470',
    step: [190, 92],
    rails: ['M120 200H200Q250 200 250 150V130Q250 80 300 80H560Q610 80 610 130V150Q610 200 660 200H1120', 'M120 200H200Q250 200 250 250V270Q250 320 300 320H560Q610 320 610 270V250Q610 200 660 200', 'M730 200V350Q730 390 770 390H860Q900 390 900 350V240Q900 200 860 200H730'],
    steps: [
      { id: 'plan', x: 120, y: 200, by: 'Claude Code' },
      { id: 'backend', x: 430, y: 80, by: 'Codex' },
      { id: 'web', x: 430, y: 320, by: 'Claude Code' },
      { id: 'review', x: 730, y: 200, by: 'Grok' },
      { id: 'fix', x: 815, y: 390, by: 'Codex' },
      { id: 'merge', x: 1120, y: 200, by: 'Claude Code' }
    ],
    back: [815, 294],
    pass: [962, 172]
  },
  {
    kind: 'tall',
    box: '0 0 360 640',
    step: [150, 74],
    rails: ['M180 50V90Q180 120 150 120H125Q95 120 95 150V230Q95 260 125 260H150Q180 260 180 290V590', 'M180 50V90Q180 120 210 120H235Q265 120 265 150V230Q265 260 235 260H210Q180 260 180 290', 'M180 340V430Q180 455 205 455H255Q280 455 280 430V365Q280 340 255 340H180'],
    steps: [
      { id: 'plan', x: 180, y: 50, by: 'Claude Code' },
      { id: 'backend', x: 95, y: 190, by: 'Codex' },
      { id: 'web', x: 265, y: 190, by: 'Claude Code' },
      { id: 'review', x: 130, y: 340, by: 'Grok' },
      { id: 'fix', x: 265, y: 455, by: 'Codex' },
      { id: 'merge', x: 180, y: 590, by: 'Claude Code' }
    ],
    back: [160, 412],
    pass: [160, 520]
  }
]
</script>

<template>
  <div class="lnh-flow" role="img" :aria-label="props.copy.alt">
    <svg v-for="d in drawings" :key="d.kind" :class="`lnh-flow-${d.kind}`" :viewBox="d.box" aria-hidden="true">
      <g class="lnh-rails">
        <path v-for="rail in d.rails" :key="`u${rail}`" :d="rail" class="lnh-rail-under" />
        <path v-for="rail in d.rails" :key="rail" :d="rail" class="lnh-rail" />
      </g>
      <text :x="d.back[0]" :y="d.back[1]" class="lnh-flow-note" :text-anchor="d.kind === 'wide' ? 'middle' : 'end'">{{ copy.back }}</text>
      <text :x="d.pass[0]" :y="d.pass[1]" class="lnh-flow-note" :text-anchor="d.kind === 'wide' ? 'middle' : 'end'">{{ copy.pass }}</text>
      <g class="lnh-block lnh-block-a"><rect x="-13" y="-13" width="26" height="26" rx="8" /></g>
      <g class="lnh-block lnh-block-b"><rect x="-13" y="-13" width="26" height="26" rx="8" /></g>
      <g v-for="step in d.steps" :key="step.id" :class="['lnh-step', `lnh-step-${step.id}`]" :transform="`translate(${step.x - d.step[0] / 2} ${step.y - d.step[1] / 2})`">
        <rect class="lnh-step-side" y="9" :width="d.step[0]" :height="d.step[1]" rx="20" />
        <rect class="lnh-step-top" :width="d.step[0]" :height="d.step[1]" rx="20" />
        <rect class="lnh-step-lit" :width="d.step[0]" :height="d.step[1]" rx="20" />
        <text class="lnh-step-name" :x="d.kind === 'wide' ? 24 : 18" :y="d.kind === 'wide' ? 42 : 33">{{ copy.steps[step.id] }}</text>
        <text class="lnh-step-by" :x="d.kind === 'wide' ? 24 : 18" :y="d.kind === 'wide' ? 68 : 55">{{ step.by }}</text>
      </g>
    </svg>
  </div>
</template>
