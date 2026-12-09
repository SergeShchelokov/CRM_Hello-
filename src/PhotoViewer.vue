<script setup lang="ts">
import { ChevronLeft, ChevronRight, X } from '@lucide/vue'
import { useObjectUrl } from '@vueuse/core'
import { computed, ref, watch } from 'vue'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'

const props = defineProps<{ source: File | string; alt: string; position: number; count: number; concealed?: boolean }>()
const emit = defineEmits<{ close: []; step: [number]; reveal: [] }>()
const localUrl = useObjectUrl(() => typeof props.source === 'string' ? undefined : props.source)
const src = computed(() => typeof props.source === 'string' ? props.source : localUrl.value)
const failed = ref(false)
watch(src, () => { failed.value = false })

function step(offset: number) {
  const next = props.position + offset
  if (next >= 0 && next < props.count) emit('step', offset)
}
</script>

<template>
  <Dialog :open="true" @update:open="value => { if (!value) emit('close') }">
    <DialogContent :show-close-button="false"
      class="inset-0 flex h-dvh w-full max-w-none translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden rounded-none bg-zinc-950 p-0 text-white ring-0 sm:max-w-none"
      @keydown.left.prevent.stop="step(-1)" @keydown.right.prevent.stop="step(1)">
      <div class="flex min-h-12 shrink-0 items-center justify-between gap-2 px-3">
        <DialogTitle aria-live="polite" class="text-sm font-medium">Фото{{ count > 1 ? ' ' + (position + 1) + ' из ' + count : '' }}</DialogTitle>
        <DialogDescription class="sr-only">Полноэкранный просмотр фотографии</DialogDescription>
        <button type="button" aria-label="Закрыть фото" class="viewer-control" @click="emit('close')"><X /></button>
      </div>
      <div class="relative flex min-h-0 flex-1 items-center justify-center" @click.self="emit('close')">
        <button v-if="concealed" type="button" class="rounded-lg bg-white/15 px-4 py-2" @click="emit('reveal')">Показать скрытое фото</button>
        <button v-else-if="failed" type="button" class="rounded-lg bg-white/15 px-4 py-2" @click="failed = false">Повторить загрузку фото</button>
        <img v-else-if="src" :key="src" :src="src" :alt="alt" class="max-h-full max-w-full object-contain" @error="failed = true">
        <button v-if="count > 1" type="button" class="viewer-control absolute left-2" aria-label="Предыдущее фото" :disabled="position === 0" @click="step(-1)"><ChevronLeft /></button>
        <button v-if="count > 1" type="button" class="viewer-control absolute right-2" aria-label="Следующее фото" :disabled="position === count - 1" @click="step(1)"><ChevronRight /></button>
      </div>
      <div v-if="$slots.caption" class="max-h-[25dvh] shrink-0 overflow-y-auto px-4 py-3 text-center text-sm"><slot name="caption" /></div>
    </DialogContent>
  </Dialog>
</template>

<style scoped>
.viewer-control { display: grid; width: 2.75rem; height: 2.75rem; place-items: center; border-radius: 50%; background: rgb(24 24 27 / 78%); }
.viewer-control:hover:enabled { background: rgb(63 63 70 / 95%); }
.viewer-control:disabled { opacity: .35; }
</style>
