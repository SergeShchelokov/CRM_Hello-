<script setup lang="ts">
import { computed, provide, ref } from 'vue'
import { useIntervalFn, useTimestamp } from '@vueuse/core'
import { DropdownMenuRoot, DropdownMenuTrigger, DropdownMenuPortal, DropdownMenuContent, DropdownMenuItem } from 'reka-ui'
import { Paperclip } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import QuickReplyDialog from '../QuickReplyDialog.vue'
import { attachmentError, templateAttachmentError, type QuickReply } from '../quickReplies'
import AttachmentStrip from '../AttachmentStrip.vue'
import AddTelegramAccount from './AddTelegramAccount.vue'
import BatchCardFooter from './BatchCardFooter.vue'
import BatchPicker from './BatchPicker.vue'
import ChatEmojiPicker from './ChatEmojiPicker.vue'
import ChatSidebar from './ChatSidebar.vue'
import LinkTextField from './LinkTextField.vue'
import TelegramAccountIdentity from './TelegramAccountIdentity.vue'
import { emojiAccountKey } from './account-emoji'
import { attachmentPayload, sendIntervalSeconds, type AttachmentMode } from './api'
import { readDraft } from './text-links.mjs'
import { operatorLabel, usedBatchNumbers, workspaceRequest, type BatchAssignment, type Campaign, type OpenedBatch, type Operator, type Workspace } from './workspace'

const props = defineProps<{ workspace: Workspace }>()
const emit = defineEmits<{ changed: []; assignmentsChanged: [rows: BatchAssignment[]]; openAccount:[name:string, batch?:OpenedBatch] }>()
const dailyGoal = 360
const focusName = ref('')
const account = computed(() => focusName.value || props.workspace.accounts[0]?.name || '')
provide(emojiAccountKey, account)
const picker = ref<{ name:string; previous:number | null }>()
const pickerAccount = computed(() => props.workspace.accounts.find(item => item.name === picker.value?.name))
const namedBatches = computed(() => new Map(props.workspace.namedBatches?.map(batch => [batch.number, batch])))
const assignments = computed(() => props.workspace.assignments ?? [])
const assignedTo = computed(() => new Map(assignments.value.map(row => [row.batch, row.account])))
const usedBatches = computed(() => usedBatchNumbers(props.workspace))
function isActive(job: Campaign) { return job.state === 'running' || job.state === 'paused' }
const active = computed(() => props.workspace.jobs.filter(isActive))
const clock = useTimestamp({ scheduler: update => useIntervalFn(update, 1000) })
const now = computed(() => clock.value + (props.workspace.simulationOffset ?? 0))
const canSkipRest = computed(() => props.workspace.simulationOffset !== undefined &&
  active.value.some(job => job.state === 'running' && job.cooldownUntil > now.value))
function skipRest() {
  void act(async () => { await workspaceRequest('qa-skip-rest', {}); emit('changed') })
}
const stopRequest = ref<{ campaignIds: number[]; assignments: BatchAssignment[] }>()
const reservedBatches = computed(() => new Set(props.workspace.reservedBatches ?? active.value.map(job => job.batch)))
const queuedBatches = computed(() => new Set(props.workspace.queuedBatches ?? reservedBatches.value))
const startable = computed(() => assignments.value.filter(row => {
  const item = props.workspace.accounts.find(item => item.name === row.account)
  return item?.ready && !item.hold && !item.notice && !reservedBatches.value.has(row.batch)
    && !active.value.some(job => job.account === row.account)
}))
const text = ref('')
const seconds = sendIntervalSeconds
const files = ref<File[]>([])
const attachmentMode = ref<AttachmentMode>('grouped')
const input = ref<HTMLInputElement>()
const editor = ref<InstanceType<typeof LinkTextField>>()
const repliesOpen = ref(false)
const openingAccount = ref('')
const busy = ref(false)
const error = ref('')
const visible = computed(() => readDraft(text.value.trim()).text)
const limit = computed(() => files.value.length ? 1024 : 4096)
const draftFileIssue = computed(() => attachmentError(files.value, true))
const canStart = computed(() => !busy.value && !draftFileIssue.value && startable.value.length > 0 &&
  (visible.value.trim().length > 0 || files.value.length > 0) && visible.value.length <= limit.value)
const refill = computed(() => props.workspace.refill)
const refillOpen = ref(false)
const refillBatch = ref(50)
const refillAccount = ref<string>()
function availableForRefill(item: Operator) {
  return item.ready && !item.hold && !item.notice && item.next_at <= now.value &&
    item.name !== 'izumrudov' && item.label?.toLowerCase() !== '@izumrudov' &&
    !active.value.some(job => job.account === item.name) && !assignments.value.some(row => row.account === item.name)
}
const refillBlocked = computed(() => refillAccount.value === undefined
  ? !!active.value.length || !!assignments.value.length
  : !props.workspace.accounts.some(item => item.name === refillAccount.value && availableForRefill(item)))
const preview = ref<{ id: string; accounts: string[]; batch: number; batches: number; seconds: number; shortcut: string }>()
const draft = computed(() => preview.value?.id === props.workspace.refillDraft?.id ? props.workspace.refillDraft : undefined)
const refillNames = computed(() => preview.value?.accounts.map(name => props.workspace.accounts.find(row => row.name === name)?.label || '@' + name))
function previewRefill(name?: string) {
  if (busy.value) return
  refillAccount.value = name
  preview.value = undefined
  refillOpen.value = true
  void act(async () => {
    preview.value = await workspaceRequest('prepare-refill', { batch: refillBatch.value, account: name })
    emit('changed')
  })
}
function startRefill() {
  if (!draft.value?.ready || !preview.value || preview.value.batch !== refillBatch.value || refillBlocked.value) return
  const plan = preview.value
  void act(async () => {
    await workspaceRequest('start-refill', { ...plan, confirmed:'yes' })
    refillOpen.value = false
    preview.value = undefined
    emit('changed')
  })
}
const cards = computed(() => props.workspace.accounts.map(item => {
  const assigned = assignments.value.find(row => row.account === item.name)?.batch
  const batchToOpen = assigned ?? active.value.find(job => job.account === item.name && job.state === 'paused')?.batch
  const jobs = active.value.filter(row => row.account === item.name).map(job => {
    const run = props.workspace.refills?.find(row => row.id === -job.round) ?? refill.value
    const totals = run?.id === -job.round && run.accounts.find(row => row.account === item.name)
    return { ...job, ...(run && totals ? { ...totals, total: run.goal } : {}),
      singleRefill: !!totals && run?.accounts.length === 1 }
  })
  return { item, assigned, batchToOpen, jobs }
}))
async function act(operation:()=>Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try { await operation() }
  catch (cause) { error.value = cause instanceof Error ? cause.message : 'Действие не выполнено.' }
  finally { busy.value = false }
}
function openChats(item: Operator, assigned?: number) {
  if (!item.ready || !assigned) {
    emit('openAccount', item.name)
    return
  }
  void act(async () => {
    openingAccount.value = item.name
    try {
      const result = await workspaceRequest<Pick<OpenedBatch, 'chatIds' | 'unavailable' | 'duplicates' | 'drafts'>>('open-batch-chats', { batch: assigned }, item.name)
      emit('openAccount', item.name, { number: assigned, name: namedBatches.value.get(assigned)?.name, ...result })
    } finally { openingAccount.value = '' }
  })
}
function openPicker(item: Operator, previous?: number) {
  focusName.value = item.name
  picker.value = {name:item.name, previous:previous ?? null}
}
function setFiles(next: File[], validate = attachmentError) {
  error.value = validate(next, true)
  if (error.value) return false
  files.value = next
  return true
}
function attach(event: Event) {
  const picker = event.currentTarget as HTMLInputElement
  if (picker.files?.length) setFiles([...files.value, ...Array.from(picker.files)])
  picker.value = ''
}
function paste(event: ClipboardEvent) {
  if (event.defaultPrevented || !event.clipboardData?.files.length) return
  event.preventDefault()
  setFiles([...files.value, ...Array.from(event.clipboardData.files)])
}
function removeFile(index: number) {
  files.value = files.value.filter((_, i) => i !== index)
  error.value = ''
}
function useReply(reply: QuickReply) {
  if (!setFiles([...reply.images], templateAttachmentError)) return false
  attachmentMode.value = reply.attachmentMode ?? 'grouped'
  text.value = reply.text
  return true
}
function clearDraft() {
  text.value = ''
  files.value = []
  attachmentMode.value = 'grouped'
  error.value = ''
}
function start() {
  if (!canStart.value) return
  const body = { assignments:startable.value.map(row => ({...row})), seconds:seconds.value, text:text.value, confirmed:'yes' }
  void act(async () => {
    await workspaceRequest('start-assigned', { ...body, attachmentMode:attachmentMode.value, files:await attachmentPayload(files.value) })
    clearDraft()
    emit('changed')
  })
}
function control(job:Campaign, action:string, peer?:string) {
  void act(async () => { await workspaceRequest('control',{batch:job.batch,campaignId:job.id,action,peer}); emit('changed') })
}
function queueSnapshot() {
  return { campaignIds: active.value.map(job => job.id), assignments: assignments.value.map(row => ({ ...row })) }
}
function pauseAll() {
  void act(async () => {
    await workspaceRequest('pause-all', { ...queueSnapshot(), confirmed: 'yes' })
    emit('changed')
  })
}
function showStopDialog(open: boolean) {
  if (busy.value) return
  error.value = ''
  stopRequest.value = open ? queueSnapshot() : undefined
}
function stopAll() {
  const snapshot = stopRequest.value
  if (!snapshot) return
  void act(async () => {
    await workspaceRequest('stop-all', { ...snapshot, confirmed: 'yes' })
    stopRequest.value = undefined
    emit('changed')
  })
}
function unassign(name:string, previous:number) {
  void act(async () => {
    const { assignments } = await workspaceRequest<{ assignments: BatchAssignment[] }>('assign-batch', {batch:null, previous}, name)
    emit('assignmentsChanged', assignments)
  })
}
</script>

<template>
  <div class="batch-layout mx-auto grid min-h-0 w-full max-w-[1624px] flex-1 gap-4 px-3 py-3 md:gap-x-5 md:py-6">
    <ChatSidebar aria-label="Аккаунты" :resizable="false">
      <header class="flex h-10 shrink-0 items-center lg:h-16">
        <p class="flex items-baseline gap-2 whitespace-nowrap leading-none tabular-nums" title="Уникальные получатели за сегодня по Екатеринбургу">
          <span class="sr-only">Сегодня отправлено получателям: </span>
          <span class="text-3xl leading-none text-action-primary lg:text-[40px]">{{ workspace.dailySent ?? '—' }}</span>
          <span class="text-base leading-none text-muted-foreground"><span aria-hidden="true">/ </span><span class="sr-only">из </span>{{ dailyGoal }}</span>
        </p>
      </header>
      <div class="account-heading flex shrink-0 flex-wrap items-start justify-between gap-2">
        <h2 class="text-xl font-medium leading-6">Аккаунты</h2>
        <div class="ml-auto flex flex-wrap items-center justify-end gap-2">
          <Button v-if="canSkipRest" size="sm" variant="outline" :disabled="busy" @click="skipRest">Пропустить паузу</Button>
          <Button v-if="active.some(job => job.state === 'running' || job.resumeAfter)" size="sm" variant="outline" :disabled="busy"
            title="Приостановить все очереди с сохранением прогресса" @click="pauseAll">Пауза для всех</Button>
          <Dialog :open="!!stopRequest" @update:open="showStopDialog">
            <DialogTrigger as-child>
              <Button size="sm" variant="outline" :disabled="busy || (!active.length && !assignments.length)">Остановить все</Button>
            </DialogTrigger>
            <DialogContent :show-close-button="false">
              <DialogHeader>
                <DialogTitle>Остановить все пачки?</DialogTitle>
                <DialogDescription>Очередь остановится для всех аккаунтов. Таймеры сбросятся, и пачки потребуется назначить заново.</DialogDescription>
              </DialogHeader>
              <p v-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>
              <DialogFooter>
                <Button variant="outline" :disabled="busy" @click="showStopDialog(false)">Отмена</Button>
                <Button variant="destructive" :disabled="busy" @click="stopAll">Остановить все</Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
          <AddTelegramAccount v-if="workspace.simulationOffset === undefined" @changed="emit('changed')" />
        </div>
      </div>
      <div class="min-h-0 space-y-4 overflow-y-auto overscroll-contain">
        <article v-for="{item,assigned,batchToOpen,jobs} in cards" :key="item.name" :aria-label="item.label || '@'+item.name"
          class="chat-panel flex min-h-[130px] flex-col justify-between gap-3 rounded-2xl bg-card p-3 dark:bg-[#18181b]"
          :class="{ 'inset-ring-2 inset-ring-action-primary': account===item.name }"
          @pointerdown="focusName=item.name" @focusin="focusName=item.name">
          <div class="flex min-h-10 flex-1 items-center gap-3">
            <button type="button" class="min-w-0 flex-1 rounded-lg text-left" :aria-pressed="account===item.name" @click="focusName=item.name">
              <TelegramAccountIdentity :account="item.name" :label="item.label || '@'+item.name" :profile="item.profile" :notice="item.notice" :phase="item.phase ?? (item.ready ? 'ready' : 'idle')" show-handle compact />
            </button>
            <DropdownMenuRoot>
              <DropdownMenuTrigger as-child><Button variant="ghost" size="icon" class="size-10 rounded-full" :aria-label="'Действия аккаунта ' + (item.label || item.name)">
                <span class="batch-more size-6 bg-current" /></Button></DropdownMenuTrigger>
              <DropdownMenuPortal><DropdownMenuContent align="end" :side-offset="4" class="z-50 grid gap-1 rounded-lg border bg-popover p-1 text-sm shadow-md">
                <DropdownMenuItem class="menu-item" :disabled="busy" @select="openChats(item,batchToOpen)">
                  {{ !item.ready ? 'Подключить аккаунт' : batchToOpen ? 'Открыть в чатах · ' + (namedBatches.get(batchToOpen)?.name ?? 'Пачка №' + batchToOpen) : 'Открыть чаты' }}
                </DropdownMenuItem>
                <DropdownMenuItem v-if="availableForRefill(item)" class="menu-item" :disabled="busy" @select="previewRefill(item.name)">Добор до 40</DropdownMenuItem>
                <DropdownMenuItem v-if="assigned" class="menu-item" :disabled="busy" @select="unassign(item.name,assigned)">Снять назначение</DropdownMenuItem>
              </DropdownMenuContent></DropdownMenuPortal>
            </DropdownMenuRoot>
          </div>
          <p v-if="item.hold" class="text-xs text-destructive">{{ item.hold }}</p>
          <p v-if="openingAccount===item.name" role="status" class="text-xs text-muted-foreground">Открываем чаты пачки…</p>
          <BatchCardFooter v-if="!jobs.length" :wait-until="item.waitUntil" :assigned="assigned" :option="assigned ? namedBatches.get(assigned) : undefined" :ready="item.ready" :busy="busy || !!item.hold || !!item.notice" :now="now" @choose="openPicker(item, assigned)" />
          <template v-for="job in jobs" :key="job.id">
            <div v-for="row in job.uncertain" :key="row.peer" class="space-y-1.5 text-xs">
              <p>@{{ row.peer }} · {{ row.reason }}</p>
              <Button size="sm" variant="outline" :disabled="busy" @click="control(job,'sent',row.peer)">Отметить отправленным</Button>
              <Button size="sm" variant="ghost" :disabled="busy" @click="control(job,'skip',row.peer)">Исключить</Button>
            </div>
            <p v-if="job.state === 'running' && !item.waitUntil && !job.current && item.next_at - now > 2000 && !job.cooldownUntil" class="text-xs text-muted-foreground">
              Следующая отправка после {{ new Date(item.next_at).toLocaleTimeString('ru') }}
            </p>
            <BatchCardFooter :job="job" :wait-until="item.waitUntil" :single-refill="job.singleRefill" :option="namedBatches.get(job.batch)" :ready="item.ready" :busy="busy" :held="!!item.hold" :now="now" @control="control" />
          </template>
        </article>
      </div>
    </ChatSidebar>
    <section aria-label="Настройка отправки" class="flex min-h-0 min-w-0 flex-col gap-4">
      <div data-batch-navigation class="hidden min-w-0 shrink-0 empty:hidden lg:block" />
      <h2 class="text-center text-xl font-medium leading-6">Быстрое сообщение и способ отправки</h2>
      <div class="mt-auto flex min-h-0 flex-col gap-4">
        <p v-if="!stopRequest && (error || draftFileIssue)" role="alert" class="text-sm text-destructive">{{ error || draftFileIssue }}</p>
        <p v-if="startable.length < assignments.length" role="status" class="text-xs text-muted-foreground">
          Готово к запуску {{ startable.length }} из {{ assignments.length }}. Остальные назначения сохранятся.
        </p>
        <fieldset v-if="files.length" class="grid min-w-0 gap-2" :disabled="busy">
          <AttachmentStrip v-model:attachment-mode="attachmentMode" :files="files" label="Прикреплённые файлы" @remove="removeFile" />
        </fieldset>
        <LinkTextField ref="editor" v-model="text" label="Общее сообщение для назначенных пачек" placeholder="Введите сообщение…" :limit="limit" :disabled="busy" @paste="paste"
          :clearable="Boolean(text || files.length)" @clear="clearDraft(); editor?.focus()"
          class="chat-panel h-[min(352px,32dvh)] rounded-2xl border-0 bg-card p-4 leading-[22px] md:text-base dark:bg-[#0f0f12]" />
        <div class="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" :disabled="busy || !!active.length || !!assignments.length" @click="previewRefill()">Добор до 40</Button>
          <span v-if="assignments.length && !active.length" class="text-xs text-muted-foreground">Для добора снимите назначения пачек</span>
          <span v-else-if="refill" class="text-xs text-muted-foreground" role="status">
            {{ { running: 'Добор', paused: 'Добор на паузе', stopped: 'Добор остановлен', done: 'Добор завершён', exhausted: 'Пачки закончились' }[refill.state] }}
            · {{ refill.accounts.reduce((n, row) => n + row.sent, 0) }} из {{ refill.accounts.length * refill.goal }}
          </span>
          <span v-if="refill?.reportIssue" class="text-xs text-destructive">{{ refill.reportIssue }}</span>
        </div>
        <Dialog v-model:open="refillOpen">
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Добор до 40{{ refillAccount ? ' · ' + operatorLabel(workspace.accounts, refillAccount) : ' на аккаунт' }}</DialogTitle>
              <DialogDescription>«Первое самое» · 3 секунды между получателями. После 20 успешных отправок очередь ждёт 30 минут. {{ refillAccount ? 'Работает только выбранный аккаунт. Занятые пачки и ранее обработанные контакты пропускаются.' : 'Следующий аккаунт продолжит с первой необработанной строки.' }}</DialogDescription>
            </DialogHeader>
            <div class="flex items-center gap-3">
              <label class="text-sm">С пачки № <input v-model.number="refillBatch" type="number" min="35" class="w-20 rounded-md border bg-muted px-2 py-1.5" :disabled="busy" /></label>
              <Button size="sm" variant="outline" :disabled="busy" @click="previewRefill(refillAccount)">Проверить</Button>
            </div>
            <template v-if="preview && preview.batch === refillBatch">
              <p class="text-sm">{{ refillAccount ? '1 аккаунт' : preview.accounts.length + ' аккаунтов' }} · до {{ preview.accounts.length * 40 }} получателей · доступно пачек {{ preview.batches }}</p>
              <p class="text-xs leading-5 text-muted-foreground">{{ refillNames?.join(' → ') }}</p>
              <p role="status" class="text-sm">{{ draft?.issue || (draft?.ready ? 'Шаблон загружен. Вложений ' + draft.files : 'Проверяем шаблон…') }}</p>
            </template>
            <p v-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>
            <DialogFooter>
              <Button variant="outline" :disabled="busy" @click="refillOpen = false">Отмена</Button>
              <Button :disabled="busy || !draft?.ready || preview?.batch !== refillBatch || refillBlocked" @click="startRefill">Начать отправку</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-2.5" role="group" aria-label="Интервал в секундах">
            <button v-for="value in [0,1,2,3]" :key="value" :aria-pressed="seconds===value" :aria-label="value + ' с'" :disabled="busy"
              class="size-10 rounded-full bg-muted text-muted-foreground aria-pressed:bg-action-primary aria-pressed:text-action-primary-foreground" @click="seconds=value">{{ value }}</button>
          </div>
          <div class="ml-auto flex shrink-0 items-center gap-2">
            <input ref="input" type="file" multiple class="hidden" aria-label="Выбрать вложения" @change="attach">
            <Button size="icon" variant="ghost" aria-label="Прикрепить файл" title="Прикрепить файл" :disabled="busy" @click="input?.click()"><Paperclip /></Button>
            <ChatEmojiPicker :operator="account" @pick="value => editor?.insertText(value)"><Button size="icon" variant="ghost" aria-label="Выбрать эмодзи" title="Выбрать эмодзи" :disabled="busy"><span class="batch-emoji size-6 bg-current" /></Button></ChatEmojiPicker>
            <Button size="icon" variant="secondary" aria-label="Быстрые ответы" title="Быстрые ответы" class="size-12" :disabled="busy" @click="repliesOpen=true"><span class="batch-quick size-6 bg-action-primary" /></Button>
            <Button size="icon" class="size-12 bg-action-primary text-action-primary-foreground" aria-label="Отправить по назначенным пачкам" title="Отправить по назначенным пачкам"
              :disabled="!canStart" @click="start"><span class="batch-send size-6 bg-current" /></Button>
          </div>
        </div>
      </div>
    </section>
    <BatchPicker v-if="picker && pickerAccount" :account="pickerAccount" :previous="picker.previous" :assigned-to="assignedTo" :queued-batches="queuedBatches" :reserved-batches="reservedBatches" :used-batches="usedBatches" @close="picker=undefined" @saved="emit('assignmentsChanged', $event)" />
    <QuickReplyDialog v-model:open="repliesOpen" telegram :operator="account" :draft-text="text" :draft-files="files" :grouped="attachmentMode === 'grouped'" :apply="useReply" />
  </div>
</template>

<style scoped>
.batch-layout { grid-template-rows: minmax(0, .85fr) minmax(0, 1fr); }
.menu-item { cursor: pointer; padding: .375rem .625rem; border-radius: .375rem; outline: none; }
.menu-item[data-highlighted] { background: var(--accent); }
.batch-more { mask: url('@/assets/batches/batch-more.svg') center / contain no-repeat; }
.batch-quick { mask: url('@/assets/chat/composer-quick.svg') center / contain no-repeat; }
.batch-emoji { mask: url('@/assets/chat/composer-emoji.svg') center / contain no-repeat; }
.batch-send { mask: url('@/assets/chat/composer-send.svg') center / contain no-repeat; }
@media (min-width:48rem) {
  .batch-layout { grid-template-columns: clamp(16rem,25.125vw,402px) minmax(0,1fr); grid-template-rows: minmax(0,1fr); }
}
@media (min-width:64rem) {
  .batch-layout { grid-template-columns: auto minmax(0,1fr) clamp(15rem,17.56vw,17.5625rem); }
  .account-heading { min-height:64px; }
}
@media (max-height:38rem) {
  .account-heading { min-height:unset; }
  .batch-layout { overflow-y:auto; }
}
</style>
