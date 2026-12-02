<script setup lang="ts">
import { Paperclip, Pencil, Trash2, Zap } from '@lucide/vue'
import { computed, ref, shallowRef, useId, watch } from 'vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import MessageImage from './MessageImage.vue'
import { quickReplyCommand, useQuickReplies, type QuickReply } from './quickReplies'

defineProps<{ label: string; large?: boolean }>()
const text = defineModel<string>('text', { required: true })
const images = defineModel<File[]>('images', { required: true })
const { replies, ready, saving, error, update } = useQuickReplies()
const id = useId()
defineExpose({ focus: () => document.getElementById(id)?.focus() })
const filePicker = shallowRef<HTMLInputElement>()
const fileError = shallowRef('')
const quickOpen = shallowRef(false)
const editor = ref<(QuickReply & { original?: string })>()
const editorError = shallowRef('')
const command = computed(() => quickReplyCommand(text.value))
const matching = computed(() => replies.value.filter(reply => reply.shortcut.startsWith(command.value ?? '')))
const hasDraft = computed(() => Boolean(text.value.trim() || images.value.length))

watch(command, value => {
  if (value !== undefined) quickOpen.value = true
}, { immediate: true })

function attach(event: Event, toTemplate = false) {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  const valid = files.filter(file => file.type.startsWith('image/') && file.size > 0)
  const problem = files.length === valid.length ? '' : 'Некоторые файлы не удалось добавить. Выберите изображения.'
  if (toTemplate && editor.value) {
    editor.value.images = [...editor.value.images, ...valid]
    editorError.value = problem
  } else {
    images.value = [...images.value, ...valid]
    fileError.value = problem
  }
  input.value = ''
}

function useReply(reply: QuickReply) {
  if (command.value !== undefined || !text.value.trim()) text.value = reply.text
  else if (reply.text) text.value = `${text.value.trimEnd()}\n\n${reply.text}`
  images.value = [...images.value, ...reply.images]
  quickOpen.value = false
  editor.value = undefined
}

function handleShortcut(event: KeyboardEvent) {
  const reply = matching.value.find(item => item.shortcut === command.value) ?? matching.value[0]
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing || command.value === undefined || !reply) return
  event.preventDefault()
  useReply(reply)
}

function editReply(reply?: QuickReply) {
  editorError.value = ''
  editor.value = reply
    ? { ...reply, images: [...reply.images], original: reply.shortcut }
    : { shortcut: '', text: text.value.trim(), images: [...images.value] }
}

async function saveReply() {
  const draft = editor.value
  if (!draft || (!draft.text.trim() && !draft.images.length)) return
  const shortcut = draft.shortcut.trim().replace(/^\//, '').toLowerCase()
  if (!/^[\p{L}\p{N}_-]+$/u.test(shortcut)) {
    editorError.value = 'Введите сокращение из букв, цифр, дефисов или подчёркиваний.'
    return
  }
  if (shortcut !== draft.original && replies.value.some(reply => reply.shortcut === shortcut)) {
    editorError.value = 'Это сокращение уже занято. Выберите другое.'
    return
  }
  editorError.value = ''
  const updated = { shortcut, text: draft.text.trim(), images: [...draft.images] }
  const next = draft.original
    ? replies.value.map(reply => reply.shortcut === draft.original ? updated : reply)
    : [...replies.value, updated]
  if (await update(next)) editor.value = undefined
}
</script>

<template>
  <div class="space-y-2">
    <label class="block text-sm font-medium" :for="id">{{ label }}</label>
    <Textarea
      :id="id"
      v-model="text"
      rows="2"
      placeholder="Введите сообщение или / для быстрого ответа"
      :class="large ? 'field-sizing-fixed h-32 resize-none overflow-y-auto' : 'max-h-28 min-h-14 resize-y'"
      @keydown="handleShortcut"
    />

    <div class="flex flex-wrap gap-2">
      <Button type="button" size="sm" variant="outline" :aria-expanded="quickOpen" :aria-controls="`${id}-replies`" @click="quickOpen = !quickOpen">
        <Zap /> Быстрые ответы
      </Button>
      <Button type="button" size="sm" variant="outline" @click="filePicker?.click()">
        <Paperclip /> Прикрепить изображения
      </Button>
      <input ref="filePicker" type="file" multiple accept="image/*" class="hidden" aria-label="Выбрать изображения" @change="attach($event)">
    </div>

    <section v-if="quickOpen" :id="`${id}-replies`" class="space-y-2 rounded-lg border bg-card p-2" :aria-labelledby="`${id}-title`">
      <div class="flex flex-wrap items-center justify-between gap-1 px-1">
        <h3 :id="`${id}-title`" class="text-xs font-medium">Быстрые ответы</h3>
        <Button type="button" variant="ghost" size="sm" :disabled="!ready || saving || !hasDraft || command !== undefined" @click="editReply()">
          Сохранить как быстрый ответ
        </Button>
      </div>
      <ul v-if="matching.length" class="max-h-40 space-y-1 overflow-y-auto" aria-label="Сохранённые ответы">
        <li v-for="reply in matching" :key="reply.shortcut" class="flex min-w-0 items-center gap-1 rounded-md bg-muted/50 px-1">
          <Button type="button" variant="ghost" class="h-auto min-h-9 min-w-0 flex-1 justify-start px-1.5 text-start" @click="useReply(reply)">
            <span class="min-w-0">
              <span class="block truncate">/{{ reply.shortcut }}</span>
              <span class="block truncate text-xs font-normal text-muted-foreground">{{ reply.text || 'Сообщение с изображениями' }}</span>
            </span>
          </Button>
          <Paperclip v-if="reply.images.length" class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <Button type="button" variant="ghost" size="icon-sm" :disabled="!ready || saving" :aria-label="`Редактировать /${reply.shortcut}`" @click="editReply(reply)">
            <Pencil />
          </Button>
          <Button type="button" variant="ghost" size="icon-sm" :disabled="!ready || saving || editor?.original === reply.shortcut" :aria-label="`Удалить /${reply.shortcut}`" @click="update(replies.filter(item => item.shortcut !== reply.shortcut))">
            <Trash2 />
          </Button>
        </li>
      </ul>
      <p v-else class="px-1 py-2 text-xs text-muted-foreground">{{ replies.length ? 'Подходящих сокращений нет.' : 'Добавьте текст или изображение и сохраните быстрый ответ.' }}</p>

      <form v-if="editor" class="space-y-2 border-t px-1 pt-2" @submit.prevent="saveReply">
        <p class="text-xs font-medium">{{ editor.original ? `Редактирование /${editor.original}` : 'Новый быстрый ответ' }}</p>
        <Input v-model="editor.shortcut" aria-label="Сокращение быстрого ответа" placeholder="Например, бриф" autocomplete="off" />
        <Textarea v-model="editor.text" aria-label="Текст быстрого ответа" rows="2" class="max-h-32" />
        <input type="file" multiple accept="image/*" aria-label="Изображения быстрого ответа" class="w-full min-w-0 text-xs text-muted-foreground" @change="attach($event, true)">
        <ul v-if="editor.images.length" class="grid grid-cols-2 gap-2 sm:grid-cols-3" aria-label="Изображения быстрого ответа">
          <li v-for="(image, index) in editor.images" :key="index" class="min-w-0">
            <MessageImage :image="image" removable @remove="editor.images = editor.images.filter((_, i) => i !== index)" />
          </li>
        </ul>
        <div class="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" @click="editor = undefined">Отмена</Button>
          <Button type="submit" size="sm" :disabled="saving || !editor.shortcut.trim() || (!editor.text.trim() && !editor.images.length)">Сохранить</Button>
        </div>
        <p v-if="editorError" role="alert" class="text-xs text-destructive">{{ editorError }}</p>
      </form>
      <p v-if="error" role="alert" class="px-1 text-xs text-destructive">{{ error }}</p>
    </section>

    <ul v-if="images.length" aria-label="Прикреплённые изображения" class="grid grid-cols-2 gap-2 sm:grid-cols-3">
      <li v-for="(image, index) in images" :key="index" class="min-w-0">
        <MessageImage :image="image" removable @remove="images = images.filter((_, i) => i !== index)" />
      </li>
    </ul>
    <p v-if="fileError" role="alert" class="text-xs text-destructive">{{ fileError }}</p>
  </div>
</template>
