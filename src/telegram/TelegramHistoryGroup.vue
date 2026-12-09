<script setup lang="ts">
import { computed, onDeactivated, ref, watch } from 'vue'
import { Forward } from '@lucide/vue'
import { ContextMenuRoot, ContextMenuTrigger } from 'reka-ui'
import PhotoViewer from '../PhotoViewer.vue'
import PhotoAlbumGrid from '../PhotoAlbumGrid.vue'
import LinkedText from './LinkedText.vue'
import MessageActionsMenu from './MessageActionsMenu.vue'
import MessageReceipt from './MessageReceipt.vue'
import TelegramMessageBubble from './TelegramMessageBubble.vue'
import { telegramMessageFileUrl, type MessageAction, type MessageOptions, type TelegramTestMessage } from './api'

const props = defineProps<{ items: TelegramTestMessage[]; history: TelegramTestMessage[]; chatId: string; operator?: string;
  disabled: boolean; selected?: number; focused?: number | null }>()
const emit = defineEmits<{ action: [message: TelegramTestMessage, action: MessageAction, permissions: MessageOptions, album?: TelegramTestMessage[]]; jump: [id: number] }>()
const album = computed(() => props.items.length > 1)
const stacked = computed(() => album.value && props.items.some(m => m.kind !== 'photo'))
const photos = computed(() => props.items.filter(m => m.media?.view === 'image'))
const ratios = computed(() => props.items.map(m => (m.media?.width || 1) / (m.media?.height || 1)))
const replies = computed(() => props.items.find(m => m.replyToId || m.replyQuote))
const last = computed(() => props.items.at(-1)!)
const albumMessage = computed(() => props.items.find(item => item.text.trim()) ?? props.items[0]!)
const canOpenAlbum = computed(() => album.value && !props.disabled && props.items.every(m => m.state === 'read' || m.state === 'sent'))
const menuOpen = ref(false)
watch(canOpenAlbum, allowed => { if (!allowed) menuOpen.value = false })
onDeactivated(() => { menuOpen.value = false })
function chooseAlbumAction(action: MessageAction, permissions: MessageOptions) {
  const pinned = action === 'pin' && props.items.find(item => item.pinned)
  emit('action', pinned || albumMessage.value, action, permissions, props.items)
}
const current = ref<number>()
const position = computed(() => photos.value.findIndex(m => m.id === current.value))
const photo = computed(() => photos.value[position.value])
const revealed = ref(false)
watch(current, () => { revealed.value = false }, { flush: 'sync' })
watch(() => props.disabled, disabled => { if (disabled) current.value = undefined })
const full = computed(() => photo.value?.media && telegramMessageFileUrl(props.operator, props.chatId, photo.value.id, photo.value.media.id))
function step(amount: number) {
  const next = photos.value[position.value + amount]
  if (next) current.value = next.id
}
function show(m: TelegramTestMessage) {
  current.value = m.id
  // A click on the chat thumbnail is possible only after revealing its spoiler.
  revealed.value = true
}
</script>
<template>
  <ContextMenuRoot v-model:open="menuOpen">
    <ContextMenuTrigger as-child :disabled="!canOpenAlbum">
      <div :data-menu-card="album ? '' : undefined" :class="album ? ['telegram-bubble space-y-1 rounded-lg p-1', { 'photo-album': !stacked, 'ring-2 ring-inset ring-action-primary': menuOpen }, items[0]?.outgoing ? 'ml-auto bg-primary/15' : 'bg-card'] : undefined">
        <template v-if="album">
          <p v-if="items.some(m => m.forwarded)" class="flex items-center gap-1 px-2 py-1 text-xs text-muted-foreground"><Forward class="size-3.5" />Пересланное сообщение</p>
          <component :is="history.some(m => m.id === replies?.replyToId) ? 'button' : 'div'" v-if="replies" class="block max-w-full truncate border-l-2 border-action-primary px-2 text-xs"
            @click="replies.replyToId && emit('jump', replies.replyToId)">Ответ · {{ replies.replyQuote || history.find(m => m.id === replies?.replyToId)?.text || 'Сообщение' }}</component>
          <template v-if="!stacked">
            <p v-for="m in items.filter(m => m.captionAbove && m.text)" :key="m.id" class="px-2 py-1 whitespace-pre-wrap text-sm"><LinkedText :text="m.text" :links="m.links" :emojis="m.emojis" /></p>
          </template>
        </template>
        <PhotoAlbumGrid :items="items" :ratios="ratios" :stacked="stacked">
          <template #default="{ item }">
            <TelegramMessageBubble :message="item" :chat-id="chatId" :operator="operator" :disabled="disabled" :tile="album && !stacked" :file-row="stacked"
              :highlighted="selected === item.id || focused === item.id" :replied="item.replyToId ? history.find(m => m.id === item.replyToId) : undefined"
              @action="(action, permissions) => emit('action', item, action, permissions)" @jump="emit('jump', $event)" @preview="show(item)" />
          </template>
        </PhotoAlbumGrid>
        <template v-if="album">
          <template v-if="!stacked">
            <p v-for="m in items.filter(m => !m.captionAbove && m.text)" :key="m.id" class="px-2 pt-1 whitespace-pre-wrap text-sm"><LinkedText :text="m.text" :links="m.links" :emojis="m.emojis" /></p>
          </template>
          <div class="flex items-center justify-end gap-1 px-2 pb-1 text-xs text-muted-foreground">
            <MessageReceipt :message="last" :pinned="items.some(m => m.pinned)" />
            <MessageActionsMenu v-if="canOpenAlbum" v-model:open="menuOpen" :message="albumMessage" :album="items" :chat-id="chatId" :operator="operator"
              @action="chooseAlbumAction" />
          </div>
        </template>
      </div>
    </ContextMenuTrigger>
  </ContextMenuRoot>
  <PhotoViewer v-if="photo && full" :source="full" :alt="photo.text || 'Фото'" :position="position" :count="photos.length"
    :concealed="photo.spoiler && !revealed" @reveal="revealed = true" @step="step" @close="current = undefined">
    <template v-if="photo.text" #caption><p class="whitespace-pre-wrap break-words"><LinkedText :text="photo.text" :links="photo.links" :emojis="photo.emojis" /></p></template>
  </PhotoViewer>
</template>
