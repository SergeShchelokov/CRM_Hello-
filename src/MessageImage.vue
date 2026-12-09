<script setup lang="ts">
import { X } from '@lucide/vue'
import { useObjectUrl } from '@vueuse/core'
import { shallowRef, watch } from 'vue'
import { Button } from '@/components/ui/button'

const props = defineProps<{ image: File; removable?: boolean; tile?: boolean; onPreview?: () => void }>()
const emit = defineEmits<{ remove: []; ratio: [number] }>()

const url = useObjectUrl(() => props.image)
const broken = shallowRef(false)
function loaded(event: Event) {
  const el = event.currentTarget as HTMLImageElement
  if (el.naturalHeight) emit('ratio', el.naturalWidth / el.naturalHeight)
}
watch(url, () => { broken.value = false })
</script>

<template>
  <figure class="relative min-w-0 overflow-hidden bg-muted" :class="tile ? 'size-full' : 'rounded-lg border'">
    <img
      v-if="url && !broken"
      :key="url"
      :src="url"
      :alt="image.name"
      :class="tile ? 'size-full object-cover' : removable ? 'aspect-video w-full object-cover' : 'max-h-64 w-full object-contain'"
      @error="broken = true"
      @load="loaded"
    >
    <figcaption v-else class="break-words p-2 text-xs text-muted-foreground">{{ image.name }}</figcaption>
    <button v-if="onPreview && url && !broken" type="button" data-photo-preview aria-haspopup="dialog"
      :aria-label="'Открыть фото ' + image.name" class="absolute inset-0 cursor-zoom-in rounded-[inherit] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      @click="onPreview()" />
    <Button
      v-if="removable"
      type="button"
      variant="outline"
      size="icon-xs"
      class="absolute top-1 right-1"
      :aria-label="`Убрать ${image.name}`"
      @click="$emit('remove')"
    >
      <X />
    </Button>
  </figure>
</template>
