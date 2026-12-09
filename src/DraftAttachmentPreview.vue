<script setup lang="ts">
import { Paperclip } from '@lucide/vue'
import MessageImage from './MessageImage.vue'

defineProps<{ file: File; tile?: boolean }>()
defineEmits<{ remove: []; ratio: [number]; preview: [] }>()
</script>

<template>
  <div class="draft-attachment relative min-w-0" :class="tile && 'size-full'">
    <div v-if="file.type.startsWith('image/')" class="overflow-hidden" :class="tile ? 'size-full' : 'aspect-video rounded-lg border'">
      <MessageImage :image="file" tile @preview="$emit('preview')" @ratio="$emit('ratio', $event)" />
    </div>
    <div v-else class="flex min-h-9 items-center gap-2 rounded-md border py-2 pr-9 pl-2">
      <Paperclip aria-hidden="true" class="size-4 shrink-0" />
      <span class="min-w-0 truncate text-xs" :title="file.name">{{ file.name }}</span>
    </div>
    <button type="button" class="remove-attachment absolute right-[7px] top-1 grid size-6 place-items-center rounded-md focus-visible:outline-2 focus-visible:outline-ring"
      :aria-label="'Убрать ' + file.name" :title="'Убрать ' + file.name" @click="$emit('remove')">
      <img src="./assets/quick-replies/remove.svg" width="16" height="16" alt="">
    </button>
  </div>
</template>

<style scoped>
@media (hover: hover) and (pointer: fine) {
  .draft-attachment:not(:hover):not(:focus-within) .remove-attachment { opacity: 0; pointer-events: none; }
}
@media (prefers-reduced-motion: no-preference) {
  .remove-attachment { transition: opacity 130ms ease; }
}
</style>
