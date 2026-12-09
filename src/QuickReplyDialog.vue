<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue'
import { Smile } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import ChatEmojiPicker from './telegram/ChatEmojiPicker.vue'
import LinkTextField from './telegram/LinkTextField.vue'
import LinkedText from './telegram/LinkedText.vue'
import { readDraft } from './telegram/text-links.mjs'
import FilePhotoGallery from './FilePhotoGallery.vue'
import MessageImage from './MessageImage.vue'
import { templateAttachmentError, quickReplyName, useQuickReplies, type QuickReply } from './quickReplies'

const props = defineProps<{
  operator?: string; telegram: boolean; draftText?: string; draftFiles?: File[]
  grouped?: boolean; apply?: (item: QuickReply) => boolean
  createFrom?: (signal: AbortSignal) => Promise<QuickReply>
}>()
const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ closed: [inserted: boolean] }>()
const { replies, ready, saving, error, update } = useQuickReplies()
const editor = ref<QuickReply>()
const original = ref('')
const shortcut = computed(() => quickReplyName((editor.value?.shortcut ?? '').trim().replace(/^(?:\/\s*)+/u, '')))
const nameTaken = computed(() => !!shortcut.value && replies.value.some(reply =>
  reply.shortcut !== original.value && reply.shortcut.toLowerCase() === shortcut.value.toLowerCase()))
const issue = ref('')
const list = ref<HTMLUListElement>()
const cancelLoad = ref<HTMLButtonElement>()
const nameField = ref<InstanceType<typeof Input>>()
const textField = ref<InstanceType<typeof LinkTextField>>()
const picker = ref<HTMLInputElement>()
const createButton = ref<InstanceType<typeof Button>>()
const id = useId()
let inserted = false

const attempt = ref(0)
watch([open, attempt], async ([shown], _, onCleanup) => {
  if (!shown) return
  inserted = false
  editor.value = undefined
  issue.value = ''
  if (!props.createFrom) return
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  try {
    const draft = await props.createFrom(controller.signal)
    if (controller.signal.aborted) return
    editor.value = draft
    await nextTick()
    nameField.value?.$el.focus()
  } catch (cause) {
    if (!controller.signal.aborted) issue.value = cause instanceof Error ? cause.message : 'Не удалось загрузить сообщение.'
  }
}, { immediate: true })
function focusRow(shortcut?: string) {
  const rows = list.value?.querySelectorAll<HTMLElement>('[data-shortcut]')
  const item = Array.from(rows ?? []).find(el => el.dataset.shortcut === shortcut)
  ;(item ?? rows?.[0] ?? createButton.value?.$el)?.focus({preventScroll:true})
}
async function edit(item?: QuickReply) {
  issue.value = ''
  original.value = item?.shortcut ?? ''
  editor.value = item ? { ...item, images:[...item.images] } : {
    shortcut: '', text: props.draftText ?? '', images: [...(props.draftFiles ?? [])],
    attachmentMode: props.grouped ? 'grouped' : 'separate',
  }
  await nextTick()
  nameField.value?.$el.focus()
}
async function showList(shortcut?: string) {
  editor.value = undefined
  issue.value = ''
  await nextTick()
  focusRow(shortcut)
}
function choose(item: QuickReply) {
  if (!props.apply?.(item)) {
    issue.value = templateAttachmentError(item.images, props.telegram)
    return
  }
  inserted = true
  open.value = false
}
function append(files: File[]) {
  const current = editor.value
  if (!current || !files.length) return
  const next = [...current.images, ...files]
  issue.value = templateAttachmentError(next, props.telegram)
  if (!issue.value) current.images = next
}
function attach(event: Event) {
  const input = event.currentTarget as HTMLInputElement
  append(Array.from(input.files ?? []))
  input.value = ''
}
function paste(event: ClipboardEvent) {
  if (event.defaultPrevented || !event.clipboardData?.files.length) return
  event.preventDefault()
  append(Array.from(event.clipboardData.files))
}
const grouped = computed({
  get: () => editor.value?.attachmentMode !== 'separate',
  set: (group: boolean) => { if (editor.value) editor.value.attachmentMode = group ? 'grouped' : 'separate' },
})
async function save() {
  const current = editor.value
  if (!current || !ready.value || saving.value || (!current.text.trim() && !current.images.length)) return
  if (!shortcut.value || nameTaken.value) return
  issue.value = templateAttachmentError(current.images, props.telegram)
  if (issue.value) return
  const item = { shortcut: shortcut.value, text: current.text.trim(), images: [...current.images], attachmentMode: current.attachmentMode ?? 'grouped' }
  const next = original.value ? replies.value.map(reply => reply.shortcut === original.value ? item : reply) : [...replies.value, item]
  if (await update(next)) {
    if (props.createFrom) open.value = false
    else await showList(item.shortcut)
  }
}
async function remove(item: QuickReply) {
  const index = replies.value.indexOf(item)
  if (await update(replies.value.filter(reply => reply.shortcut !== item.shortcut))) {
    await nextTick()
    focusRow(replies.value[index]?.shortcut ?? replies.value[index - 1]?.shortcut)
  }
}
</script>

<template>
  <Dialog :open="open" @update:open="value => { if (!saving) open = value }">
    <DialogContent data-quick-replies :show-close-button="false"
      class="flex h-[min(645px,calc(100dvh-1rem))] max-w-[calc(100%-1rem)] flex-col gap-3 overflow-hidden rounded-xl border bg-background p-4 dark:bg-[#0f0f11] sm:max-w-[862px]"
      @open-auto-focus.prevent="editor ? nameField?.$el.focus() : createFrom ? cancelLoad?.focus() : focusRow()" @close-auto-focus.prevent="emit('closed', inserted)">
      <DialogDescription class="sr-only">{{ editor ? 'Редактирование текста и вложений шаблона.' : 'Выберите шаблон для вставки в черновик.' }}</DialogDescription>
      <template v-if="createFrom && !editor">
        <DialogTitle class="text-sm font-medium">Создание быстрого ответа</DialogTitle>
        <p class="m-auto text-sm" :role="issue ? 'alert' : 'status'">{{ issue || 'Загружаем сообщение и вложения…' }}</p>
        <div class="flex justify-end gap-3">
          <button ref="cancelLoad" type="button" class="rounded-lg px-3 py-2" @click="open = false">Отменить</button>
          <Button v-if="issue" type="button" @click="attempt++">Повторить</Button>
        </div>
      </template>
      <template v-else-if="!editor">
        <DialogTitle class="sr-only">Быстрые ответы</DialogTitle>
        <ul ref="list" aria-label="Сохранённые ответы" class="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain p-px">
          <li v-for="reply in replies" :key="reply.shortcut" class="quick-row flex shrink-0 items-center gap-2 rounded-lg border border-transparent bg-card px-2 py-2 hover:border-action-primary focus-within:border-action-primary sm:gap-4 sm:px-3">
            <button type="button" :data-shortcut="reply.shortcut" :aria-label="'Вставить /' + reply.shortcut" :disabled="saving"
              class="flex min-h-[45px] min-w-0 flex-1 items-center gap-2 text-left focus-visible:outline-2 sm:gap-3" @click="choose(reply)">
              <span class="block min-w-0 flex-1">
                <span class="block truncate text-sm font-medium">/{{ reply.shortcut }}</span>
                <span class="block truncate text-xs text-muted-foreground"><LinkedText v-bind="readDraft(reply.text)" :links="[]" /></span>
              </span>
              <span v-if="reply.images.length" class="flex shrink-0 items-center gap-1.5 sm:gap-3">
                <span v-for="(file,index) in reply.images.slice(0,2)" :key="index" class="relative grid size-9 place-items-center overflow-hidden rounded-md bg-muted sm:h-12 sm:w-[60px]">
                  <MessageImage v-if="file.type.startsWith('image/')" :image="file" tile />
                  <span v-else class="quick-icon file-icon" :title="file.name" :aria-label="file.name" role="img" />
                  <span v-if="index === 1 && reply.images.length > 2" class="absolute inset-0 grid place-items-center bg-black/60 text-xs text-white">+{{ reply.images.length - 2 }}</span>
                </span>
              </span>
            </button>
            <div class="quick-actions flex shrink-0 items-center gap-0.5 sm:gap-2">
              <Button type="button" variant="ghost" size="icon" class="size-8 rounded-full sm:size-10" :aria-label="'Редактировать /' + reply.shortcut" :disabled="saving" @click="edit(reply)"><span class="quick-icon edit-icon" /></Button>
              <Button type="button" variant="ghost" size="icon" class="size-8 rounded-full sm:size-10" :aria-label="'Удалить /' + reply.shortcut" :disabled="saving" @click="remove(reply)"><span class="quick-icon delete-icon" /></Button>
            </div>
          </li>
          <li v-if="!replies.length" class="m-auto text-sm text-muted-foreground">Пока нет быстрых ответов.</li>
        </ul>
        <p v-if="issue || error" role="alert" class="text-sm text-destructive">{{ issue || error }}</p>
        <div class="flex min-h-12 shrink-0 items-center justify-end gap-[13px] px-1 sm:h-16 sm:px-3">
          <Button type="button" variant="ghost" class="h-10" :disabled="saving" @click="open = false">Отменить</Button>
          <Button ref="createButton" type="button" class="h-10 bg-action-primary text-action-primary-foreground hover:bg-action-primary/90" :disabled="!ready || saving" @click="edit()">Создать быстрый ответ</Button>
        </div>
      </template>
      <form v-else class="flex min-h-0 flex-1 flex-col gap-3" @submit.prevent.stop="save" @paste="paste">
        <div class="flex h-[30px] shrink-0 items-center justify-between gap-2 px-2.5">
          <DialogTitle class="truncate text-sm font-medium">{{ original ? 'Редактирование быстрого ответа' : 'Создание быстрого ответа' }}</DialogTitle>
          <Button type="button" size="icon-sm" variant="ghost" aria-label="Закрыть быстрые ответы" :disabled="saving" @click="open = false"><span class="quick-icon close-icon" /></Button>
        </div>
        <div class="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain p-px">
          <Input ref="nameField" v-model="editor.shortcut" aria-label="Название быстрого ответа" placeholder="Название" autocomplete="off" :aria-invalid="nameTaken || undefined" :aria-describedby="nameTaken ? id + '-name-error' : undefined" :disabled="saving" class="h-[34px] shrink-0 rounded-2xl px-4" />
          <p v-if="nameTaken" :id="id + '-name-error'" role="alert" class="text-sm text-destructive">Это название уже занято.</p>
          <div class="flex min-h-28 flex-1">
            <LinkTextField ref="textField" :id="id + '-text'" label="Текст быстрого ответа" :disabled="saving" v-model="editor.text" placeholder="Текст ответа…"
              class="h-full min-h-28 rounded-2xl bg-muted/30 p-4 text-base md:text-base" />
          </div>
          <FilePhotoGallery v-if="editor.images.length" :files="editor.images" v-slot="{ preview }">
            <ul aria-label="Вложения шаблона" class="flex shrink-0 gap-3 overflow-x-auto">
              <li v-for="(file,index) in editor.images" :key="index" class="relative grid size-20 shrink-0 place-items-center overflow-hidden rounded-xl bg-muted sm:size-28">
                <MessageImage v-if="file.type.startsWith('image/')" :image="file" tile @preview="preview(index)" />
                <span v-else class="grid max-w-full justify-items-center gap-1 px-2 text-muted-foreground">
                  <span class="grid size-10 place-items-center rounded-full bg-foreground/10"><span class="quick-icon file-icon" /></span>
                  <span class="max-w-full truncate text-xs" :title="file.name">{{ file.name }}</span>
                </span>
                <button type="button" class="absolute right-1 top-1 grid size-7 place-items-center rounded-md text-red-600 focus-visible:outline-2" :aria-label="'Убрать ' + file.name" :disabled="saving" @click="editor.images.splice(index,1)">
                  <img src="./assets/quick-replies/remove.svg" width="16" height="16" alt="">
                </button>
              </li>
            </ul>
          </FilePhotoGallery>
          <label v-if="telegram && editor.images.length > 1" class="flex min-h-6 shrink-0 items-center gap-2 text-sm">
            <input v-model="grouped" type="checkbox" :disabled="saving" class="size-[18px] accent-action-primary">Отправлять как группу
          </label>
          <p v-if="issue || error" role="alert" class="text-sm text-destructive">{{ issue || error }}</p>
        </div>
        <input ref="picker" type="file" multiple :accept="telegram ? undefined : 'image/*'" class="hidden" aria-label="Вложения быстрого ответа" @change="attach">
        <div class="flex min-h-12 shrink-0 items-center gap-1 sm:h-16 sm:gap-2 sm:px-3">
          <Button type="button" size="icon" variant="secondary" class="rounded-full text-action-primary" aria-label="Прикрепить файл к быстрому ответу" :disabled="saving" @click="picker?.click()"><span class="quick-icon attach-icon" /></Button>
          <ChatEmojiPicker v-if="telegram" :operator="operator" @pick="value => textField?.insertText(value)">
            <Button type="button" size="icon" variant="ghost" aria-label="Эмодзи быстрого ответа" title="Эмодзи" :disabled="saving"><Smile /></Button>
          </ChatEmojiPicker>
          <Button type="button" variant="ghost" class="ms-auto h-10" :disabled="saving" @click="createFrom ? open = false : showList(original)">Отменить</Button>
          <Button type="submit" class="h-10 bg-action-primary text-action-primary-foreground hover:bg-action-primary/90" :disabled="!ready || saving || !shortcut || nameTaken || (!editor.text.trim() && !editor.images.length)">Сохранить</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
</template>

<style scoped>
:global([data-slot="dialog-overlay"]:has(+ :is([data-quick-replies], [data-emoji-picker]))) {
  background: rgb(0 0 0 / 60%);
  backdrop-filter: blur(7px);
}
.quick-icon { display: inline-block; width: 24px; height: 24px; flex: none; background: currentColor; mask: var(--icon) center / contain no-repeat; }
.edit-icon { --icon: url('./assets/quick-replies/edit.svg'); }
.delete-icon { --icon: url('./assets/quick-replies/delete.svg'); }
.attach-icon { --icon: url('./assets/quick-replies/attach.svg'); }
.file-icon { --icon: url('./assets/quick-replies/document.svg'); }
.close-icon { --icon: url('./assets/quick-replies/close.svg'); width: 16px; height: 16px; }
@media (hover: hover) and (pointer: fine) {
  .quick-row:not(:hover):not(:focus-within) .quick-actions { opacity: 0; pointer-events: none; }
}
@media (prefers-reduced-motion: no-preference) {
  .quick-actions { transition: opacity 130ms ease; }
}
</style>
