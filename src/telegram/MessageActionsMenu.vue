<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { CheckCheck, Copy, Ellipsis, Forward, Pencil, Pin, PinOff, Reply, Trash2, Zap } from '@lucide/vue'
import { ContextMenuContent, ContextMenuItem, ContextMenuPortal } from 'reka-ui'
import type { MessageAction, MessageOptions, TelegramTestMessage } from './api'
import { workspaceRequest } from './workspace'

const props = defineProps<{
  message: TelegramTestMessage; chatId: string; operator?: string; album?: TelegramTestMessage[]; buttonClass?: string
}>()
const emit = defineEmits<{ action: [action: MessageAction, permissions: MessageOptions] }>()
const open = defineModel<boolean>('open', { required: true })
const trigger = ref<HTMLButtonElement>()
const label = computed(() => props.album ? 'Действия альбома' : 'Действия сообщения')
const albumIds = computed(() => props.album?.map(item => item.id))
const pinned = computed(() => props.album ? props.album.some(item => item.pinned) : props.message.pinned)
const permissions = ref<MessageOptions>()
const error = ref('')
let afterClose: { action: MessageAction; permissions: MessageOptions } | undefined
const time = new Intl.DateTimeFormat('ru', { hour: '2-digit', minute: '2-digit' })
const shortDate = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'short' })
const readTime = computed(() => {
  const seconds = permissions.value?.readAt
  if (!seconds) return ''
  const date = new Date(seconds * 1000)
  return (date.toDateString() === new Date().toDateString() ? 'Сегодня' : shortDate.format(date)) + ' в ' + time.format(date)
})
const actions = computed(() => {
  const p = permissions.value
  if (!p) return []
  const items = [
    { action: 'reply', label: 'Ответить', icon: Reply, allowed: p.reply },
    { action: 'edit', label: 'Изменить', icon: Pencil, allowed: p.edit },
    { action: 'pin', label: pinned.value ? 'Открепить' : 'Закрепить', icon: pinned.value ? PinOff : Pin, allowed: p.pin },
    { action: 'copy', label: 'Копировать текст', icon: Copy, allowed: p.copy },
    { action: 'quick-reply', label: 'Создать быстрый ответ', icon: Zap, allowed: p.quickReply },
    { action: 'forward', label: 'Переслать', icon: Forward, allowed: p.forward },
    { action: 'delete', label: 'Удалить', icon: Trash2, allowed: p.deleteSelf || p.deleteAll },
  ] as const
  return items.filter(item => item.allowed)
})
watch([open, () => props.chatId, () => props.message.id, () => props.operator, () => albumIds.value?.join(',')], async ([shown, chatId, messageId, operator], _, onCleanup) => {
  permissions.value = undefined
  error.value = ''
  if (!shown) return
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  try {
    const result = await workspaceRequest<MessageOptions>('message-options', { chatId, messageId, albumMessageIds: albumIds.value }, operator, controller.signal)
    if (!controller.signal.aborted) permissions.value = result
  } catch (cause) {
    if (!controller.signal.aborted) error.value = cause instanceof Error ? cause.message : 'Не удалось получить действия сообщения.'
  }
})
function choose(action: MessageAction) {
  if (!permissions.value) return
  if (action === 'copy') emit('action', action, permissions.value)
  else afterClose = { action, permissions: permissions.value }
}
function closeMenu(event: Event) {
  const chosen = afterClose
  afterClose = undefined
  if (chosen) {
    event.preventDefault()
    emit('action', chosen.action, chosen.permissions)
  }
}
</script>

<template>
  <button ref="trigger" type="button" :aria-label="label" :title="label" aria-haspopup="menu" :aria-expanded="open"
    :data-album-actions="album?.[0]?.id" :class="buttonClass"
    class="grid size-6 place-items-center rounded hover:bg-foreground/10 focus-visible:outline-2"
    @click="open = true" @keydown.shift.f10.prevent="open = true">
    <Ellipsis aria-hidden="true" class="size-4" />
  </button>
  <ContextMenuPortal>
    <ContextMenuContent :aria-label="label" :reference="trigger?.closest<HTMLElement>('[data-menu-card]') ?? trigger"
      side="right" align="end" :side-offset="4" fallback-axis-side-direction="end"
      :collision-boundary="trigger?.closest('[role=log]')" :collision-padding="6" hide-when-detached @close-auto-focus="closeMenu"
      class="z-50 min-w-48 max-w-72 max-h-[var(--reka-popper-available-height)] overflow-y-auto rounded-lg border bg-popover p-1 text-sm text-popover-foreground shadow-lg">
      <p v-if="!permissions" :role="error ? 'alert' : 'status'" class="px-2 py-1.5 text-xs text-muted-foreground">{{ error || 'Проверяем доступные действия…' }}</p>
      <p v-else-if="!actions.length" class="px-2 py-1.5 text-xs text-muted-foreground">Нет доступных действий</p>
      <ContextMenuItem v-for="item in actions" :key="item.action"
        class="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 outline-none data-highlighted:bg-muted"
        :class="{ 'text-destructive': item.action === 'delete' }" @select="choose(item.action)">
        <component :is="item.icon" class="size-4" aria-hidden="true" />{{ item.label }}
      </ContextMenuItem>
      <div v-if="readTime" class="mt-1 flex items-center gap-2 border-t px-2 pt-2 pb-1 text-xs text-muted-foreground" :title="'Прочитано · ' + readTime">
        <CheckCheck class="size-4" aria-label="Прочитано" role="img" />{{ readTime }}
      </div>
    </ContextMenuContent>
  </ContextMenuPortal>
</template>
