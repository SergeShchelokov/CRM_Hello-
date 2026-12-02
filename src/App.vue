<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onMounted, onUnmounted, ref, shallowReactive, shallowRef, toRaw, watch } from 'vue'
import { useColorMode } from '@vueuse/core'
import logoLightMark from './assets/hello-light-mark.svg'
import logoLightWord from './assets/hello-light-wordmark.svg'
import logoDarkMark from './assets/hello-dark-mark.svg'
import logoDarkWord from './assets/hello-dark-wordmark.svg'
import { createFilter, createSelection, createSingle, useTimer } from '@vuetify/v0'
import {
  ArrowLeft, ArrowRight, ArrowUpRight, Camera, Check, ChevronLeft, Circle, CircleHelp,
  CircleX, Clock3, MapPin, MessageCircle, Moon, Sun,
  PanelRight, Pause, Play, Search, Send, Square, Users, X,
} from '@lucide/vue'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Separator } from '@/components/ui/separator'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import BatchBoard from './BatchBoard.vue'
import BulkMessageDialog from './BulkMessageDialog.vue'
import { loadLeads, saveLeads } from './crmStorage'
import MessageComposer from './MessageComposer.vue'
import MessageImage from './MessageImage.vue'
import TelegramTestDialog from './telegram/TelegramTestDialog.vue'
import { canSendFirst, classifyReply, hasFirstMessage, makeLead, statusLabel, type Batch, type Lead, type Status } from './demo'
import { demoBatches } from './publicDemo'
import { provideQuickReplies, quickReplyCommand } from './quickReplies'

type Filter = Status | 'all' | 'attention'
type SendMode = 'first' | 'followUp'
type Draft = { text: string; images: File[] }
type BulkResult = { lead: Lead; skippedReason?: string }
type BulkRun = Draft & { mode: SendMode; targets: Lead[]; results: BulkResult[]; stopped?: boolean }

const publicDemo = import.meta.env.MODE === 'demo'
const theme = useColorMode({ initialValue: 'dark', storageKey: 'hello-crm-theme' })
provideQuickReplies()
const workingLeads = ref<Lead[]>([])
const imported = shallowRef<Batch[]>([])
const sourceLoading = shallowRef(true)
const sourceError = shallowRef('')
const storageReady = shallowRef(false)
const storageError = shallowRef('')
let refreshTimer: number | undefined
let outstandingRefresh = false
let saved: Promise<unknown> = Promise.resolve()
const workBatches = computed(() => {
  const groups = new Map<number, Lead[]>()
  for (const lead of workingLeads.value) {
    if (!groups.has(lead.batch)) groups.set(lead.batch, [])
    groups.get(lead.batch)!.push(lead)
  }
  return [...groups].map(([number, contacts]) => ({ number, contacts })).sort((a, b) => b.number - a.number)
})
const readyBatches = computed(() => {
  const moved = new Set(workingLeads.value.map(lead => lead.number))
  return imported.value.map(batch => ({ ...batch, contacts: batch.contacts.filter(author => !moved.has(author.number)) }))
    .filter(batch => batch.contacts.length)
})
const leads = computed(() => workingLeads.value.filter(lead => !lead.excluded))
const AnalyticsView = defineAsyncComponent(() => import('./AnalyticsView.vue'))
const activeTab = shallowRef('batches')
const query = shallowRef('')
const statusFilter = shallowRef<Filter>('all')
const batchFilter = shallowRef('all')
const scopedLeads = computed(() => leads.value.filter(lead => batchFilter.value === 'all' || String(lead.batch) === batchFilter.value))
const mobilePage = shallowRef<'queue' | 'chat' | 'profile'>('queue')
const replyOpen = shallowRef(false)
const replyText = shallowRef('')
const bulkOpen = shallowRef(false)
const bulkMode = shallowRef<SendMode>('followUp')
const bulkTargets = shallowRef<Lead[]>([])
const bulkDrafts = shallowReactive(new Map<string, Draft>())
const emptyDraft: Draft = { text: '', images: [] }
const draftKey = computed(() => bulkTargets.value.length
  ? bulkMode.value + ':' + bulkTargets.value.map(lead => lead.number).sort((a, b) => a - b).join(',')
  : '')
const bulkDraft = computed(() => bulkDrafts.get(draftKey.value) ?? emptyDraft)
const otherDraft = computed(() => {
  if (!draftKey.value || bulkDrafts.has(draftKey.value)) return
  return [...bulkDrafts].filter(([key]) => key.startsWith(`${bulkMode.value}:`)).at(-1)
})
const bulkText = computed({ get: () => bulkDraft.value.text, set: text => saveBulkDraft({ ...bulkDraft.value, text }) })
const bulkImages = computed({ get: () => bulkDraft.value.images, set: images => saveBulkDraft({ ...bulkDraft.value, images }) })
const bulkRun = shallowRef<BulkRun>()
const bulkBatchNumber = shallowRef<number>()
const resultOpen = shallowRef(false)
let bulkTrigger: HTMLElement | null = null
const lastMessage = ref<HTMLElement>()

const selection = createSingle()
const { selectedId } = selection
const bulkSelection = createSelection({ multiple: true })
const search = createFilter<Lead>({ keys: ['instagram', 'telegram', 'city', 'topic'] })
const { items: matches } = search.apply(() => query.value.trim(), scopedLeads)
const queue = computed(() => matches.value.filter(lead => matchesFilter(lead, statusFilter.value)))
const selected = computed(() => scopedLeads.value.find(lead => lead.number === selectedId.value))
const position = computed(() => queue.value.findIndex(lead => lead.number === selectedId.value))
const eligible = computed(() => leads.value.filter(canSendFollowUp))
const eligibleInFilter = computed(() => queue.value.filter(canSendFollowUp))
const selectAllLabel = computed(() => `Выбрать ${eligibleInFilter.value.length} в текущем списке`)
const recipientsInView = computed(() => eligibleInFilter.value.filter(lead => bulkSelection.selected(lead.number)))
const selectedCount = computed(() => eligible.value.filter(lead => bulkSelection.selected(lead.number)).length)
const hiddenCount = computed(() => selectedCount.value - recipientsInView.value.length)
const selectAllState = computed(() => {
  if (!recipientsInView.value.length) return false
  return recipientsInView.value.length === eligibleInFilter.value.length ? true : 'indeterminate'
})
const currentRecipient = computed(() => {
  const run = bulkRun.value
  return run && run.targets[run.results.length]
})
const sending = computed(() => !!currentRecipient.value)
const sentCount = computed(() => bulkRun.value?.results.filter(result => !result.skippedReason).length ?? 0)
const skippedCount = computed(() => (bulkRun.value?.results.length ?? 0) - sentCount.value)
const canSendSingle = computed(() => storageReady.value && selected.value?.telegramUrl && (selected.value.draft.trim() || selected.value.draftImages.length)
  && quickReplyCommand(selected.value.draft) === undefined)

const icons = { new: Circle, waiting: Clock3, interested: Check, declined: CircleX, review: CircleHelp }
const statusKeys = Object.keys(statusLabel) as Status[]
const filters = ['all', 'attention', ...statusKeys] as const
const filterCounts = computed(() => Object.fromEntries(
  filters.map(key => [key, matches.value.filter(lead => matchesFilter(lead, key)).length]),
))
const statusCounts = computed(() => Object.fromEntries(
  statusKeys.map(key => [key, scopedLeads.value.filter(lead => lead.status === key).length]),
) as Record<Status, number>)
const contacted = computed(() => scopedLeads.value.filter(hasFirstMessage))
const interestedContacted = computed(() => contacted.value.filter(lead => lead.status === 'interested').length)
const badges = {
  new: 'outline', waiting: 'outline', interested: 'default', declined: 'destructive', review: 'secondary',
} as const
const dateLabel = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'long', timeZone: 'UTC' })

watch(eligible, leads => {
  const ids = new Set(leads.map(lead => lead.number))
  for (const id of bulkSelection.selectedIds) {
    if (typeof id === 'number' && !ids.has(id)) bulkSelection.unselect(id)
  }
})

watch([query, statusFilter, batchFilter, () => scopedLeads.value.length], () => {
  if (queue.value[0]) {
    if (position.value < 0) selection.select(queue.value[0].number)
  } else {
    if (selectedId.value !== undefined) selection.unselect(selectedId.value)
    mobilePage.value = 'queue'
  }
}, { immediate: true })

onMounted(async () => {
  if (publicDemo) {
    imported.value = demoBatches()
    sourceLoading.value = false
  } else {
    void refreshBatches()
    refreshTimer = window.setInterval(refreshBatches, 15_000)
  }
  try {
    const existing = await loadLeads() ?? []
    registerLeads(existing)
    workingLeads.value = existing
    storageReady.value = true
  } catch {
    storageError.value = 'Не удалось открыть локальное хранилище прогресса.'
  }
})
onUnmounted(() => window.clearInterval(refreshTimer))

watch([selectedId, () => selected.value?.messages.length, mobilePage, activeTab], async () => {
  replyOpen.value = false
  replyText.value = ''
  await nextTick()
  lastMessage.value?.scrollIntoView({ block: 'nearest' })
})

function openContact(lead: Lead) {
  selection.select(lead.number)
  mobilePage.value = 'chat'
}

async function refreshBatches() {
  if (outstandingRefresh) return
  outstandingRefresh = true
  try {
    const response = await fetch('/api/ready-batches')
    if (!response.ok) throw new Error('The workbook is unavailable')
    imported.value = await response.json() as Batch[]
    sourceError.value = ''
  } catch {
    sourceError.value = 'Общая таблица сейчас недоступна. Повторим проверку автоматически.'
  } finally {
    outstandingRefresh = false
    sourceLoading.value = false
  }
}

function registerLeads(contacts: Lead[]) {
  const tickets = contacts.map(lead => ({ id: lead.number }))
  selection.onboard(tickets)
  bulkSelection.onboard(tickets)
}

function persistWork() {
  const snapshot = structuredClone(toRaw(workingLeads.value))
  saved = saved.then(() => saveLeads(snapshot)).then(
    () => { storageError.value = '' },
    () => { storageError.value = 'Прогресс пока не сохранён в браузере.' },
  )
}

function moveAuthors(numbers: number[]) {
  if (!storageReady.value) return
  const requested = new Set(numbers)
  const contacts = readyBatches.value.flatMap(batch => batch.contacts)
    .filter(author => requested.delete(author.number)).map(makeLead)
  if (!contacts.length) return
  registerLeads(contacts)
  workingLeads.value.push(...contacts)
  persistWork()
}

function openBatchChats(number: number) {
  batchFilter.value = String(number)
  openStatus('all')
}

function changeExclusion(number: number, excluded: boolean) {
  const lead = workingLeads.value.find(item => item.number === number)
  if (!storageReady.value || !lead || hasFirstMessage(lead)) return
  lead.excluded = excluded
  persistWork()
}

function matchesFilter(lead: Lead, filter: Filter) {
  if (filter === 'all') return true
  if (filter === 'attention') {
    return lead.status === 'review' || (lead.status === 'interested' && lead.messages.at(-1)?.direction === 'in')
  }
  return lead.status === filter
}

function openStatus(status: Status | 'all') {
  query.value = ''
  statusFilter.value = status
  mobilePage.value = 'queue'
  activeTab.value = 'chats'
}

function previewMessage(lead: Lead) {
  const message = lead.messages.at(-1)
  if (!message) return 'Диалог не начат'
  return `${message.direction === 'out' ? 'Вы: ' : ''}${message.text || 'Изображение'}`
}

function move(offset: number) {
  const target = queue.value[position.value + offset]
  if (target) openContact(target)
}

function initials(handle: string) {
  return handle.replace(/[^a-z0-9]/gi, '').slice(0, 2).toUpperCase()
}

function setStatus(value: unknown) {
  if (storageReady.value && selected.value && typeof value === 'string' && statusKeys.includes(value as Status)) {
    selected.value.status = value as Status
    persistWork()
  }
}

function timeLabel() {
  return new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' }).format(new Date())
}

function canSendFollowUp(lead: Lead) {
  return Boolean(lead.telegramUrl && !lead.excluded && hasFirstMessage(lead) && lead.status !== 'declined')
}

function toggleRecipient(lead: Lead) {
  if (!canSendFollowUp(lead)) return
  bulkSelection.toggle(lead.number)
}

function clearFilterSelection() {
  for (const lead of recipientsInView.value) bulkSelection.unselect(lead.number)
}

function toggleAllInFilter() {
  if (selectAllState.value === true) clearFilterSelection()
  else for (const lead of eligibleInFilter.value) bulkSelection.select(lead.number)
}

function addOutgoing(lead: Lead, text: string, time: string, images?: File[]) {
  if (!hasFirstMessage(lead)) lead.status = 'waiting'
  lead.messages.push({ direction: 'out', text, time, images })
}

function sendDemo() {
  const lead = selected.value
  if (!lead || lead.status === 'declined' || !canSendSingle.value) return
  addOutgoing(lead, lead.draft.trim(), timeLabel(), [...lead.draftImages])
  lead.draft = ''
  lead.draftImages = []
  persistWork()
}

function saveBulkDraft(draft: Draft) {
  const key = draftKey.value
  if (!key) return
  bulkDrafts.delete(key)
  if (draft.text.trim() || draft.images.length) bulkDrafts.set(key, draft)
}

function openBulk(mode: SendMode, targets: Lead[]) {
  if (!targets.length || sending.value || !storageReady.value) return
  bulkTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
  bulkMode.value = mode
  bulkTargets.value = [...targets]
  bulkBatchNumber.value = mode === 'first' ? targets[0]?.batch : undefined
  bulkOpen.value = true
}

function restoreBulkFocus(event: Event) {
  const target = bulkTrigger?.isConnected && !bulkTrigger.matches(':disabled') && bulkTrigger.getClientRects().length
    ? bulkTrigger
    : document.querySelector<HTMLElement>('[data-slot="tabs-trigger"][data-state="active"]')
  if (target) {
    event.preventDefault()
    target.focus()
  }
}

function openFirstBatch(number: number, numbers: number[]) {
  const requested = new Set(numbers)
  const contacts = workBatches.value.find(batch => batch.number === number)?.contacts ?? []
  openBulk('first', contacts.filter(lead => requested.has(lead.number) && canSendFirst(lead)))
}

function excludeBulkRecipient(number: number) {
  const draft = bulkDraft.value
  bulkTargets.value = bulkTargets.value.filter(lead => lead.number !== number)
  bulkSelection.unselect(number)
  if (!bulkDrafts.has(draftKey.value)) saveBulkDraft(draft)
}

function reuseBulkDraft() {
  const source = otherDraft.value?.[1]
  if (source) saveBulkDraft({ text: source.text, images: [...source.images] })
}

function sendBulkDemo() {
  const text = bulkText.value.trim()
  const targets = bulkTargets.value
  if ((!text && !bulkImages.value.length) || quickReplyCommand(text) !== undefined || !targets.length || sending.value || !storageReady.value) return

  bulkRun.value = { mode: bulkMode.value, targets, text, images: [...bulkImages.value], results: [] }
  bulkDrafts.delete(draftKey.value)
  bulkOpen.value = false
  for (const lead of targets) bulkSelection.unselect(lead.number)
}

const demoTimer = useTimer(() => {
  const run = bulkRun.value
  const lead = currentRecipient.value
  if (!run || !lead) return

  const eligible = run.mode === 'first' ? canSendFirst(lead) : canSendFollowUp(lead)
  const skippedReason = eligible ? undefined : sendSkipReason(lead, run.mode)
  if (eligible) {
    addOutgoing(lead, run.text, timeLabel(), run.images)
    if (run.mode === 'first') {
      lead.draft = ''
      lead.draftImages = []
    }
    persistWork()
  }
  bulkRun.value = { ...run, results: [...run.results, { lead, skippedReason }] }
}, { duration: 650 })
const { isPaused: bulkPaused } = demoTimer

function sendSkipReason(lead: Lead, mode: SendMode) {
  if (lead.excluded) return 'Автор исключён из пачки'
  if (!lead.telegramUrl) return 'Telegram не подтверждён'
  if (lead.status === 'declined') return 'Автор отказался'
  return mode === 'first' ? 'Первое сообщение уже отправлено' : 'Диалог ещё не начат'
}

watch(bulkRun, () => {
  if (sending.value) demoTimer.start()
})

function toggleBulkPause() {
  if (!sending.value) return
  if (bulkPaused.value) demoTimer.resume()
  else demoTimer.pause()
}

function stopBulk() {
  const run = bulkRun.value
  if (!run || !sending.value) return
  demoTimer.stop()
  const remaining = run.targets.slice(run.results.length)
  bulkRun.value = {
    ...run,
    stopped: true,
    results: [...run.results, ...remaining.map(lead => ({ lead, skippedReason: 'Отправка остановлена' }))],
  }
}

function receiveDemo() {
  const lead = selected.value
  const text = replyText.value.trim()
  if (!storageReady.value || !lead || !lead.messages.length || !text) return
  lead.messages.push({ direction: 'in', text, time: timeLabel() })
  lead.status = classifyReply(text)
  replyOpen.value = false
  replyText.value = ''
  persistWork()
}

function checkedDate(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? dateLabel.format(new Date(value)) : value || '—'
}
</script>

<template>
  <Tabs v-model="activeTab" class="flex h-dvh flex-col gap-0 overflow-hidden bg-background text-foreground">
    <header class="grid shrink-0 grid-cols-[1fr_auto] items-center gap-y-2 border-b px-4 py-2 sm:h-16 sm:grid-cols-[1fr_auto_1fr] sm:gap-x-3 sm:px-6 sm:py-0">
      <h1 aria-label="HELLO CRM" class="flex w-fit items-center gap-1">
        <span class="relative size-[22px] shrink-0 rounded-full bg-[#a3e000]">
          <img :src="theme === 'dark' ? logoDarkMark : logoLightMark" alt="" class="absolute top-1 left-1" />
        </span>
        <img :src="theme === 'dark' ? logoDarkWord : logoLightWord" alt="" />
      </h1>
      <TabsList class="crm-navigation col-span-2 row-start-2 justify-self-center sm:col-span-1 sm:col-start-2 sm:row-start-1" aria-label="Разделы CRM">
        <TabsTrigger value="batches">Пачки</TabsTrigger>
        <TabsTrigger value="chats">Чаты</TabsTrigger>
        <TabsTrigger value="analytics">Аналитика</TabsTrigger>
      </TabsList>
      <div class="col-start-2 row-start-1 flex items-center justify-self-end gap-2 sm:col-start-3">
        <span v-if="activeTab !== 'batches' && batchFilter !== 'all'" class="hidden text-xs text-muted-foreground lg:inline">Пачка №{{ batchFilter }}</span>
        <TelegramTestDialog v-if="!publicDemo" />
        <Badge variant="outline">Демо</Badge>
        <Button variant="ghost" size="icon" :aria-label="theme === 'dark' ? 'Включить светлую тему' : 'Включить тёмную тему'"
          :title="theme === 'dark' ? 'Включить светлую тему' : 'Включить тёмную тему'" @click="theme = theme === 'dark' ? 'light' : 'dark'">
          <Sun v-if="theme === 'dark'" /><Moon v-else />
        </Button>
      </div>
    </header>

    <p v-if="storageError" role="alert" class="flex shrink-0 items-center justify-between gap-3 border-b px-4 py-2 text-sm text-destructive sm:px-6">
      {{ storageError }}
      <Button v-if="storageReady" size="sm" variant="outline" @click="persistWork">Повторить сохранение</Button>
    </p>

    <div
      v-if="bulkRun"
      class="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b bg-muted/50 px-4 py-2 text-xs sm:px-6"
    >
      <div
        role="status"
        aria-label="Прогресс демо-отправки"
        class="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-4 gap-y-1"
      >
        <div class="min-w-0 sm:flex sm:items-center sm:gap-3">
          <span class="flex items-center gap-1.5 text-muted-foreground">
            <component :is="bulkRun.stopped ? Square : bulkPaused ? Pause : sending ? Send : Check" class="size-3.5 shrink-0" aria-hidden="true" />
            {{ bulkRun.stopped ? 'Демо-отправка остановлена' : bulkPaused ? 'Демо-отправка на паузе' : sending ? 'Демо-отправка' : 'Демо-отправка завершена' }}
            <span v-if="bulkRun.mode === 'first' && bulkRun.targets[0]">· Пачка №{{ bulkRun.targets[0].batch }}</span>
          </span>
          <p v-if="currentRecipient" class="break-all font-medium">
            <span class="mr-1 font-normal text-muted-foreground">{{ bulkPaused ? 'Следующий' : 'Сейчас' }}</span>
            <span>{{ currentRecipient.telegram }}</span>
          </p>
        </div>
        <span class="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Badge variant="secondary" class="tabular-nums">Отправлено {{ sentCount }} из {{ bulkRun.targets.length }}</Badge>
          <span v-if="skippedCount" class="tabular-nums text-muted-foreground">Пропущено {{ skippedCount }}</span>
        </span>
      </div>
      <div v-if="sending" class="ms-auto flex flex-wrap items-center gap-2">
        <Button :variant="bulkPaused ? 'default' : 'outline'" size="sm" @click="toggleBulkPause">
          <component :is="bulkPaused ? Play : Pause" aria-hidden="true" />
          {{ bulkPaused ? 'Продолжить' : 'Пауза' }}
        </Button>
        <Button variant="outline" size="sm" @click="stopBulk">Остановить оставшиеся</Button>
      </div>
      <div v-else class="ms-auto flex items-center gap-1">
        <Dialog v-model:open="resultOpen">
          <DialogTrigger as-child><Button variant="outline" size="sm">Итог отправки</Button></DialogTrigger>
          <DialogContent class="max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)] overflow-hidden sm:max-w-md">
            <DialogHeader class="pe-7 text-start">
              <DialogTitle>Итог демо-отправки</DialogTitle>
              <DialogDescription>Отправлено {{ sentCount }} из {{ bulkRun.targets.length }}. Пропущено {{ skippedCount }}.</DialogDescription>
            </DialogHeader>
            <ul class="min-h-0 divide-y overflow-y-auto" aria-label="Результат по получателям">
              <li v-for="result in bulkRun.results" :key="result.lead.number" class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-1 py-2 text-sm">
                <span class="min-w-0 break-all">{{ result.lead.telegram }}</span>
                <span v-if="result.skippedReason" class="text-xs text-muted-foreground">Пропущено · {{ result.skippedReason }}</span>
                <span v-else class="inline-flex items-center gap-1 text-xs"><Check class="size-3.5" aria-hidden="true" /> Отправлено</span>
              </li>
            </ul>
          </DialogContent>
        </Dialog>
        <Button variant="ghost" size="icon-sm" aria-label="Закрыть итог отправки" @click="bulkRun = undefined"><X /></Button>
      </div>
    </div>

    <TabsContent as="main" value="batches" class="flex min-h-0 flex-1 flex-col overflow-hidden bg-muted/25">
      <BatchBoard
        :ready="readyBatches"
        :working="workBatches"
        :loading="sourceLoading"
        :source-error="sourceError"
        :storage-ready="storageReady"
        :sending="sending"
        @move="moveAuthors"
        @chats="openBatchChats"
        @first="openFirstBatch"
        @exclude="changeExclusion($event, true)"
        @restore="changeExclusion($event, false)"
      />
    </TabsContent>

    <TabsContent as="main" value="chats" class="min-h-0 flex-1 lg:grid lg:grid-cols-[minmax(17.5rem,22rem)_minmax(0,1fr)_minmax(16rem,19rem)]">
      <aside
        aria-label="Очередь авторов"
        class="h-full min-h-0 flex-col bg-sidebar text-sidebar-foreground lg:flex lg:border-r"
        :class="mobilePage === 'queue' ? 'flex' : 'hidden'"
      >
        <div class="space-y-3 border-b px-4 pb-4 pt-5">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <Users class="size-4 text-muted-foreground" aria-hidden="true" />
              <h2 class="text-sm font-semibold">Очередь авторов</h2>
            </div>
            <Badge variant="secondary" class="tabular-nums">{{ scopedLeads.length }}</Badge>
          </div>
          <Select v-model="batchFilter">
            <SelectTrigger class="w-full" aria-label="Пачка в очереди"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Все пачки в чатах</SelectItem>
              <SelectItem v-for="batch in workBatches" :key="batch.number" :value="String(batch.number)">Пачка №{{ batch.number }}</SelectItem>
            </SelectContent>
          </Select>
          <div class="relative">
            <Search class="pointer-events-none absolute inset-s-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input v-model="query" aria-label="Поиск контактов" placeholder="Ник, город или тематика" class="bg-background ps-8" />
          </div>
          <div class="flex flex-wrap gap-1.5" role="group" aria-label="Фильтр по статусу">
            <Button
              v-for="key in filters"
              :key="key"
              size="sm"
              :variant="statusFilter === key ? 'default' : 'outline'"
              class="rounded-full"
              :aria-pressed="statusFilter === key"
              @click="statusFilter = key"
            >
              {{ key === 'all' ? 'Все' : key === 'attention' ? 'Требуют внимания' : key === 'new' ? 'Новые' : statusLabel[key] }}
              <span class="tabular-nums" :class="statusFilter !== key && 'text-muted-foreground'">
                {{ filterCounts[key] }}
              </span>
            </Button>
          </div>

          <div class="flex min-h-7 items-center justify-between gap-2 text-xs">
            <div class="flex items-center gap-2">
              <Checkbox
                id="select-filter"
                :disabled="!eligibleInFilter.length"
                :model-value="selectAllState"
                :aria-label="selectAllLabel"
                class="border-muted-foreground/60 after:-inset-x-1"
                @update:model-value="toggleAllInFilter"
              />
              <label for="select-filter" class="py-1.5 font-medium" :class="eligibleInFilter.length ? 'cursor-pointer' : 'text-muted-foreground'">
                {{ selectAllLabel }}
              </label>
            </div>
          </div>
          <p v-if="statusFilter === 'new' && !eligibleInFilter.length" class="text-xs text-muted-foreground">
            Первую рассылку можно запустить на карточке пачки.
          </p>

          <div v-show="selectedCount || bulkOpen" class="space-y-2 border-t pt-3">
            <p class="text-xs font-medium" aria-live="polite">
              Выбрано {{ selectedCount }}<span v-if="hiddenCount" class="text-muted-foreground"> · Вне списка {{ hiddenCount }}</span>
            </p>
            <div class="flex flex-wrap items-center justify-between gap-1">
              <Button variant="ghost" size="sm" @click="bulkSelection.reset()">Снять все</Button>
              <Button size="sm" :disabled="sending || !recipientsInView.length" @click="openBulk('followUp', recipientsInView)">
                Написать выбранным<span v-if="recipientsInView.length" class="tabular-nums">· {{ recipientsInView.length }}</span>
              </Button>
            </div>
          </div>
        </div>

        <ScrollArea class="min-h-0 flex-1">
          <ul v-if="queue.length" class="space-y-0.5 p-2.5" aria-label="Контакты">
            <li
              v-for="lead in queue"
              :key="lead.number"
              class="flex min-w-0 items-center rounded-lg"
              :class="{ 'bg-sidebar-accent ring-1 ring-inset ring-sidebar-border': selectedId === lead.number }"
            >
              <div class="flex w-9 shrink-0 justify-center">
                <Checkbox
                  v-if="canSendFollowUp(lead)"
                  :model-value="bulkSelection.selected(lead.number)"
                  :aria-label="`Выбрать ${lead.instagram}`"
                  class="border-muted-foreground/60 after:-inset-x-2.5"
                  @update:model-value="toggleRecipient(lead)"
                />
              </div>
              <Button
                variant="ghost"
                class="h-auto min-h-14 min-w-0 flex-1 justify-start gap-2.5 py-2 pe-2.5 ps-1 text-start"
                :aria-current="selectedId === lead.number ? 'true' : undefined"
                @click="openContact(lead)"
              >
                <Avatar class="size-8 border border-border bg-background">
                  <AvatarFallback class="bg-background text-[0.65rem] font-semibold">{{ initials(lead.instagram) }}</AvatarFallback>
                </Avatar>
                <span class="min-w-0 flex-1">
                  <span class="flex min-w-0 items-baseline justify-between gap-2">
                    <span class="min-w-0 truncate text-sm font-medium">{{ lead.instagram }}</span>
                    <time v-if="lead.messages.length" class="shrink-0 text-xs font-normal tabular-nums text-muted-foreground">{{ lead.messages.at(-1)?.time }}</time>
                  </span>
                  <span class="block truncate text-xs font-normal text-muted-foreground" :title="previewMessage(lead)">{{ lead.city ? `${lead.city} · ` : '' }}{{ previewMessage(lead) }}</span>
                </span>
                <component
                  :is="icons[lead.status]"
                  class="size-3.5 shrink-0"
                  :class="lead.status === 'declined' ? 'text-destructive' : 'text-muted-foreground'"
                  aria-hidden="true"
                />
                <span class="sr-only">{{ statusLabel[lead.status] }}</span>
              </Button>
            </li>
          </ul>
          <div v-else class="space-y-2 px-5 py-10 text-center">
            <template v-if="!workBatches.length">
              <p class="text-sm font-medium">В чатах пока нет авторов</p>
              <Button variant="outline" size="sm" @click="activeTab = 'batches'">Открыть доску пачек</Button>
            </template>
            <template v-else>
              <p class="text-sm font-medium">Контакты не найдены</p>
              <Button variant="outline" size="sm" @click="query = ''; statusFilter = 'all'; batchFilter = 'all'">Сбросить фильтры</Button>
            </template>
          </div>
        </ScrollArea>
        <div class="flex shrink-0 items-center justify-between gap-2 border-t px-4 py-2.5 text-xs text-muted-foreground">
          <span>Показано {{ queue.length }} из {{ scopedLeads.length }}</span>
          <span v-if="batchFilter !== 'all'" class="sm:hidden">Пачка №{{ batchFilter }}</span>
        </div>
      </aside>

      <section
        aria-label="Переписка"
        class="h-full min-h-0 min-w-0 flex-col lg:flex"
        :class="mobilePage === 'chat' ? 'flex' : 'hidden'"
      >
        <template v-if="selected">
          <div class="flex min-h-16 shrink-0 items-center justify-between gap-2 border-b px-3 sm:px-5">
            <div class="flex min-w-0 items-center gap-2.5">
              <Button variant="ghost" size="icon-sm" class="lg:hidden" aria-label="К очереди" @click="mobilePage = 'queue'">
                <ArrowLeft class="size-4" />
              </Button>
              <Avatar class="hidden size-8 sm:inline-flex">
                <AvatarFallback class="text-xs">{{ initials(selected.telegram) }}</AvatarFallback>
              </Avatar>
              <div class="min-w-0">
                <h2 class="truncate text-sm font-semibold">{{ selected.telegramUrl ? selected.telegram : selected.instagram }}</h2>
                <p class="flex items-center gap-1.5 text-xs text-muted-foreground"><Send class="size-3" /> Telegram · Пачка №{{ selected.batch }}</p>
              </div>
            </div>
            <div class="flex shrink-0 items-center gap-1.5">
              <span v-if="position >= 0" class="hidden pe-1 text-xs tabular-nums text-muted-foreground sm:inline">{{ position + 1 }} / {{ queue.length }}</span>
              <Button variant="outline" size="icon-sm" aria-label="Предыдущий контакт" :disabled="position <= 0" @click="move(-1)">
                <ChevronLeft class="size-4" />
              </Button>
              <Button variant="outline" size="sm" aria-label="Следующий контакт" :disabled="position >= queue.length - 1" @click="move(1)">
                <span class="hidden sm:inline">Следующий</span><ArrowRight class="size-4" />
              </Button>
              <Button variant="ghost" size="icon-sm" class="lg:hidden" aria-label="Карточка автора" @click="mobilePage = 'profile'">
                <PanelRight class="size-4" />
              </Button>
            </div>
          </div>
          <div class="flex shrink-0 items-center gap-2 border-b px-4 py-2 sm:px-5">
            <span class="text-xs text-muted-foreground">Статус диалога</span>
            <Select :model-value="selected.status" @update:model-value="setStatus">
              <SelectTrigger class="w-auto" size="sm" aria-label="Изменить статус в чате"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem v-for="key in statusKeys" :key="key" :value="key">{{ statusLabel[key] }}</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <ScrollArea class="min-h-0 flex-1 bg-muted/25">
            <div class="mx-auto flex min-h-0 w-full max-w-3xl flex-col gap-4 px-4 py-6 sm:px-8">
              <div class="flex items-center gap-3 text-xs text-muted-foreground">
                <span class="h-px flex-1 bg-border" />
                <span>Демо-переписка</span>
                <span class="h-px flex-1 bg-border" />
              </div>
              <div v-if="!selected.messages.length" class="flex flex-col items-center gap-2 py-12 text-center">
                <div class="grid size-10 place-items-center rounded-lg border bg-card"><MessageCircle class="size-4 text-muted-foreground" /></div>
                <h3 class="text-sm font-medium">Диалог ещё не начат</h3>
                <p class="text-xs text-muted-foreground">Черновик первого сообщения уже готов.</p>
              </div>
              <div
                v-for="(message, index) in selected.messages"
                :key="index"
                class="flex max-w-[92%] flex-col gap-1.5 sm:max-w-[80%]"
                :class="message.direction === 'out' ? 'self-end items-end' : 'self-start items-start'"
              >
                <div class="flex items-center gap-2 text-xs text-muted-foreground">
                  <span>{{ message.direction === 'out' ? 'Вы' : 'Автор' }}</span>
                  <time class="tabular-nums">{{ message.time }}</time>
                </div>
                <div
                  class="min-w-0 space-y-2 rounded-xl px-3.5 py-2.5 text-sm leading-relaxed"
                  :class="message.direction === 'out' ? 'bg-primary text-primary-foreground dark:bg-secondary dark:text-secondary-foreground' : 'border bg-card text-card-foreground'"
                >
                  <ul v-if="message.images?.length" aria-label="Изображения в сообщении" class="grid w-72 max-w-full gap-2">
                    <li v-for="(image, imageIndex) in message.images" :key="imageIndex" class="min-w-0">
                      <MessageImage :image="image" />
                    </li>
                  </ul>
                  <p v-if="message.text" class="whitespace-pre-wrap break-words">{{ message.text }}</p>
                </div>
              </div>
              <div ref="lastMessage" aria-hidden="true" />
            </div>
          </ScrollArea>

          <div class="shrink-0 border-t bg-background p-3 sm:px-5 sm:py-4">
            <div class="mx-auto max-w-3xl">
              <MessageComposer
                v-if="selected.status !== 'declined' && selected.telegramUrl"
                :key="selected.number"
                v-model:text="selected.draft"
                v-model:images="selected.draftImages"
                :label="selected.messages.length ? 'Ваше сообщение' : 'Черновик первого сообщения'"
                class="max-h-[40dvh] overflow-y-auto px-1"
              />
              <p v-else class="mb-2 text-sm text-muted-foreground">{{ selected.status === 'declined' ? 'Автор отказался. Диалог исключён из очереди на отправку.' : 'Личный Telegram не подтверждён.' }}</p>
              <div class="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                <Dialog v-model:open="replyOpen">
                  <DialogTrigger as-child>
                    <Button variant="outline" size="sm" :disabled="!selected.messages.length">
                      <MessageCircle /> Добавить демо-ответ
                    </Button>
                  </DialogTrigger>
                  <DialogContent>
                    <DialogHeader>
                      <DialogTitle>Демо-ответ автора</DialogTitle>
                      <DialogDescription>Введите пример ответа, чтобы проверить, куда попадёт диалог.</DialogDescription>
                    </DialogHeader>
                    <Textarea v-model="replyText" aria-label="Текст демо-ответа" rows="3" placeholder="Например, «Пришлите условия»" />
                    <DialogFooter>
                      <Button type="button" :disabled="!replyText.trim()" @click="receiveDemo">Применить ответ</Button>
                    </DialogFooter>
                  </DialogContent>
                </Dialog>
                <Button v-if="selected.status !== 'declined' && selected.telegramUrl" size="sm" :disabled="!canSendSingle" @click="sendDemo">
                  Отправить в демо <Send />
                </Button>
              </div>
            </div>
          </div>
        </template>
        <div v-else class="grid flex-1 place-items-center p-6 text-center">
          <p class="text-sm text-muted-foreground">Выберите контакт в очереди.</p>
        </div>
      </section>

      <aside
        aria-label="Карточка автора"
        class="h-full min-h-0 min-w-0 flex-col lg:flex lg:border-l"
        :class="mobilePage === 'profile' ? 'flex' : 'hidden'"
      >
        <div class="flex min-h-16 shrink-0 items-center gap-2 border-b px-4 sm:px-5">
          <Button variant="ghost" size="icon-sm" class="lg:hidden" aria-label="К переписке" @click="mobilePage = 'chat'"><ArrowLeft /></Button>
          <h2 class="text-sm font-semibold">Карточка автора</h2>
          <span v-if="selected" class="ms-auto text-xs tabular-nums text-muted-foreground">№ {{ selected.number }}</span>
        </div>
        <ScrollArea v-if="selected" class="min-h-0 flex-1">
          <div class="space-y-5 p-4 sm:p-5">
            <div class="space-y-3">
              <Avatar class="size-12 border bg-background">
                <AvatarFallback class="bg-muted text-sm font-semibold">{{ initials(selected.instagram) }}</AvatarFallback>
              </Avatar>
              <div>
                <h3 class="break-all text-base font-semibold tracking-tight">{{ selected.instagram }}</h3>
                <p class="mt-1 flex items-start gap-1.5 text-xs leading-relaxed text-muted-foreground"><MapPin class="mt-0.5 size-3.5 shrink-0" /> {{ selected.city || 'Город не указан' }}</p>
              </div>
              <div v-if="!publicDemo" class="grid gap-2">
                <Button as-child variant="outline" size="sm" class="justify-start">
                  <a :href="selected.instagramUrl" target="_blank" rel="noopener noreferrer">
                    <Camera /> Instagram <ArrowUpRight class="ms-auto text-muted-foreground" />
                  </a>
                </Button>
                <Button v-if="selected.telegramUrl" as-child variant="outline" size="sm" class="justify-start">
                  <a :href="selected.telegramUrl" target="_blank" rel="noopener noreferrer">
                    <Send /> Telegram <ArrowUpRight class="ms-auto text-muted-foreground" />
                  </a>
                </Button>
              </div>
            </div>

            <Separator />
            <div class="space-y-2">
              <div class="flex items-center justify-between gap-2">
                <h4 class="text-xs font-medium">Статус диалога</h4>
                <Badge :variant="badges[selected.status]" aria-live="polite">
                  <component :is="icons[selected.status]" aria-hidden="true" /> {{ statusLabel[selected.status] }}
                </Badge>
              </div>
              <Select :model-value="selected.status" @update:model-value="setStatus">
                <SelectTrigger class="w-full" aria-label="Изменить статус"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem v-for="key in statusKeys" :key="key" :value="key">{{ statusLabel[key] }}</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <Separator />
            <div class="space-y-3">
              <h4 class="text-xs font-semibold">Проверка из таблицы</h4>
              <dl class="space-y-3 text-sm">
                <div>
                  <dt class="text-xs text-muted-foreground">Как найден</dt>
                  <dd class="mt-1 break-words">{{ selected.topic || '—' }}</dd>
                </div>
                <div class="grid grid-cols-2 gap-3">
                  <div>
                    <dt class="text-xs text-muted-foreground">Просмотры Reels</dt>
                    <dd class="mt-1">{{ selected.views || '—' }}</dd>
                  </div>
                  <div>
                    <dt class="text-xs text-muted-foreground">Дата проверки</dt>
                    <dd class="mt-1">{{ checkedDate(selected.checked) }}</dd>
                  </div>
                </div>
                <div v-if="selected.activity">
                  <dt class="text-xs text-muted-foreground">Активность</dt>
                  <dd class="mt-1">{{ selected.activity }}</dd>
                </div>
                <div v-if="selected.telegramEvidence">
                  <dt class="text-xs text-muted-foreground">Подтверждение Telegram</dt>
                  <dd class="mt-1 break-words">{{ selected.telegramEvidence }}</dd>
                </div>
                <div v-if="selected.cityEvidence">
                  <dt class="text-xs text-muted-foreground">Источник города</dt>
                  <dd class="mt-1 break-words">{{ selected.cityEvidence }}</dd>
                </div>
              </dl>
            </div>
          </div>
        </ScrollArea>
      </aside>
    </TabsContent>
    <TabsContent as="main" value="analytics" class="min-h-0 flex-1 overflow-y-auto bg-muted/25">
      <AnalyticsView :counts="statusCounts" :total="scopedLeads.length" :contacted="contacted.length" :interested-contacted="interestedContacted" :batch="batchFilter" @status="openStatus" />
    </TabsContent>
  </Tabs>
  <BulkMessageDialog
    v-model:open="bulkOpen"
    v-model:text="bulkText"
    v-model:images="bulkImages"
    :recipients="bulkTargets"
    :batch="bulkBatchNumber"
    :reuse-count="otherDraft?.[0].split(':')[1]?.split(',').length"
    :disabled="sending"
    @restore-focus="restoreBulkFocus"
    @exclude="excludeBulkRecipient"
    @reuse="reuseBulkDraft"
    @send="sendBulkDemo"
  />
</template>
