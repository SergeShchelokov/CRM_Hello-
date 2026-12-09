<script setup lang="ts" generic="T">
import { computed } from 'vue'
import { albumLayout } from './telegram/photo-albums.mjs'

const props = defineProps<{ items: T[]; ratios?: number[]; compact?: boolean; stacked?: boolean }>()
const mosaic = computed(() => props.items.length > 1 && !props.stacked)
const layout = computed(() => albumLayout(props.items.length, props.ratios))
</script>

<template>
  <div :class="stacked ? 'divide-y divide-border' : mosaic ? ['photo-album-grid', { 'album-draft': compact }] : 'contents'"
    :role="items.length > 1 ? 'group' : undefined" :aria-label="stacked ? 'Группа вложений' : mosaic ? 'Альбом из ' + items.length + ' фото' : undefined"
    :style="mosaic ? { gridTemplateRows: 'repeat(' + layout.rows + ', minmax(0, 1fr))',
      aspectRatio: '1 / ' + (layout.rows === 1 ? 0.57 : layout.rows * 0.40) } : undefined">
    <div v-for="(item, index) in items" :key="(item as { id?: number }).id ?? index" :class="mosaic ? 'album-cell' : stacked ? 'min-w-0' : 'contents'"
      :style="mosaic ? { gridColumn: 'span ' + layout.cells[index], gridRow: layout.tallFirst && !index ? 'span 2' : undefined } : undefined">
      <slot :item="item" :index="index" />
    </div>
  </div>
</template>

<style scoped>
.photo-album-grid { display:grid; grid-template-columns:repeat(6,minmax(0,1fr)); gap:2px; width:100%; overflow:hidden; border-radius:.5rem; }
.album-cell { min-width:0; min-height:0; overflow:hidden; position:relative; background:var(--muted); }
.album-draft { width:min(100%, 14rem, 28dvh); }
</style>
