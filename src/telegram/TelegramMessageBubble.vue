<script setup lang="ts">
import { computed, onDeactivated, ref, watch } from 'vue'
import { Forward } from '@lucide/vue'
import { ContextMenuRoot, ContextMenuTrigger } from 'reka-ui'
import type { MessageAction, MessageOptions, TelegramTestMessage } from './api'
import MessageActionsMenu from './MessageActionsMenu.vue'
import TelegramAttachment from './TelegramAttachment.vue'
import MessageSections from './MessageSections.vue'
import { telegramMessageFileUrl } from './api'
import LinkedText from './LinkedText.vue'
import MessageReceipt from './MessageReceipt.vue'

const props = defineProps<{
  message: TelegramTestMessage; chatId: string; operator?: string
  replied?: TelegramTestMessage; disabled: boolean; highlighted: boolean; tile?: boolean; fileRow?: boolean
}>()
const emit = defineEmits<{ action: [action: MessageAction, permissions: MessageOptions]; jump: [id: number]; preview: [] }>()
const open = ref(false)
const canOpen = computed(() => !props.disabled && ['sent', 'read'].includes(props.message.state))
watch(canOpen, allowed => { if (!allowed) open.value = false })
onDeactivated(() => { open.value = false })
</script>

<template>
  <ContextMenuRoot v-model:open="open">
    <ContextMenuTrigger as-child :disabled="!canOpen">
      <div data-menu-card :data-message-id="message.id" :data-incoming-id="!message.outgoing ? message.id : undefined"
        class="group/message relative"
        :class="[tile ? 'h-full w-full' : fileRow ? 'space-y-1 py-2 pl-2 pr-8' : ['telegram-bubble space-y-1 rounded-lg px-3 py-2', message.outgoing ? 'ml-auto bg-primary/15' : 'bg-card'],
          { 'ring-2 ring-inset ring-action-primary': open || highlighted }]">
        <p v-if="!tile && !fileRow && message.forwarded" class="flex items-center gap-1 text-xs font-medium text-muted-foreground">
          <Forward class="size-3.5" aria-hidden="true" />Пересланное сообщение
        </p>
        <component :is="replied ? 'button' : 'div'" v-if="!tile && !fileRow && (message.replyToId || message.replyQuote)"
          :type="replied ? 'button' : undefined" class="block max-w-full truncate rounded-sm border-l-2 border-action-primary bg-background/40 px-2 py-1 text-left text-xs"
          @click="replied && emit('jump', replied.id)">
          <span class="font-semibold">Ответ</span> · {{ message.replyQuote || replied?.text || replied?.label || 'Сообщение' }}
        </component>
        <p v-if="!tile && message.captionAbove && message.text" class="whitespace-pre-wrap break-words text-sm"><LinkedText :text="message.text" :links="message.links" :emojis="message.emojis" /></p>
        <template v-if="message.sections">
          <div v-if="message.photos?.length" class="flex snap-x gap-2 overflow-x-auto rounded-md">
            <img v-for="(photo, i) in message.photos" :key="photo.id" :src="telegramMessageFileUrl(operator, chatId, message.id, photo.id)"
              :alt="'Карточка ' + (i + 1)" loading="lazy" class="max-h-96 w-full shrink-0 snap-center rounded-md object-contain" />
          </div>
          <MessageSections :sections="message.sections" />
        </template>
        <TelegramAttachment v-else-if="message.kind !== 'text'" :operator="operator" :chat-id="chatId" :message="message" :tile="tile" @preview="emit('preview')" />
        <p v-if="!tile && !message.sections && !message.captionAbove && message.text" class="whitespace-pre-wrap break-words text-sm"><LinkedText :text="message.text" :links="message.links" :emojis="message.emojis" /></p>
        <div class="flex items-center gap-1 text-xs" :class="tile ? 'absolute bottom-1 right-1 rounded-full bg-black/65 text-white opacity-0 group-hover/message:opacity-100 group-focus-within/message:opacity-100' : fileRow ? 'absolute bottom-2 right-1 text-muted-foreground' : 'text-muted-foreground'">
          <MessageReceipt v-if="!tile && !fileRow" :message="message" />
          <MessageActionsMenu v-if="canOpen" v-model:open="open" :message="message" :chat-id="chatId" :operator="operator"
            button-class="ml-auto [@media(hover:hover)]:opacity-0 group-hover/message:opacity-100 group-focus-within/message:opacity-100 aria-expanded:opacity-100"
            @action="(action, permissions) => emit('action', action, permissions)" />
        </div>
      </div>
    </ContextMenuTrigger>
  </ContextMenuRoot>
</template>
