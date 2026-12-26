<script setup lang="ts">
import { computed, onDeactivated, ref, useId } from 'vue'
import { Archive, ArchiveRestore, Check, ListMinus, Mail, Pin, Trash2, Users } from '@lucide/vue'
import { ContextMenuContent, ContextMenuItem, ContextMenuPortal, ContextMenuRoot, ContextMenuSeparator, ContextMenuTrigger } from 'reka-ui'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { replyLabels, telegramAvatarUrl, telegramInitials, type TelegramChat, type ChatStatus } from './api'
import { chatPreviewTime } from './chat-timing'

const props = defineProps<{ chat: TelegramChat; operator?: string; selected: boolean; marked: boolean; status: ChatStatus; manual: boolean; disabled?: boolean; localRemoval?: boolean; today: number; reminder?: 3 | 7 }>()
const emit = defineEmits<{ open: []; toggle: [MouseEvent]; categorize: [ChatStatus | null]; archive: []; markUnread: []; remove: [] }>()
const latest = computed(() => props.chat.messages.at(-1))
const latestCopy = computed(() => {
  const copy = props.chat.batchCopies?.at(-1)
  return copy && (!latest.value || copy.batchStartedAt >= latest.value.date) ? copy : undefined
})
const previewDate = computed(() => latestCopy.value?.batchStartedAt ?? latest.value?.date)
const initials = computed(() => telegramInitials(props.chat.title || props.chat.recipient))
const avatarUrl = computed(() => telegramAvatarUrl(props.operator, props.chat.id, props.chat.avatarId))
const unreadId = useId()
const menuOpen = ref(false)
let deleteAfterClose = false
let touchingAvatar = false
function avatarDown(event: PointerEvent) {
  // A long press on the avatar belongs to chat selection. The rest of the row opens the menu.
  touchingAvatar = event.pointerType !== 'mouse' && event.button === 0
  if (touchingAvatar) event.preventDefault()
}
function closeMenu(event: Event) {
  if (!deleteAfterClose) return
  deleteAfterClose = false
  event.preventDefault()
  emit('remove')
}
onDeactivated(() => { deleteAfterClose = false; menuOpen.value = false })
</script>

<template>
  <ContextMenuRoot v-model:open="menuOpen">
    <ContextMenuTrigger as-child :disabled="disabled">
      <div class="flex w-full shrink-0 items-center gap-3 rounded-xl p-3 text-left motion-safe:transition-colors"
        :class="selected ? 'bg-action-primary text-action-primary-foreground' : chat.oldAccount
          ? 'bg-[#f9e9e8] text-foreground hover:bg-[#f4dcda] data-[state=open]:bg-[#f4dcda] dark:bg-[#502a2b] dark:hover:bg-[#603234] dark:data-[state=open]:bg-[#603234]'
          : 'text-foreground hover:bg-muted data-[state=open]:bg-muted'"
        @keydown.shift.f10.prevent="menuOpen = !disabled" @keydown.context-menu.prevent="menuOpen = !disabled">
        <button type="button" role="checkbox" :aria-checked="marked" :aria-label="'Выбрать ' + chat.recipient"
          title="Удерживайте 3 секунды, чтобы выбрать все диалоги вкладки или снять выбор" :data-select-chat="chat.id" :disabled="disabled" draggable="false"
          class="relative shrink-0 select-none rounded-full focus-visible:outline-2"
          @pointerdown="avatarDown" @contextmenu="touchingAvatar && $event.preventDefault()" @click="emit('toggle', $event)">
          <Avatar size="lg" aria-hidden="true" class="pointer-events-none">
            <AvatarImage v-if="chat.avatarId" :src="avatarUrl" alt="" />
            <AvatarFallback class="font-semibold" :class="selected ? 'bg-white/75 text-action-primary-foreground' : 'bg-muted text-muted-foreground'"><Users v-if="chat.group" class="size-5" /><template v-else>{{ initials }}</template></AvatarFallback>
          </Avatar>
          <span v-if="marked" class="pointer-events-none absolute inset-0 grid place-items-center rounded-full bg-black/65 text-white">
            <Check class="size-5" aria-hidden="true" />
          </span>
        </button>
        <button type="button" :aria-pressed="selected" :disabled="disabled" :aria-label="chat.recipient"
          :data-chat-menu="chat.id" aria-haspopup="menu" :aria-expanded="menuOpen" aria-keyshortcuts="Shift+F10"
          :aria-describedby="[chat.oldAccount && unreadId + '-old', reminder && unreadId + '-reminder', (chat.unreadCount > 0 || chat.markedAsUnread) && unreadId].filter(Boolean).join(' ') || undefined"
          class="flex min-w-0 flex-1 items-center gap-3 self-stretch text-left focus-visible:outline-2" @click="!menuOpen && emit('open')">
          <span class="min-w-0 flex-1">
            <span class="flex items-center gap-2">
              <span class="flex min-w-0 flex-1 items-center gap-1">
                <span class="truncate text-sm font-semibold">{{ chat.recipient }}</span>
                <Pin v-if="chat.pinOrder" class="size-3 shrink-0" role="img" aria-label="Закреплённый чат" />
              </span>
              <Badge v-if="reminder" :id="unreadId + '-reminder'" as="span" class="h-[18px] rounded-full border-0 px-2 py-0 text-[11px] leading-4 font-medium text-zinc-950"
                :class="reminder === 3 ? 'bg-amber-300' : 'bg-[#5775ff]'">
                {{ reminder === 3 ? 'Прошло 3 дня' : 'Прошло 7 дней' }}
              </Badge>
              <time v-if="previewDate" :datetime="new Date(previewDate * 1000).toISOString()" class="shrink-0 whitespace-nowrap text-[11px] tabular-nums"
                :class="selected ? 'text-action-primary-foreground' : 'text-muted-foreground'">{{ chatPreviewTime(previewDate, today) }}</time>
            </span>
            <span class="mt-0.5 flex items-baseline justify-between gap-1 text-xs"
              :class="selected ? 'text-action-primary-foreground' : chat.oldAccount ? 'text-[#80595a] dark:text-[#efc7c7]' : 'text-muted-foreground'">
              <span class="truncate">{{ latestCopy?.label || latest?.text || latest?.label || (chat.group ? 'Группа Telegram' : 'Пока нет сообщений') }}</span>
              <Badge v-if="chat.oldAccount" :id="unreadId + '-old'" as="span" class="h-[18px] rounded-full border-0 bg-[#f0cdcb] px-1.5 py-0 text-[10px] leading-3 font-medium text-[#7b3033] dark:bg-[#8c4144] dark:text-[#ffe3e1]">Старый аккаунт</Badge>
            </span>
          </span>
          <Badge v-if="chat.unreadCount > 0" :id="unreadId" as="span" class="h-6 min-w-6 gap-0 rounded-full border-0 px-2 py-0 text-xs leading-4 font-medium tabular-nums"
            :class="selected ? 'bg-zinc-950 text-white' : 'bg-action-primary text-zinc-950'">
            <span class="sr-only">Непрочитанных сообщений </span>{{ chat.unreadCount }}
          </Badge>
          <span v-else-if="chat.markedAsUnread" :id="unreadId" class="size-2.5 shrink-0 rounded-full"
            :class="selected ? 'bg-zinc-950' : 'bg-action-primary'" title="Непрочитано"><span class="sr-only">Непрочитано</span></span>
        </button>
      </div>
    </ContextMenuTrigger>
    <ContextMenuPortal>
      <ContextMenuContent :aria-label="'Меню чата ' + chat.recipient" :collision-padding="8" @close-auto-focus="closeMenu"
        class="z-50 min-w-44 rounded-lg border bg-popover p-1 text-sm text-popover-foreground shadow-md">
        <template v-if="!chat.group">
          <ContextMenuItem @select="emit('markUnread')" class="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 outline-none data-highlighted:bg-muted">
            <Mail aria-hidden="true" class="size-4" />{{ chat.markedAsUnread ? 'Снять отметку «Непрочитано»' : 'Отметить непрочитанным' }}
          </ContextMenuItem>
          <ContextMenuItem @select="emit('archive')" class="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 outline-none data-highlighted:bg-muted">
            <component :is="chat.archived ? ArchiveRestore : Archive" aria-hidden="true" class="size-4" />{{ chat.archived ? 'Вернуть из архива' : 'Архивировать' }}
          </ContextMenuItem>
          <ContextMenuSeparator class="my-1 h-px bg-border" />
          <ContextMenuItem v-for="(label, id) in replyLabels" :key="id" @select="emit('categorize', id)"
            class="flex cursor-pointer items-center justify-between gap-4 rounded-md px-2 py-1.5 outline-none data-highlighted:bg-muted">
            {{ label }}<Check v-if="status === id" class="size-4" aria-label="Текущая категория" />
          </ContextMenuItem>
          <ContextMenuItem v-if="manual" @select="emit('categorize', null)"
            class="mt-1 cursor-pointer rounded-md border-t px-2 py-1.5 text-xs outline-none data-highlighted:bg-muted">Вернуть автораспределение</ContextMenuItem>
          <ContextMenuSeparator class="my-1 h-px bg-border" />
        </template>
        <ContextMenuItem @select="deleteAfterClose = true" class="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 outline-none"
          :class="localRemoval ? 'data-highlighted:bg-muted' : 'text-destructive data-highlighted:bg-destructive/10'">
          <component :is="localRemoval ? ListMinus : Trash2" aria-hidden="true" class="size-4" />{{ localRemoval ? 'Убрать из CRM' : 'Удалить чат' }}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenuPortal>
  </ContextMenuRoot>
</template>
