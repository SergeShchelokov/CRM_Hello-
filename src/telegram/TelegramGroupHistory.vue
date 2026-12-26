<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { ChevronLeft, ChevronRight, Users } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import type { TelegramChat, TelegramTestMessage } from './api'
import { workspaceRequest } from './workspace'
import { groupHistoryDays } from './chat-timing'
import { groupAlbums } from './photo-albums.mjs'
import TelegramHistoryGroup from './TelegramHistoryGroup.vue'

const props = defineProps<{ chat: TelegramChat; operator: string; today: number; busy: boolean }>()
const draft = defineModel<string>({ required: true })
const emit = defineEmits<{ send: [] }>()
const list = ref<HTMLElement>()
const messages = shallowRef<TelegramTestMessage[]>([])
const pages = ref([0])
const more = ref(false)
const loading = ref(false)
const error = ref('')
const days = computed(() => groupHistoryDays(groupAlbums(messages.value).map(group => ({
  date: group[0]!.date, group,
})), props.today))
let controller: AbortController | undefined
async function load(next = pages.value, scroll = true) {
  controller?.abort()
  const { signal } = controller = new AbortController()
  loading.value = true
  error.value = ''
  try {
    const data = await workspaceRequest<{ messages: TelegramTestMessage[]; more: boolean }>(
      'group-history', { chatId: props.chat.id, before: next.at(-1) }, props.operator, signal)
    if (signal.aborted) return
    const atEnd = !list.value || list.value.scrollHeight - list.value.clientHeight - list.value.scrollTop < 50
    pages.value = next
    messages.value = data.messages
    more.value = data.more && data.messages.length > 0
    await nextTick()
    if (scroll || atEnd) list.value?.scrollTo(0, list.value.scrollHeight)
  } catch (cause) {
    if (!signal.aborted) error.value = cause instanceof Error ? cause.message : 'История группы недоступна.'
  } finally { if (!signal.aborted) loading.value = false }
}
function jump(id: number) {
  list.value?.querySelector('[data-message-id="' + id + '"]')?.scrollIntoView({ block: 'center' })
}
onMounted(() => load())
onUnmounted(() => controller?.abort())
watch(() => props.chat.messages.at(-1)?.id, () => { if (pages.value.length === 1) void load([0], false) })
</script>

<template>
  <header class="chat-panel flex shrink-0 flex-wrap items-center gap-2 rounded-2xl bg-card p-3">
    <Users aria-hidden="true" class="size-4 text-muted-foreground" />
    <strong class="min-w-32 flex-1 truncate text-sm">{{ chat.title }}</strong>
    <Button size="sm" variant="ghost" :disabled="loading || !more || busy" @click="load([...pages, messages[0]!.id])">
      <ChevronLeft /> Раньше
    </Button>
    <Button size="sm" variant="ghost" :disabled="loading || pages.length === 1 || busy" @click="load(pages.slice(0,-1))">
      Позже <ChevronRight />
    </Button>
  </header>
  <p v-if="error" role="alert" class="text-sm text-destructive">{{ error }}
    <button type="button" class="underline" @click="load()">Повторить</button>
  </p>
  <div ref="list" role="log" :aria-label="chat.title" :aria-busy="loading" class="chat-panel min-h-36 flex-1 space-y-3 overflow-y-auto rounded-2xl bg-muted/40 p-3 dark:bg-card/40">
    <p v-if="loading" role="status" class="text-center text-sm text-muted-foreground">Загружаем сообщения…</p>
    <div v-for="day in days" :key="day.start" class="space-y-2">
      <div class="sticky top-0 z-10 flex justify-center">
        <time class="rounded-full bg-zinc-200/90 px-3 py-1 text-xs font-medium dark:bg-zinc-800/90">{{ day.label }}</time>
      </div>
      <div v-for="{ group } in day.entries" :key="group[0]!.id">
        <p v-if="!group[0]!.outgoing" class="mb-1 px-2 text-xs font-semibold text-muted-foreground">{{ group[0]!.sender }}</p>
        <TelegramHistoryGroup :items="group" :history="messages" :operator="operator" :chat-id="chat.id" disabled @jump="jump" />
      </div>
    </div>
  </div>
  <Button v-if="pages.length > 1" size="sm" variant="secondary" :disabled="loading" @click="load([0])">К последним сообщениям</Button>
  <form v-else class="chat-panel flex items-center gap-3 rounded-2xl bg-muted/40 p-3 dark:bg-card/40" @submit.prevent="emit('send')">
    <textarea v-model="draft" rows="2" maxlength="4096" aria-label="Сообщение в группу" placeholder="Сообщение в группу…"
      class="min-w-0 flex-1 resize-none rounded-lg bg-transparent p-2 text-sm" :disabled="busy" />
    <Button type="submit" size="icon" class="size-12 rounded-lg bg-action-primary text-black" aria-label="Отправить в группу"
      :disabled="busy || !draft.trim() || loading || !!error"><img src="@/assets/chat/composer-send.svg" width="24" height="24" alt="" /></Button>
  </form>
</template>
