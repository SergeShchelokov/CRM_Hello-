<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Button } from '@/components/ui/button'
import { telegramMessageFileUrl, type TelegramTestMessage } from './api'

const props = defineProps<{ messages: TelegramTestMessage[]; chatId: string; operator?: string; disabled: boolean }>()
const emit = defineEmits<{ jump: [id: number]; unpin: [message: TelegramTestMessage] }>()
const selectedId = ref<number>()
const visited = ref<number>()
const index = computed(() => {
  const at = props.messages.findIndex(message => message.id === selectedId.value)
  return at < 0 ? props.messages.length - 1 : at
})
const message = computed(() => props.messages[index.value])
const firstTick = computed(() => Math.max(0, Math.min(index.value - 1, props.messages.length - 4)))
const preview = computed(() => {
  const item = message.value
  if (!item || item.spoiler) return
  const file = item.preview ?? (item.media?.view === 'image' ? item.media : undefined)
  if (file) return telegramMessageFileUrl(props.operator, props.chatId, item.id, file.id)
})
const failedPreview = ref('')
watch(() => props.messages.at(-1)?.id, (next, previous) => {
  if (previous === undefined || selectedId.value === previous) {
    selectedId.value = next
    visited.value = undefined
  }
})
function jump(step: number) {
  if (props.disabled || !props.messages.length) return
  const at = (index.value + step + props.messages.length) % props.messages.length
  const id = props.messages[at]!.id
  selectedId.value = visited.value = id
  emit('jump', id)
}
</script>

<template>
  <section v-if="message" aria-label="Закреплённые сообщения" data-pinned-bar
    class="flex min-w-0 shrink-0 items-center gap-3 rounded-2xl bg-muted/70 px-1.5 py-[11px] dark:bg-[#212124]">
    <button type="button" :disabled="disabled"
      class="flex min-w-0 flex-1 items-center gap-3 rounded-xl text-left focus-visible:outline-2 focus-visible:outline-ring"
      :aria-label="'Показать закреплённое сообщение ' + (index + 1) + ' из ' + messages.length + '. ' + (message.text || message.label)"
      :title="messages.length > 1 ? 'Перейти к сообщению. Повторный клик — предыдущий закреп.' : 'Перейти к сообщению'"
      @click="jump(visited === message.id ? -1 : 0)" @keydown.left.prevent="jump(-1)" @keydown.right.prevent="jump(1)">
      <span aria-hidden="true" class="flex h-[63px] w-1.5 shrink-0 flex-col gap-[3px]">
        <span v-for="n in Math.min(messages.length, 4)" :key="n" class="min-h-0 flex-1 rounded-full"
          :class="firstTick + n - 1 === index ? 'bg-action-primary' : 'bg-foreground/15 dark:bg-[#303032]'" />
      </span>
      <img v-if="preview && preview !== failedPreview" :src="preview" alt="" width="57" height="64" decoding="async"
        class="h-16 w-[57px] shrink-0 rounded-xl object-cover object-[58%_50%]" @error="failedPreview = preview || ''" />
      <span class="line-clamp-3 min-w-0 flex-1 break-words text-sm font-normal leading-5 text-foreground/70 dark:text-white/60">{{ message.text || message.label || 'Сообщение' }}</span>
    </button>
    <Button type="button" size="icon" variant="ghost" :disabled="disabled" data-pin-action aria-haspopup="dialog"
      class="size-10 shrink-0 rounded-full bg-black/5 hover:bg-black/10 dark:bg-[rgba(181,181,181,0.12)] dark:hover:bg-white/15"
      aria-label="Открепить это сообщение" title="Открепить это сообщение" @click="emit('unpin', message)">
      <span aria-hidden="true" class="pin-symbol size-6 bg-action-primary" />
    </Button>
  </section>
</template>

<style scoped>
.pin-symbol { mask: url('../assets/telegram-push-pin.svg') center / contain no-repeat; }
</style>
