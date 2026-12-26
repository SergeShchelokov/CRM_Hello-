<script setup lang="ts">
import { Paperclip, Zap } from '@lucide/vue'
import { computed, nextTick, ref, shallowRef, useId, watch } from 'vue'
import { Button } from '@/components/ui/button'
import QuickReplyDialog from './QuickReplyDialog.vue'
import LinkTextField from './telegram/LinkTextField.vue'
import { readDraft } from './telegram/text-links.mjs'
import ChatEmojiPicker from './telegram/ChatEmojiPicker.vue'
import type { AttachmentMode } from './telegram/api'
import type { SendReplyQueue } from './telegram/quick-reply-queue'
import LinkedText from './telegram/LinkedText.vue'
import AttachmentStrip from './AttachmentStrip.vue'
import { attachmentError, templateAttachmentError, quickReplyCommand, useQuickReplies, type QuickReply } from './quickReplies'

const props = defineProps<{
  label: string; large?: boolean; compact?: boolean; disabled?: boolean; operator?: string
  sendOnEnter?: () => void | Promise<void>
  sendQueue?: SendReplyQueue; premium?: boolean
}>()
const text = defineModel<string>('text', { required: true })
const images = defineModel<File[]>('images', { required: true })
const attachmentMode = defineModel<AttachmentMode>('attachmentMode')
const { replies } = useQuickReplies()
const id = useId()
const mainField = ref<InstanceType<typeof LinkTextField>>()
function focusText() { mainField.value?.focus() }
defineExpose({ focus: focusText })
const filePicker = shallowRef<HTMLInputElement>()
const fileError = shallowRef('')
const draftFileIssue = computed(() => attachmentError(images.value, Boolean(props.compact)))
const quickOpen = ref(false)
const quickTrigger = ref<InstanceType<typeof Button>>()
const suggestionsOpen = ref(false)
const command = computed(() => quickReplyCommand(text.value, replies.value))
const matching = computed(() => replies.value.filter(reply => reply.shortcut.toLowerCase().startsWith(command.value ?? '')))
watch(command, value => { suggestionsOpen.value = value !== undefined }, { immediate: true })

function setFiles(next: File[], validate = attachmentError) {
  fileError.value = validate(next, Boolean(props.compact))
  if (fileError.value) return false
  images.value = next
  return true
}
function attach(event: Event) {
  const input = event.currentTarget as HTMLInputElement
  const files = Array.from(input.files ?? [])
  if (files.length && setFiles([...images.value, ...files])) focusText()
  input.value = ''
}
function paste(event: ClipboardEvent) {
  const files = Array.from(event.clipboardData?.files ?? [])
  if (!files.length || event.defaultPrevented) return
  event.preventDefault()
  setFiles([...images.value, ...files])
}
function openQuickReplies() {
  quickOpen.value = true
  suggestionsOpen.value = false
}
function afterQuickReplies(inserted: boolean) {
  if (inserted) focusText()
  else quickTrigger.value?.$el.focus({ preventScroll: true })
}
function insertEmoji(emoji: string) {
  mainField.value?.insertText(emoji)
}
function useReply(reply: QuickReply) {
  if (reply.attachmentMode === 'interactive' && !props.sendQueue) {
    fileError.value = 'Интерактивные ответы доступны в личном чате.'
    return false
  }
  if (!setFiles([...reply.images], templateAttachmentError)) return false
  text.value = reply.text
  if (attachmentMode.value) attachmentMode.value = reply.attachmentMode ?? 'grouped'
  suggestionsOpen.value = false
  return true
}
function clearDraft() {
  text.value = ''
  images.value = []
  if (attachmentMode.value) attachmentMode.value = 'grouped'
  fileError.value = ''
  focusText()
}
async function handleEnter(event: KeyboardEvent) {
  if (event.key !== 'Enter' || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey
    || event.defaultPrevented || event.isComposing || event.keyCode === 229) return
  const reply = command.value !== undefined
    ? matching.value.find(item => item.shortcut.toLowerCase() === command.value) ?? matching.value[0]
    : undefined
  if (!reply && !props.sendOnEnter) return
  event.preventDefault()
  if (event.repeat || props.disabled) return
  if (reply) { useReply(reply); return }

  const field = event.currentTarget as HTMLElement
  await props.sendOnEnter?.()
  await nextTick()
  if (document.activeElement === document.body && field.isConnected && field.getClientRects().length) {
    field.focus({ preventScroll: true })
  }
}

</script>

<template>
  <fieldset :disabled="disabled" class="min-w-0" :class="compact ? 'compact-composer flex max-h-[55dvh] flex-col gap-2 overflow-y-auto' : 'space-y-2'">
    <label :class="compact ? 'sr-only' : 'block text-sm font-medium'" :for="id" @click="focusText()">{{ label }}</label>
    <span v-if="sendOnEnter" :id="id + '-keys'" class="sr-only">Enter — отправить, Shift+Enter — новый абзац.</span>
    <div :class="compact ? 'composer-bar order-last flex items-center gap-2.5 rounded-2xl bg-[#fafafa] p-4 focus-within:ring-1 focus-within:ring-inset focus-within:ring-ring dark:bg-[#0f0f12]' : ''">
      <div :class="compact ? 'flex min-w-0 flex-1 items-center gap-2' : ''">
        <Button v-if="compact" type="button" size="icon-sm" variant="ghost" class="self-end" aria-label="Прикрепить файл" title="Прикрепить файл" @click="filePicker?.click()"><Paperclip /></Button>
        <LinkTextField ref="mainField" :id="id" v-model="text" :label="label" :disabled="disabled" :placeholder="compact ? 'Сообщение…' : 'Введите сообщение или / для быстрого ответа'"
          :enterkeyhint="sendOnEnter ? 'send' : undefined" :aria-describedby="sendOnEnter ? id + '-keys' : undefined"
          :limit="compact ? (images.length ? 1024 : 4096) : undefined"
          :class="compact ? 'composer-input min-h-[22px] min-w-0 border-0 bg-transparent p-0 text-base leading-[22px] font-medium shadow-none focus-visible:ring-0 md:text-base dark:bg-transparent' : large ? 'field-sizing-fixed h-32 resize-none overflow-y-auto' : 'max-h-28 min-h-14 resize-y'"
          :clearable="Boolean(text || images.length)" @clear="clearDraft" @keydown="handleEnter" @paste="paste($event)" />
      </div>
      <div v-if="compact" class="composer-actions flex shrink-0 items-center gap-2.5">
        <Button type="button" size="icon" variant="secondary" ref="quickTrigger" class="quick-reply-trigger size-12 rounded-lg text-action-primary dark:bg-[#1c1c20]" aria-haspopup="dialog" aria-label="Быстрые ответы" title="Быстрые ответы" :aria-expanded="quickOpen" @click="openQuickReplies"><span class="composer-icon quick-icon" aria-hidden="true" /></Button>
        <ChatEmojiPicker :operator="operator" @pick="insertEmoji">
          <Button type="button" size="icon" variant="ghost" class="size-12 rounded-lg text-muted-foreground" aria-label="Выбрать эмодзи" title="Эмодзи" @click="suggestionsOpen = false"><span class="composer-icon emoji-icon" aria-hidden="true" /></Button>
        </ChatEmojiPicker>
        <slot name="send" />
      </div>
      <slot v-else name="send" />
    </div>
    <div v-if="!compact" class="flex flex-wrap gap-2">
      <Button type="button" size="sm" variant="outline" ref="quickTrigger" class="quick-reply-trigger" aria-haspopup="dialog" :aria-expanded="quickOpen" @click="openQuickReplies"><Zap /> Быстрые ответы</Button>
      <Button type="button" size="sm" variant="outline" @click="filePicker?.click()"><Paperclip /> Прикрепить изображения</Button>
    </div>
    <input ref="filePicker" type="file" multiple :accept="compact ? undefined : 'image/*'" class="hidden" aria-label="Выбрать вложения" @change="attach($event)">
    <QuickReplyDialog v-model:open="quickOpen" :operator="operator" :telegram="Boolean(compact)" :draft-text="command === undefined ? text : ''"
      :draft-files="images" :draft-interactive="attachmentMode === 'interactive'" :grouped="attachmentMode !== 'separate'" :apply="useReply" :send-queue="sendQueue" @closed="afterQuickReplies" />
    <ul v-if="suggestionsOpen && matching.length" aria-label="Подходящие быстрые ответы" class="max-h-40 overflow-y-auto rounded-xl border bg-card p-1">
      <li v-for="reply in matching" :key="reply.shortcut">
        <button type="button" class="block w-full truncate rounded-lg p-2 text-left text-sm hover:bg-muted focus-visible:outline-2" @click="useReply(reply) && focusText()">
          <strong class="mr-2 font-medium">/{{ reply.shortcut }}</strong><span class="text-muted-foreground"><LinkedText v-bind="readDraft(reply.text)" :links="[]" /></span>
        </button>
      </li>
    </ul>
    <div v-if="attachmentMode === 'interactive'" class="flex items-center gap-2 text-xs text-muted-foreground">
      <span role="status">{{ premium ? 'Telegram · раскрывающиеся разделы' : 'Telegram · сворачиваемые цитаты без Premium' }}</span>
      <button type="button" class="ml-auto underline" @click="attachmentMode = 'grouped'">Обычный текст</button>
    </div>
    <AttachmentStrip v-if="images.length" :files="images" v-model:attachment-mode="attachmentMode" label="Прикреплённые файлы"
      @remove="index => images = images.filter((_, i) => i !== index)" />
    <p v-if="fileError || draftFileIssue" role="alert" class="text-xs text-destructive">{{ fileError || draftFileIssue }}</p>
  </fieldset>
</template>

<style scoped>
.compact-composer { container: composer / inline-size; }
.composer-bar { --controls-row: 0px; }
.composer-bar :deep(.composer-input) { max-height: calc(min(400px, 55dvh) - 32px - var(--controls-row)); }
.composer-icon, .composer-actions :deep(.send-icon) { display: block; width: 24px; height: 24px; background-color: currentColor; mask: var(--icon) center / contain no-repeat; }
.quick-icon { --icon: url('./assets/chat/composer-quick.svg'); }
.emoji-icon { --icon: url('./assets/chat/composer-emoji.svg'); }
.composer-actions :deep(.send-icon) { --icon: url('./assets/chat/composer-send.svg'); }
@container composer (max-width: 28rem) {
  .composer-bar { --controls-row: 58px; flex-direction: column; align-items: stretch; }
  .composer-actions { justify-content: flex-end; }
}
@media (hover: hover) {
  .quick-reply-trigger:enabled:hover {
    background-color: color-mix(in srgb, var(--action-primary) 28%, var(--background));
    color: var(--foreground);
  }
}
@media (hover: hover) and (prefers-reduced-motion: no-preference) {
  .quick-reply-trigger:enabled:hover {
    animation: quick-reply-pulse 1.8s ease-in-out infinite alternate;
  }
}
@keyframes quick-reply-pulse {
  from { background-color: color-mix(in srgb, var(--action-primary) 16%, var(--background)); }
  to { background-color: color-mix(in srgb, var(--action-primary) 46%, var(--background)); }
}
</style>
