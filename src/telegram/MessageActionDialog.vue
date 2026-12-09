<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import LinkTextField from './LinkTextField.vue'
import { readDraft, writeDraft } from './text-links.mjs'
import AccountContactSearch from './AccountContactSearch.vue'
import { telegramTestRequest, type MessageAction, type MessageOptions, type TelegramChat, type TelegramContact, type TelegramTestMessage, type TelegramTestState } from './api'
import { workspaceRequest } from './workspace'

const props = defineProps<{
  action: Exclude<MessageAction, 'reply' | 'copy' | 'quick-reply'>; message: TelegramTestMessage; permissions?: MessageOptions; pinning?: boolean; albumMessageIds?: number[]
  chatId: string; recipient: string; dialogs: TelegramChat[]; operator?: string; selfId?: number
}>()
const emit = defineEmits<{ close: []; done: [state: TelegramTestState]; hidePin: [] }>()
const original = props.message.text
const originalDraft = writeDraft(original, props.message.links, props.message.emojis)
const text = ref(originalDraft)
const pinForBoth = ref(false)
const deleteScope = ref<'self' | 'all'>(props.permissions?.deleteSelf ? 'self' : 'all')
const destination = ref('')
const contact = ref<TelegramContact>()
const saving = ref(false)
const error = ref('')
let mounted = true
onBeforeUnmount(() => { mounted = false })
const targets = computed(() => {
  const rows = props.dialogs.filter(row => !props.operator || Number(row.id) !== props.selfId)
    .map(row => ({ id: row.id, label: row.recipient }))
  if (props.operator && props.selfId) rows.unshift({ id: 'self', label: 'Избранное' })
  if (contact.value && !rows.some(row => row.id === String(contact.value!.id)))
    rows.push({ id: String(contact.value.id), label: contact.value.name + (contact.value.username ? ' · @' + contact.value.username : '') })
  return rows
})
const pinning = props.pinning ?? !props.message.pinned
const personalChat = Number(props.chatId) !== props.selfId
const titles = { edit: 'Изменить сообщение', forward: props.albumMessageIds ? 'Переслать альбом' : 'Переслать сообщение', pin: pinning ? 'Закрепить сообщение' : 'Хотите открепить сообщение?', delete: props.albumMessageIds ? 'Удалить альбом' : 'Удалить сообщение' }
const buttons = computed(() => ({ edit: 'Сохранить', forward: 'Переслать', pin: pinning ? 'Закрепить' : !personalChat ? 'Открепить' : pinForBoth.value ? 'Открепить для всех' : 'Скрыть в CRM',
  delete: deleteScope.value === 'all' ? 'Удалить у всех' : 'Удалить у меня' }))
const isText = props.message.kind === 'text'
const limit = isText ? 4096 : 1024
const ready = computed(() => {
  if (props.action === 'edit') {
    const visible = readDraft(text.value).text
    return text.value !== originalDraft && visible.length <= limit && (!isText || !!visible.trim())
  }
  if (props.action === 'forward') return targets.value.some(row => row.id === destination.value)
  return true
})
async function pickContact(person: TelegramContact) {
  contact.value = person
  destination.value = String(person.id)
}
async function submit() {
  if (!ready.value || saving.value) return
  saving.value = true
  error.value = ''
  const account = props.operator
  const base = { chatId: props.chatId, messageId: props.message.id }
  let next: TelegramTestState
  try {
    switch (props.action) {
      case 'edit':
        next = await telegramTestRequest('edit-message', { ...base, text: text.value, expectedText: original, expectedDraft: originalDraft }, account)
        break
      case 'pin':
        if (!pinning && personalChat && !pinForBoth.value) {
          emit('hidePin')
          return
        }
        next = await telegramTestRequest('pin-message', { ...base, pinned: pinning, onlyForSelf: pinning && !pinForBoth.value }, account)
        break
      case 'delete':
        next = await telegramTestRequest('delete-message', { ...base, albumMessageIds: props.albumMessageIds, scope: deleteScope.value, confirmed: 'yes' }, account)
        break
      case 'forward': {
        const targetChatId = destination.value
        const person = contact.value
        if (person && String(person.id) === targetChatId && !props.dialogs.some(row => row.id === targetChatId)) {
          const opened = await workspaceRequest<{ chatId: string }>('open-contact', { userId: person.id, username: person.username }, account)
          if (!mounted) return
          if (opened.chatId !== targetChatId) throw new Error('Адресат изменился. Выберите его ещё раз.')
        }
        next = await telegramTestRequest('forward-message', { ...base, albumMessageIds: props.albumMessageIds, targetChatId, confirmed: 'yes' }, account)
        break
      }
    }
    if (mounted) emit('done', next)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'Не удалось выполнить действие. Попробуйте ещё раз.'
  } finally { saving.value = false }
}
</script>

<template>
  <Dialog :open="true" @update:open="value => { if (!value && !saving) emit('close') }">
    <DialogContent :show-close-button="false" class="max-h-[90dvh] overflow-y-auto" @close-auto-focus.prevent>
      <DialogHeader>
        <DialogTitle>{{ titles[action] }}</DialogTitle>
        <DialogDescription>{{ recipient }}<template v-if="albumMessageIds && (action === 'forward' || action === 'delete')"> · Вложений в альбоме: {{ albumMessageIds.length }}</template></DialogDescription>
      </DialogHeader>
      <form class="grid min-w-0 gap-4" @submit.prevent="submit">
        <fieldset :disabled="saving" class="grid min-w-0 gap-3">
          <div v-if="action === 'edit'" class="grid gap-1.5 text-sm">
            <span>{{ isText ? 'Текст сообщения' : 'Подпись к вложению' }}</span>
            <LinkTextField v-model="text" :label="isText ? 'Текст сообщения' : 'Подпись к вложению'" class="min-h-24 max-h-72" :limit="limit" :disabled="saving" />
          </div>
          <blockquote v-else class="line-clamp-3 whitespace-pre-wrap break-words border-l-2 border-action-primary pl-2.5 text-sm">{{ message.text || message.label || 'Сообщение' }}</blockquote>
          <template v-if="action === 'forward'">
            <AccountContactSearch v-if="operator" :operator="operator" ready visible :disabled="saving" :open-contact="pickContact" />
            <fieldset class="grid gap-1">
              <legend class="mb-1.5 text-sm font-medium">Кому переслать</legend>
              <div class="grid max-h-[30dvh] gap-1 overflow-y-auto">
                <label v-for="row in targets" :key="row.id" class="flex min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 hover:bg-muted">
                  <input v-model="destination" type="radio" name="forward-target" :value="row.id" class="accent-action-primary" />
                  <span class="truncate">{{ row.label }}</span>
                </label>
              </div>
            </fieldset>
          </template>
          <label v-if="action === 'pin' && personalChat" class="flex items-center gap-2">
            <input v-model="pinForBoth" type="checkbox" class="accent-action-primary" />
            {{ pinning ? 'Также закрепить у собеседника' : 'Открепить для всех' }}
          </label>
          <p v-if="action === 'pin' && !pinning && personalChat" class="text-xs text-muted-foreground">
            {{ pinForBoth ? 'Сообщение будет откреплено в Telegram у обоих участников.' : 'Плашка скроется только в этом браузере CRM.' }}
          </p>
          <fieldset v-if="action === 'delete'" class="grid gap-2">
            <legend class="sr-only">Удалить сообщение</legend>
            <label v-if="permissions?.deleteSelf" class="flex items-center gap-2">
              <input v-model="deleteScope" type="radio" name="delete-scope" value="self" class="accent-action-primary" /> Только у меня
            </label>
            <label v-if="permissions?.deleteAll" class="flex items-center gap-2">
              <input v-model="deleteScope" type="radio" name="delete-scope" value="all" class="accent-action-primary" /> У всех участников
            </label>
          </fieldset>
        </fieldset>
        <p v-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>
        <div class="flex justify-end gap-2">
          <Button type="button" variant="outline" :disabled="saving" @click="emit('close')">Отмена</Button>
          <Button type="submit" :variant="action === 'delete' ? 'destructive' : 'default'" :disabled="!ready || saving">
            {{ saving ? 'Выполняется…' : buttons[action] }}
          </Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
</template>
