<script setup lang="ts">
import { computed, ref } from 'vue'
import PhotoViewer from './PhotoViewer.vue'

const props = defineProps<{ files: File[] }>()
const indices = computed(() => props.files.flatMap((file, index) => file.type.startsWith('image/') ? [index] : []))
const current = ref<number>()
const position = computed(() => current.value === undefined ? -1 : indices.value.indexOf(current.value))
const photo = computed(() => position.value >= 0 ? props.files[current.value!] : undefined)

function preview(index: number) {
  current.value = index
}
</script>

<template>
  <slot :preview="preview" />
  <PhotoViewer v-if="photo" :source="photo" :alt="photo.name" :position="position" :count="indices.length"
    @step="current = indices[position + $event]" @close="current = undefined" />
</template>
