<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { workspaceRequest } from './workspace'
import type { ChatRemovalScope, TelegramChat } from './api'

const props = defineProps<{
  chats: TelegramChat[]; account: string; accountLabel: string; selection: boolean; crmOnly: boolean
  remove: (scope: ChatRemovalScope) => Promise<boolean>; actionError: string; localRemoval?: boolean
}>()
const emit = defineEmits<{ close: [] }>()
const allowed = ref<{ self: boolean; all: boolean }>()
const scope = ref<ChatRemovalScope | undefined>(props.crmOnly || props.localRemoval ? 'crm' : undefined)
const saving = ref(false)
const error = ref('')
const localOnly = computed(() => props.crmOnly || (props.localRemoval && !props.selection))
const hasGroup = computed(() => props.chats.some(chat => chat.group))
const subject = computed(() => hasGroup.value && props.chats.length === 1 ? 'группу'
  : props.selection ? 'выбранные чаты (' + props.chats.length + ')' : 'чат с ' + props.chats[0]?.recipient)
const canDelete = computed(() => !saving.value && (scope.value === 'crm' ? props.crmOnly || props.localRemoval : scope.value && allowed.value?.[scope.value]))
const checks = new AbortController()
onBeforeUnmount(() => checks.abort())
onMounted(async () => {
  if (localOnly.value) return
  try {
    const common = { self: true, all: true }
    for (const chat of props.chats) {
      const result = await workspaceRequest<typeof common>('chat-deletion-permissions', { chatId: chat.id, selection: props.selection }, props.account, checks.signal)
      common.self &&= result.self
      common.all &&= result.all
      if (!common.self && !common.all) break
    }
    allowed.value = common
    if (common.self && !props.localRemoval) scope.value = 'self'
  } catch (cause) {
    if (!checks.signal.aborted) error.value = cause instanceof Error ? cause.message : 'Не удалось проверить права в Telegram.'
  }
})
async function confirm() {
  if (!canDelete.value || !scope.value) return
  saving.value = true
  try { if (await props.remove(scope.value)) emit('close') }
  finally { saving.value = false }
}
</script>

<template>
  <Dialog :open="true" @update:open="open => { if (!open && !saving) emit('close') }">
    <DialogContent :show-close-button="false" @close-auto-focus.prevent>
      <DialogHeader>
        <DialogTitle>{{ localOnly ? 'Убрать ' + subject + ' из CRM?' : 'Удалить ' + subject + '?' }}</DialogTitle>
        <DialogDescription v-if="hasGroup">Переписка в Telegram сохранится, вы останетесь участником группы. Группа исчезнет из CRM и не вернётся при новых сообщениях.</DialogDescription>
        <DialogDescription v-else-if="scope === 'crm'">В Telegram вся переписка сохранится. Если собеседник напишет снова, чат вернётся в список {{ accountLabel }}. Его также можно открыть через поиск.</DialogDescription>
        <DialogDescription v-else-if="scope === 'all'">Вся переписка исчезнет из Telegram у {{ accountLabel }} и у собеседников. Отменить это действие нельзя.</DialogDescription>
        <DialogDescription v-else>Будет удалена вся переписка в Telegram у {{ accountLabel }}. Отменить это действие нельзя.</DialogDescription>
      </DialogHeader>
      <ul v-if="selection" aria-label="Выбранные чаты" class="max-h-24 overflow-y-auto text-sm text-muted-foreground">
        <li v-for="chat in chats" :key="chat.id">{{ chat.recipient }}</li>
      </ul>
      <fieldset v-if="!localOnly && (localRemoval || allowed?.self || allowed?.all)" class="space-y-2" :disabled="saving">
        <legend class="sr-only">У кого удалить переписку</legend>
        <label v-if="localRemoval || allowed?.self" class="flex items-center gap-2 rounded-md border p-3">
          <input v-model="scope" :value="localRemoval ? 'crm' : 'self'" type="radio" name="chat-removal-scope" class="accent-action-primary" />Только у меня
        </label>
        <label v-if="allowed?.all" class="flex items-center gap-2 rounded-md border p-3">
          <input v-model="scope" value="all" type="radio" name="chat-removal-scope" class="accent-action-primary" />Для всех
        </label>
      </fieldset>
      <p v-if="!localOnly && !error && !allowed" role="status" class="text-sm text-muted-foreground">Проверяем права в Telegram…</p>
      <p v-else-if="allowed && !allowed.all && (!allowed.self || selection)" role="status" class="text-sm text-muted-foreground">
        {{ selection ? 'Telegram не разрешает удаление для всех в части выбранных чатов.' : 'Telegram не разрешает удалить этот чат.' }}
      </p>
      <p v-if="error || actionError" role="alert" class="text-sm text-destructive">{{ error || actionError }}</p>
      <div class="flex justify-end gap-2">
        <Button variant="outline" :disabled="saving" @click="emit('close')">Отмена</Button>
        <Button v-if="scope === 'crm'" :disabled="!canDelete" @click="confirm">{{ saving ? 'Убираем…' : 'Убрать из CRM' }}</Button>
        <Button v-else variant="destructive" :disabled="!canDelete" @click="confirm">{{ saving ? 'Удаляем…' : scope === 'all' ? 'Удалить у всех' : scope === 'self' ? 'Удалить у меня' : 'Удалить чат' }}</Button>
      </div>
    </DialogContent>
  </Dialog>
</template>
