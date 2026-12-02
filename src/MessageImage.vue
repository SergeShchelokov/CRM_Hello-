<script setup lang="ts">
import { X } from '@lucide/vue'
import { useObjectUrl } from '@vueuse/core'
import { shallowRef, watch } from 'vue'
import { Button } from '@/components/ui/button'

const props = defineProps<{ image: File; removable?: boolean }>()
defineEmits<{ remove: [] }>()

const url = useObjectUrl(() => props.image)
const broken = shallowRef(false)
watch(url, () => { broken.value = false })
</script>

<template>
  <figure class="relative min-w-0 overflow-hidden rounded-lg border bg-muted">
    <img
      v-if="url && !broken"
      :src="url"
      :alt="image.name"
      :class="removable ? 'aspect-video w-full object-cover' : 'max-h-64 w-full object-contain'"
      @error="broken = true"
    >
    <figcaption v-else class="break-words p-2 text-xs text-muted-foreground">{{ image.name }}</figcaption>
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
