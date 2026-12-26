<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { Archive, ListMinus, Send, Trash2, X } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { attachmentError } from '../quickReplies'
import MessageComposer from '../MessageComposer.vue'
import { readDraft } from './text-links.mjs'
import type { OpenedBatch, Operator } from './workspace'
import { attachmentPayload, PartialAttachmentError, sendIntervalSeconds, telegramTestRequest, type AttachmentMode, type TelegramChat, type TelegramStageFolder, type TelegramTestState } from './api'

const props = defineProps<{
  chats: TelegramChat[]; operator?: string; archived: boolean; folder?: TelegramStageFolder
  drafts: NonNullable<OpenedBatch['drafts']>; sender?: Operator; refreshBatch: () => Promise<void>
}>()
const emit = defineEmits<{ clear: []; hide: []; remove: []; notice: [string]; done:[string,TelegramTestState]; busy:[boolean] }>()
const open=ref(false)
const text=ref('')
const files=ref<File[]>([])
const attachmentMode = ref<AttachmentMode>('grouped')
const partial = new Map<string, { files: File[]; caption?: string }>()
const error=ref('')
const progress=ref('')
const running=ref(false)
const checking = ref(false)
const total = computed(() => props.chats.length + props.drafts.length)
const canCheck = computed(() => props.sender?.ready && !props.sender.notice && !props.sender.hold)
const pending = computed(() => props.drafts.filter(draft => !draft.channel).length)
let currentRun: AbortController | undefined
const hasGroup = computed(() => props.chats.some(chat => chat.group))
const canSend = computed(() => {
  const visible = readDraft(text.value.trim()).text
  return Boolean(!checking.value && !hasGroup.value && (!props.folder || props.folder.status === 'ready') && !attachmentError(files.value, true) && props.chats.length && (visible.trim() || files.value.length) && visible.length <= (files.value.length ? 1024 : 4096))
})
async function checkRecipients() {
  if (checking.value || running.value || !canCheck.value) return
  checking.value = true
  emit('busy', true)
  error.value = ''
  try {
    await props.refreshBatch()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'Не удалось обновить пачку.'
  } finally {
    checking.value = false
    emit('busy', false)
  }
}
function stop() { currentRun?.abort() }
onBeforeUnmount(stop)
async function apply(action:'send'|'archive') {
  if(running.value || hasGroup.value || !props.chats.length || (action==='send' && !canSend.value)) return
  const roster=[...props.chats], operator=props.operator, archive=!props.archived, draft=text.value.trim()
  const folder = props.folder
  let skipped = 0
  currentRun = new AbortController()
  const { signal } = currentRun
  running.value=true;emit('busy',true);error.value='';progress.value=''
  try {
    const originals = [...files.value]
    const attachments = action === 'send' ? await attachmentPayload(originals) : []
    for(const [index,chat] of roster.entries()){
      if(signal.aborted) break
      progress.value=(index+1)+' из '+roster.length+' · '+chat.recipient
      const next = action === 'archive'
        ? await telegramTestRequest('archive', { chatId: chat.id, archived: archive }, operator)
        : await sendToChat(chat.id)
      if (next.skippedFolderRecipient) {
        skipped++
        emit('notice', 'Пропущено после изменения папки «' + folder?.label + '»: ' + skipped)
      }
      partial.delete(chat.id)
      emit('done',chat.id,next)
    }
    async function sendToChat(chatId: string) {
      const delivered = partial.get(chatId)
      const previouslySent = [...(delivered?.files ?? [])]
      const pending = originals.flatMap((file, index) => {
        const found = previouslySent.indexOf(file)
        if (found === -1) return [{ file, upload: attachments[index] }]
        previouslySent.splice(found, 1)
        return []
      })
      const caption = delivered?.caption === draft ? '' : draft
      if (!pending.length && !caption) return telegramTestRequest(undefined, {}, operator)
      try {
        return await telegramTestRequest('send', {
          ...(folder ? { folderId: folder.id, folderIds: folder.ids, folderSlot: folder.slot } : {}),
          chatId, text: caption, files: pending.map(item => item.upload), attachmentMode: attachmentMode.value, confirmed: 'yes',
        }, operator, signal)
      } catch (cause) {
        if (cause instanceof PartialAttachmentError) {
          const accepted = cause.sentAttachmentIndexes.map(i => pending[i].file)
          partial.set(chatId, {
            files: [...(delivered?.files ?? []), ...accepted],
            caption: cause.sentAttachmentIndexes.includes(0) && caption ? caption : delivered?.caption,
          })
        }
        throw cause
      }
    }
    if(!signal.aborted){open.value=false;text.value='';files.value=[];attachmentMode.value='grouped';partial.clear()}
  } catch(cause) {
    if (signal.aborted && cause === signal.reason) return
    error.value=(progress.value ? progress.value+' · ' : '')+(cause instanceof Error ? cause.message : 'Действие не выполнено.')
  } finally { currentRun=undefined;running.value=false;emit('busy',false);progress.value='' }
}
function showComposer() {error.value='';open.value=true}
function dialogOpen(value:boolean) {if(!running.value && !checking.value) open.value=value}
</script>
<template>
  <Transition name="board-actions">
  <div v-if="total || running" role="group" aria-label="Действия с выбранными чатами"
    class="board-actions chat-selection-actions z-30 flex max-w-[calc(100vw-1rem)] flex-wrap items-center justify-center gap-2 rounded-xl border bg-card p-2 shadow-lg">
    <span role="status" class="px-1 text-xs font-medium">{{ progress || 'Выбрано: '+total }}<template v-if="drafts.length && !running"> · Доступно: {{ chats.length }}</template></span>
    <Button v-if="!hasGroup" size="sm" :disabled="running || checking" @click="showComposer"><Send/>Отправить сообщение</Button>
    <template v-if="!drafts.length">
      <Button v-if="!hasGroup" size="sm" variant="outline" :disabled="running" @click="apply('archive')"><Archive/>{{ archived ? 'Вернуть в чаты' : 'Архивировать' }}</Button>
      <Button size="sm" variant="outline" :disabled="running" @click="emit('hide')"><ListMinus/>Убрать из CRM</Button>
      <Button v-if="!hasGroup" size="sm" variant="outline" class="text-destructive" :disabled="running" @click="emit('remove')"><Trash2/>Удалить</Button>
    </template>
    <Button size="icon-sm" variant="ghost" :disabled="running" aria-label="Снять выделение" @click="emit('clear');error=''"><X/></Button>
    <p v-if="error && !open" role="alert" class="basis-full text-center text-xs text-destructive">{{ error }}</p>
  </div>
  </Transition>
  <Dialog :open="open" @update:open="dialogOpen">
    <DialogContent class="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
      <DialogHeader><DialogTitle>Сообщение выбранным чатам</DialogTitle>
        <DialogDescription>{{ sender?.label || '@' + operator }} <template v-if="folder">· {{ folder.label }} </template>· Выбрано: {{ total }} · Получателей: {{ chats.length }} · Интервал: {{ sendIntervalSeconds }} с</DialogDescription>
      </DialogHeader>
      <p v-if="chats.length" class="max-h-20 overflow-y-auto text-xs text-muted-foreground">{{ chats.map(c=>c.recipient).join(', ') }}</p>
      <div v-if="drafts.length" class="grid gap-2 rounded-xl bg-muted p-3 text-sm">
        <p role="status">В отправку не входят черновики ({{ drafts.length }}).<template v-if="drafts.length > pending"> Требуют сверки из-за пометки «Канал» — {{ drafts.length - pending }}.</template></p>
        <p class="max-h-16 overflow-y-auto text-xs text-muted-foreground">{{ drafts.map(d => '@' + d.peer).join(', ') }}</p>
        <template v-if="pending">
          <p v-if="!canCheck" class="text-xs">Поиск недоступен<template v-if="sender?.waitUntil"> до {{ new Date(sender.waitUntil).toLocaleTimeString('ru') }}</template>. Автоматической отправки не будет.</p>
          <Button v-else size="sm" variant="outline" :disabled="checking || running" @click="checkRecipients">{{ checking ? 'Проверяем…' : 'Обновить чаты пачки без отправки' }}</Button>
        </template>
      </div>
      <MessageComposer v-model:text="text" v-model:images="files" v-model:attachment-mode="attachmentMode" compact :operator="operator" :disabled="running || checking" label="Общее сообщение">
        <template #send><Button type="button" class="h-12 rounded-lg bg-action-primary text-black" :disabled="running || !canSend" :aria-label="'Отправить выбранным · ' + chats.length" @click="apply('send')"><span class="send-icon" aria-hidden="true" />Отправить · {{ chats.length }}</Button></template>
      </MessageComposer>
      <div v-if="running" class="flex items-center justify-between gap-2"><span role="status" class="text-xs">{{ progress }}</span>
        <Button size="sm" variant="outline" @click="stop">Остановить после текущего</Button>
      </div>
      <p v-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>
    </DialogContent>
  </Dialog>
</template>
