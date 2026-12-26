<script setup lang="ts">
import { useResizeObserver } from '@vueuse/core'
import { computed, ref, shallowReactive, shallowRef, useId, watch } from 'vue'
import type { AttachmentMode } from './telegram/api'
import DraftAttachmentPreview from './DraftAttachmentPreview.vue'
import FilePhotoGallery from './FilePhotoGallery.vue'
import PhotoAlbumGrid from './PhotoAlbumGrid.vue'

const props = defineProps<{ files: File[]; label: string }>()
const attachmentMode = defineModel<AttachmentMode>('attachmentMode')
const id = useId()
const modes = [{ value: 'grouped', label: 'Группой' }, { value: 'separate', label: 'Раздельно' }] as const
const photoCount = computed(() => props.files.filter(file => ['image/jpeg','image/png'].includes(file.type)).length)
const emit = defineEmits<{ remove: [index: number] }>()
const ratios = shallowReactive(new WeakMap<File, number>())
const list = ref<HTMLUListElement>()
const overflows = ref(false)
let dragged = false
const drag = shallowRef<{ pointerId: number; startX: number; scrollLeft: number }>()

function measure() {
  const el = list.value
  overflows.value = !!el && el.scrollWidth > el.clientWidth
}
useResizeObserver(list, measure)
watch(() => props.files.length, measure, { flush: 'post' })

function startDrag(event: PointerEvent) {
  const el = event.currentTarget as HTMLUListElement
  dragged = false
  if (event.pointerType !== 'mouse' || event.button !== 0 || el.scrollWidth <= el.clientWidth
    || (event.target as Element).closest('button:not([data-photo-preview])')) return
  drag.value = { pointerId: event.pointerId, startX: event.clientX, scrollLeft: el.scrollLeft }
}

function moveDrag(event: PointerEvent) {
  const start = drag.value
  if (start?.pointerId !== event.pointerId) return
  if (!(event.buttons & 1)) { endDrag(event); return }
  const el = event.currentTarget as HTMLUListElement
  const distance = event.clientX - start.startX
  if (!dragged && Math.abs(distance) < 5) return
  if (!dragged) el.setPointerCapture(event.pointerId)
  dragged = true
  el.scrollLeft = start.scrollLeft - distance
}

function suppressDragClick(event: MouseEvent) {
  if (dragged && event.detail) {
    event.preventDefault()
    event.stopPropagation()
  }
  dragged = false
}

function endDrag(event: PointerEvent) {
  if (drag.value?.pointerId !== event.pointerId) return
  drag.value = undefined
  const el = event.currentTarget as HTMLUListElement
  if (el.hasPointerCapture(event.pointerId)) el.releasePointerCapture(event.pointerId)
}
</script>

<template>
  <div v-if="attachmentMode && attachmentMode !== 'interactive' && files.length > 1" class="flex flex-wrap items-center gap-2">
    <fieldset class="inline-flex rounded-lg bg-muted p-0.5">
      <legend class="sr-only">Как отправить вложения</legend>
      <label v-for="mode in modes" :key="mode.value" class="relative">
        <input v-model="attachmentMode" :name="id" type="radio" :value="mode.value" class="peer absolute inset-0 size-full cursor-pointer opacity-0">
        <span class="block rounded-md px-3 py-1.5 text-xs text-muted-foreground peer-checked:bg-action-primary peer-checked:text-action-primary-foreground peer-focus-visible:ring-2 peer-focus-visible:ring-ring">{{ mode.label }}</span>
      </label>
    </fieldset>
    <span v-if="attachmentMode === 'grouped' && photoCount > 0 && photoCount < files.length" class="text-xs text-muted-foreground">Фото и документы группируются отдельно в порядке выбора.</span>
  </div>
  <FilePhotoGallery :files="files" v-slot="{ preview }">
    <PhotoAlbumGrid v-if="attachmentMode !== 'separate' && files.length > 1 && photoCount === files.length" :items="files" :ratios="files.map(f => ratios.get(f) ?? 1)" compact>
      <template #default="{ item, index }"><DraftAttachmentPreview :file="item" tile @preview="preview(index)" @ratio="ratios.set(item, $event)" @remove="emit('remove', index)" /></template>
    </PhotoAlbumGrid>
    <ul v-else ref="list" :aria-label="label" :tabindex="overflows ? 0 : undefined"
      class="attachment-strip flex w-full min-w-0 shrink-0 select-none items-start gap-2 overflow-x-auto overscroll-x-contain rounded-lg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      :class="drag ? 'cursor-grabbing' : overflows ? 'cursor-grab' : undefined"
      @pointerdown="startDrag" @pointermove="moveDrag" @pointerup="endDrag" @pointercancel="endDrag"
      @lostpointercapture="endDrag" @click.capture="suppressDragClick" @dragstart.prevent>
      <li v-for="(file, index) in files" :key="index" class="w-36 min-w-0 max-w-full shrink-0">
        <DraftAttachmentPreview :file="file" @preview="preview(index)" @remove="emit('remove', index)" />
      </li>
    </ul>
  </FilePhotoGallery>
</template>

<style scoped>
.attachment-strip { scrollbar-width: none; }
.attachment-strip::-webkit-scrollbar { display: none; }
</style>
