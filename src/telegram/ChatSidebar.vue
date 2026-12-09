<script setup lang="ts">
import { computed, ref, useId } from 'vue'
import { useLocalStorage, useMediaQuery, useWindowSize } from '@vueuse/core'
import { MoveHorizontal } from '@lucide/vue'

withDefaults(defineProps<{ resizable?: boolean }>(), { resizable: true })
const panelId = useId()
const large = useMediaQuery('(min-width: 64rem)')
const { width: viewport } = useWindowSize()
const minimum = computed(() => (large.value ? 18 : 16) * parseFloat(getComputedStyle(document.documentElement).fontSize))
const maximum = computed(() => Math.floor(viewport.value / 2))
const savedWidth = useLocalStorage('hello-crm-chat-sidebar-width', 0, { writeDefaults: false })
const drag = ref<{ pointer: number; startX: number; startWidth: number }>()
const preview = ref<number>()
function clamp(value: number) {
  return Math.max(minimum.value, Math.min(maximum.value, Math.round(value)))
}
const defaultWidth = computed(() => large.value ? Math.min(402, viewport.value * 402 / 1600) : minimum.value)
const width = computed(() => clamp(preview.value ?? (Number.isFinite(savedWidth.value) && savedWidth.value > 0 ? savedWidth.value : defaultWidth.value)))

function start(event: PointerEvent) {
  if (event.button !== 0 || !event.isPrimary || drag.value) return
  const handle = event.currentTarget as HTMLElement
  handle.setPointerCapture(event.pointerId)
  drag.value = { pointer: event.pointerId, startX: event.clientX, startWidth: width.value }
  event.preventDefault()
}
function move(event: PointerEvent) {
  if (drag.value?.pointer === event.pointerId)
    preview.value = drag.value.startWidth + event.clientX - drag.value.startX
}
function finish(event: PointerEvent) {
  if (drag.value?.pointer !== event.pointerId) return
  if (event.type === 'pointerup') {
    move(event)
    savedWidth.value = width.value
  }
  drag.value = undefined
  preview.value = undefined
}
</script>

<template>
  <aside :id="panelId" aria-label="Диалоги Telegram" class="relative flex min-h-0 min-w-0 flex-col"
    :class="resizable ? 'gap-2 md:w-(--chat-sidebar-width) md:gap-4' : 'gap-4 lg:w-(--chat-sidebar-width)'"
    :style="{ '--chat-sidebar-width': width + 'px' }">
    <slot />
    <div v-if="resizable" role="separator" tabindex="0" aria-label="Ширина списка диалогов" aria-orientation="vertical"
      :aria-controls="panelId" :aria-valuemin="minimum" :aria-valuemax="maximum" :aria-valuenow="width" :aria-valuetext="width + ' пикс.'"
      :data-dragging="!!drag" class="sidebar-divider absolute inset-y-0 right-0 z-20 hidden w-3 translate-x-1/2 cursor-col-resize touch-none select-none place-items-center outline-none md:grid"
      @pointerdown="start" @pointermove="move" @pointerup="finish" @pointercancel="finish" @lostpointercapture="finish"
      @keydown.left.prevent="savedWidth = clamp(width - 16)" @keydown.right.prevent="savedWidth = clamp(width + 16)"
      @keydown.home.prevent="savedWidth = minimum" @keydown.end.prevent="savedWidth = maximum">
      <MoveHorizontal aria-hidden="true" class="relative size-5 shrink-0" />
    </div>
  </aside>
</template>

<style scoped>
.sidebar-divider {
  color: var(--action-primary);
  opacity: 0;
}
.sidebar-divider::before {
  content: '';
  position: absolute;
  inset-block: 0;
  width: 2px;
  background: currentColor;
}
.sidebar-divider:is(:hover, :focus-visible, [data-dragging='true']) { opacity: 1; }
@media (prefers-reduced-motion: no-preference) {
  .sidebar-divider { transition: opacity 120ms ease-out; }
}
</style>
