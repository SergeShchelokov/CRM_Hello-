<script setup lang="ts">
import { computed, defineAsyncComponent, ref, watch } from 'vue'
import { telegramMessageFileUrl, type TelegramTestMessage } from './api'

const TelegramSticker = defineAsyncComponent(() => import('./TelegramSticker.vue'))
const props = defineProps<{ chatId: string; operator?: string; message: TelegramTestMessage; tile?: boolean }>()
const emit = defineEmits<{ preview: [] }>()
const media = computed(() => props.message.media)
const url = (id?: number) => id === undefined ? undefined : telegramMessageFileUrl(props.operator, props.chatId, props.message.id, id)
const src = computed(() => url(media.value?.id) ?? '')
const image = computed(() => props.message.preview ?? (media.value?.view === 'image' ? media.value : undefined))
const broken = ref(false)
const revealed = ref(false)
watch([src, () => props.message.spoiler], () => { broken.value = false; revealed.value = false })
</script>

<template>
  <button v-if="message.spoiler && !revealed" type="button" class="rounded-md bg-muted px-3 py-2 text-sm" :class="{ 'size-full': tile }"
    @click="revealed = true">Показать скрытое вложение</button>
  <div v-else-if="media" class="max-w-full" :class="tile ? 'size-full' : 'space-y-1'">
    <template v-if="!broken">
      <TelegramSticker v-if="media.view === 'sticker'" :key="src" :src="src" :label="message.label"
        :preview="image ? url(image.id) : undefined" />
      <button v-else-if="media.view === 'image' && image" type="button" aria-label="Открыть фото" class="block max-w-full cursor-zoom-in" :class="{ 'size-full': tile }" @click="emit('preview')">
        <img :src="url(image.id)" :alt="message.label || media.name" :width="image.width" :height="image.height" decoding="async" loading="lazy"
          :class="tile ? 'size-full object-cover' : 'h-auto max-h-72 w-auto max-w-full rounded-md object-contain'" @error="broken = true">
      </button>
      <img v-else-if="image" :src="url(image.id)" :alt="message.label || media.name"
        :width="image.width" :height="image.height" decoding="async" loading="lazy"
        class="h-auto max-h-72 w-auto max-w-full rounded-md object-contain" @error="broken = true">
      <video v-else-if="media.view === 'video'" :src="src" :aria-label="message.label"
        :width="media.width || 320" :height="media.height" controls playsinline preload="metadata"
        class="max-h-72 max-w-full rounded-md" @error="broken = true" />
      <audio v-else-if="media.view === 'audio'" :src="src" :aria-label="message.label" controls preload="none"
        class="w-64 max-w-full" @error="broken = true" />
    </template>
    <button v-if="broken" type="button" class="block text-sm underline" @click="broken = false">Повторить загрузку</button>
    <a v-if="media.view === 'file' || broken" :href="src" :download="media.name"
      class="block break-all text-sm font-medium underline underline-offset-2">Скачать · {{ media.name }}</a>
  </div>
  <a v-else-if="message.label.includes('Telegram')" :href="chatId.startsWith('-100') ? 'https://t.me/c/' + chatId.slice(4) + '/' + Math.floor(message.id / 1048576) : 'tg://user?id=' + chatId" class="text-sm underline">{{ message.label }}</a>
  <p v-else class="whitespace-pre-wrap break-words text-sm font-medium">{{ message.label || 'Файл недоступен' }}</p>
</template>
