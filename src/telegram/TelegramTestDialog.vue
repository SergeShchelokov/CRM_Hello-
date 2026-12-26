<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onDeactivated, onUnmounted, ref, shallowRef, useId, watch } from 'vue'
import { useEventListener, useIntervalFn, useLocalStorage, usePreferredReducedMotion, useResizeObserver, useTimestamp, createReusableTemplate } from '@vueuse/core'
import { ArrowDownWideNarrow, ArrowUpNarrowWide, Check, ChevronDown, ContactRound, MessageCircle, Reply, Send, X } from '@lucide/vue'
import { SelectTrigger } from 'reka-ui'
import { Select, SelectContent, SelectItem } from '@/components/ui/select'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import MessageComposer from '../MessageComposer.vue'
import { attachmentError } from '../quickReplies'
import { queueIssue, sendReplyQueue, type SendReplyQueue } from './quick-reply-queue'
import QuickReplyDialog from '../QuickReplyDialog.vue'
import { messageQuickReply } from './message-quick-reply'
import { readDraft } from './text-links.mjs'
import ChatGroupActions from './ChatGroupActions.vue'
import { draftKey, reconcileSelection, useChatSelection } from './useChatSelection'
import { operatorLabel, workspaceRequest, type OpenedBatch, type Operator } from './workspace'
import TelegramChatRow from './TelegramChatRow.vue'
import ChatSidebar from './ChatSidebar.vue'
import DeleteTelegramChat from './DeleteTelegramChat.vue'
import AccountContactSearch from './AccountContactSearch.vue'
import TelegramAccountIdentity from './TelegramAccountIdentity.vue'
import ContactDetails from './ContactDetails.vue'
import TelegramHistoryGroup from './TelegramHistoryGroup.vue'
import TelegramGroupHistory from './TelegramGroupHistory.vue'
import LinkedText from './LinkedText.vue'
import { groupAlbums } from './photo-albums.mjs'
import { byPinOrder, groupHistoryDays, isNewBatchChat, mergeFollowUp, reminderDays, sortChats, splitChatTabs, type FollowUp } from './chat-timing'
import { linkFragment } from './link-editor-dom'
import { usePinnedMessages } from './usePinnedMessages'
import { attachmentPayload, PartialAttachmentError, telegramTestRequest, type AttachmentMode, type ChatRemovalScope, type ChatStatus, type MessageAction, type MessageOptions, type TelegramChat, type TelegramContact, type TelegramTestMessage, type TelegramTestState } from './api'

const MessageActionDialog = defineAsyncComponent(() => import('./MessageActionDialog.vue'))
const PinnedMessageBar = defineAsyncComponent(() => import('./PinnedMessageBar.vue'))
const props = defineProps<{ inbox?: boolean; operator?: string; identityRevision?: number; accounts?: Operator[]; visible?: boolean; openedBatch?: OpenedBatch }>()
const emit = defineEmits<{ switchAccount: [string]; showAll: []; autoDistribution: [account: string, enabled: boolean] }>()
const profileOpen = ref(false)
const accountDetailsId = useId()
const messageLogId = useId()
const pendingSend = new AbortController()
onUnmounted(() => pendingSend.abort())
const request = (action?: Parameters<typeof telegramTestRequest>[0], body?: Record<string,unknown>) => telegramTestRequest(action, body, props.operator, pendingSend.signal)

const [DefineBody, ChatBody] = createReusableTemplate()
const open = ref(Boolean(props.inbox))
const activeId = ref('')
const activeGroup = computed(() => state.value?.historyGroup?.id === activeId.value ? state.value.historyGroup : undefined)
const activeChat = computed(() => state.value?.dialogs?.find(chat => chat.id === activeId.value))
const recentMessages = computed(() => props.inbox ? activeChat.value?.messages ?? [] : state.value?.messages ?? [])
const recipient = computed(() => props.inbox ? activeChat.value?.recipient : state.value?.recipient)
const groupBusy = ref(false)
const chatList = ref<HTMLElement>()
const { selected, toggle, down, move, end, selectAllKey, toggleAll } = useChatSelection(chatList)
const legacyStatuses = useLocalStorage<Record<string, ChatStatus>>('hello-crm-telegram-status', {})
const followUps = props.operator
  ? useLocalStorage<Record<string, FollowUp>>('hello-crm-follow-ups/' + props.operator, {}, { writeDefaults: false })
  : undefined
const now = useTimestamp({ scheduler: update => useIntervalFn(update, 1000) })
const today = computed(() => new Date(now.value).setHours(0, 0, 0, 0) / 1000)
const category = ref<string | number>(props.openedBatch ? 'Новые' : 'Все')
const folderNotice = ref('')
const sorting = computed(() => !!props.accounts?.find(account => account.name === props.operator)?.autoDistribute)
const changingDistribution = ref(false)
const sortError = ref('')
const batchView = shallowRef(props.openedBatch)
const batchIds = computed(() => batchView.value && new Set(batchView.value.chatIds))
const showingNew = computed(() => category.value === 'Новые')
const batchDrafts = computed(() => showingNew.value ? batchView.value?.drafts ?? [] : [])
const sender = computed(() => props.accounts?.find(item => item.name === props.operator))
const draftPeer = ref('')
const activeDraft = computed(() => batchDrafts.value.find(row => row.peer === draftPeer.value))
const chatTabs = computed(() => splitChatTabs(state.value?.dialogs ?? [], batchIds.value))
const accountChats = computed(() => {
  const group = state.value?.historyGroup
  return group ? [...chatTabs.value.all, group] : chatTabs.value.all
})
const newCount = computed(() => chatTabs.value.fresh.length + (batchView.value?.drafts?.length ?? 0))
const folderTabs = computed(() => props.operator === 'izumrudov' ? [] : (state.value?.stageFolders ?? []).map(folder => {
  const ids = folder.ids ?? (folder.id === null ? [] : [folder.id])
  const chats = (state.value?.dialogs ?? []).filter(chat => chat.folderIds?.some(id => ids.includes(id)))
  return { ...folder, ids, chats, count: chats.length }
}))
const activeFolder = computed(() => folderTabs.value.find(folder => typeof category.value === 'number'
  ? folder.ids.includes(category.value) : folder.slot === category.value))
const tabs = computed(() => [
  { id: null, slot: 'Все', label: 'Все', count: accountChats.value.length, status: 'ready' },
  ...(!batchView.value && !showingNew.value && !newCount.value && props.operator === 'izumrudov' ? [] :
    [{ id: null, slot: 'Новые', label: 'Новые', count: newCount.value, status: 'ready' }]),
  ...folderTabs.value,
])
const filteredChats = computed(() => showingNew.value ? chatTabs.value.fresh
  : category.value === 'Все' ? accountChats.value : activeFolder.value?.chats ?? [])
const oldestFirst = useLocalStorage('hello-crm-chats-oldest-first', false, { writeDefaults: false })
const visibleChats = computed(() => sortChats(filteredChats.value, oldestFirst.value))
const rowCount = computed(() => visibleChats.value.length + batchDrafts.value.length)
const orderLabel = computed(() => oldestFirst.value ? 'Показать сначала новые чаты' : 'Показать сначала старые чаты')

function toggleChatOrder() {
  oldestFirst.value = !oldestFirst.value
  void nextTick(() => chatList.value?.scrollTo(0, 0))
}

function manualStatus(chat: TelegramChat) {
  return chat.classification?.manual ?? legacyStatuses.value[(props.operator || '') + '/' + chat.id]
}
function statusOf(chat: TelegramChat): ChatStatus {
  return manualStatus(chat) ?? chat.classification?.automatic ?? 'new'
}
function filterChats(value: typeof category.value) {
  if (busy.value || groupBusy.value) return
  category.value = value
  folderNotice.value = ''
  clearChatSelection()
}
function clearChatSelection() {
  version++
  end()
  selected.value.clear()
  profileOpen.value = false
  switchChat('')
}

async function categorize(chat: TelegramChat, status: ChatStatus | null) {
  const key = (props.operator || '') + '/' + chat.id
  if (await act(() => request('chat-status', { chatId: chat.id, status }))) {
    delete legacyStatuses.value[key]
    if (state.value) await update(state.value)
  }
}

async function distribute() {
  const account = props.operator
  if (!account || changingDistribution.value) return
  changingDistribution.value = true
  sortError.value = ''
  try {
    const { enabled } = await workspaceRequest<{ enabled: boolean }>('auto-distribution', { enabled: !sorting.value }, account)
    emit('autoDistribution', account, enabled)
  } catch (cause) {
    sortError.value = cause instanceof Error ? cause.message : 'Не удалось изменить состояние распределения.'
  } finally { changingDistribution.value = false }
}

// Changing the view must not reorder the recipients of a group action.
const chosen = computed(() => filteredChats.value.filter(chat => selected.value.has(chat.id)).sort(byPinOrder))
const chosenDrafts = computed(() => batchDrafts.value.filter(row => selected.value.has(draftKey(row.peer))))

async function refreshBatch() {
  const batch = props.openedBatch
  if (!batch || !props.operator || !sender.value?.ready || sender.value.notice || sender.value.hold) {
    throw new Error('Поиск контактов сейчас недоступен.')
  }
  const revision = ++version
  const checkedPeers = chosenDrafts.value.filter(row => !row.channel).map(row => row.peer)
  const result = await workspaceRequest<Pick<OpenedBatch, 'chatIds' | 'unavailable' | 'duplicates' | 'drafts'>>(
    'open-batch-chats', { batch: batch.number }, props.operator)
  const next = await request()
  if (revision !== version || props.openedBatch !== batch || !props.visible) return
  if (next.phase !== 'ready') throw new Error('Проверьте подключение аккаунта.')
  batchView.value = { ...batch, drafts: [], duplicates: 0, ...result }
  const chats = splitChatTabs(next.dialogs, batchIds.value).fresh
  selected.value = reconcileSelection(selected.value, chats, batchDrafts.value, checkedPeers)
  await update(next)
}
type ReplyDraft = Pick<TelegramTestMessage, 'id' | 'text' | 'label' | 'outgoing'>
const replyTo = shallowRef<ReplyDraft>()
const drafts = new Map<string, { text: string; files: File[]; attachmentMode: AttachmentMode; reply?: ReplyDraft }>()
async function groupDone(id:string, next:TelegramTestState) {
  selected.value.delete(id)
  version++
  await update(next)
}
let reconnectOnOpen = true

function selectChat(id: string) {
  if (busy.value || groupBusy.value) return
  switchChat(id)
}
function switchChat(id:string) {
  draftPeer.value = ''
  if (id === activeId.value) return
  if (activeId.value) drafts.set(activeId.value, { text: text.value, files: files.value, attachmentMode: attachmentMode.value, reply: replyTo.value })
  activeId.value=id
  text.value=drafts.get(id)?.text ?? ''
  files.value=drafts.get(id)?.files ?? []
  attachmentMode.value=drafts.get(id)?.attachmentMode ?? 'grouped'
  replyTo.value = drafts.get(id)?.reply
  error.value = ''
  void nextTick(() => messageList.value?.scrollTo(0, messageList.value.scrollHeight))
}
const state = shallowRef<TelegramTestState>()
const viewedChat = computed(() => props.inbox ? activeChat.value : state.value?.dialogs[0])
const messageChatId = computed(() => viewedChat.value?.id)
const chatVisible = computed(() => open.value && (!props.inbox || !!props.visible))
const deferredChatId = computed(() => chatVisible.value && viewedChat.value?.historyDeferred ? viewedChat.value.id : undefined)
watch([deferredChatId, () => props.operator], async ([chatId, account], _, cleanup) => {
  if (!chatId) return
  const controller = new AbortController()
  cleanup(() => controller.abort())
  try {
    await workspaceRequest('load-dialog-history', { chatId }, account, controller.signal)
    if (!controller.signal.aborted) await refresh()
  } catch (cause) {
    if (!controller.signal.aborted) showError(cause)
  }
})
const { pins, messages, history: pinHistory, focused: focusedPin, error: pinError, retry: retryPins, failedJump, setHidden, locate, latest } =
  usePinnedMessages(viewedChat, recentMessages, () => props.operator, () => state.value?.self?.id || state.value?.account,
    () => chatVisible.value && state.value?.phase === 'ready')
const historyGroups = computed(() => groupAlbums(messages.value))
const historyDays = computed(() => {
  const groups = historyGroups.value.map(group => ({
    key: 'message-' + group[0]!.id, date: group[0]!.date, group,
  }))
  const copies = pinHistory.value ? [] : viewedChat.value?.batchCopies ?? []
  const entries = [...groups, ...copies.map(copy => ({
    key: 'copy-' + copy.campaignId, date: copy.batchStartedAt, copy,
  }))].sort((a, b) => a.date - b.date)
  return groupHistoryDays(entries, today.value)
})
const busy = ref(false)
const error = ref('')
const deleteTargets = shallowRef<TelegramChat[]>()
type DeletionMode = 'single' | 'selection' | 'crm'
const deletionMode = ref<DeletionMode>('single')
const deleteError = ref('')
function askToDelete(chats: TelegramChat[], mode: DeletionMode = 'single') {
  if (!chats.length || busy.value || groupBusy.value) return
  deleteError.value = ''
  deletionMode.value = chats.some(chat => chat.group) ? 'crm' : mode
  deleteTargets.value = [...chats]
}
function closeChatDeletion() {
  const id = deleteTargets.value?.[0]?.id
  deleteTargets.value = undefined
  if (!id || !props.visible) return
  void nextTick(() => {
    const trigger = chatList.value?.querySelector<HTMLElement>('[data-chat-menu="' + CSS.escape(id) + '"]')
    const fallback = chatList.value?.querySelector<HTMLElement>('[data-chat-menu]') || chatList.value?.closest('aside')?.querySelector<HTMLElement>('[role=combobox]')
    const next = trigger || fallback
    next?.focus({ preventScroll: true })
  })
}
async function deleteChat(scope: ChatRemovalScope) {
  const targets = deleteTargets.value
  const account = props.operator
  if (!targets?.length || !account || busy.value || groupBusy.value) return false
  deleteError.value = ''
  for (const [index, chat] of targets.entries()) {
    if (targets !== deleteTargets.value || account !== props.operator) return false
    const deleted = await act(() => telegramTestRequest('delete-chat', { chatId: chat.id, scope, selection: deletionMode.value !== 'single', confirmed: 'yes' }, account))
    if (!deleted) {
      if (targets === deleteTargets.value) {
        deleteTargets.value = targets.slice(index)
        deleteError.value = chat.recipient + ' · ' + error.value
        error.value = ''
      }
      return false
    }
    drafts.delete(chat.id)
    delete legacyStatuses.value[account + '/' + chat.id]
  }
  return true
}
watch([() => props.operator, () => props.visible], () => { deleteTargets.value = undefined })
onDeactivated(() => { deleteTargets.value = undefined; clearChatSelection() })
onUnmounted(() => { deleteTargets.value = undefined })
const password = ref('')
const text = ref('')
const visibleText = computed(() => readDraft(text.value.trim()).text)
const files = ref<File[]>([])
const draftFileIssue = computed(() => attachmentMode.value === 'interactive'
  ? queueIssue([{ shortcut: 'Разделы', text: text.value, images: files.value, attachmentMode: 'interactive' }])
  : attachmentError(files.value, true))
const attachmentMode = ref<AttachmentMode>('grouped')
const messageList = ref<HTMLDivElement>()
const messageContent = ref<HTMLDivElement>()
const awayFromEnd = ref(false)
const reducedMotion = usePreferredReducedMotion()
function nearEnd(list: HTMLElement) {
  return list.scrollHeight - list.clientHeight - list.scrollTop < 40
}
function trackScroll() {
  if (messageList.value?.clientHeight) awayFromEnd.value = !nearEnd(messageList.value)
}
useResizeObserver([messageList, messageContent], () => {
  const list = messageList.value
  if (!list?.clientHeight) return
  if (!pinHistory.value && !awayFromEnd.value) list.scrollTop = list.scrollHeight
  trackScroll()
})
const composer = ref<InstanceType<typeof MessageComposer>>()
let reading = false
const readError = ref('')
async function readVisible() {
  const list = messageList.value
  const chat = activeChat.value
  if (reading || !props.inbox || !props.visible || !chat?.unreadCount || !list?.isConnected
    || document.visibilityState !== 'visible' || !document.hasFocus() || document.querySelector('[role="dialog"][data-state="open"]')) return
  const bounds = list.getBoundingClientRect()
  if (!bounds.height || !bounds.width) return
  let newest = 0
  for (const el of list.querySelectorAll<HTMLElement>('[data-incoming-id]')) {
    const rect = el.getBoundingClientRect()
    if (rect.bottom > Math.max(bounds.top,0) && rect.top < Math.min(bounds.bottom,innerHeight)) {
      newest = Math.max(newest, Number(el.dataset.incomingId))
    }
  }
  if (newest <= chat.lastReadInbox) return
  reading = true
  try { await request('view',{chatId:chat.id, messageId:String(newest)}); readError.value = '' }
  catch { readError.value = 'Повторяем синхронизацию прочтения…' }
  finally { reading = false }
}
useEventListener(window,'focus', readVisible)
useEventListener(document,'visibilitychange', readVisible)
watch(() => props.visible, visible => { if (!visible) clearChatSelection() })
let poll: ReturnType<typeof setInterval> | undefined
let refreshing = false
let repeatForNames = false
watch(() => props.identityRevision, () => {
  if (refreshing) repeatForNames = true
  else void refresh()
})
let version = 0

function showError(cause: unknown) {
  error.value = cause instanceof Error ? cause.message : 'Тест Telegram недоступен.'
}

async function update(next: TelegramTestState) {
  const list = messageList.value
  const atEnd = !list || nearEnd(list)
  const before = recentMessages.value.at(-1)?.id
  state.value = next
  if (followUps && next.phase === 'ready') {
    for (const chat of next.dialogs) {
      if (chat.followUp) followUps.value[chat.id] = mergeFollowUp(followUps.value[chat.id], chat.followUp)
    }
  }
  if (typeof category.value === 'number' && next.phase === 'ready' && next.stageFolders && !activeFolder.value
      && next.stageFolders.every(folder => folder.status !== 'loading')) {
    category.value = 'Все'
    clearChatSelection()
  }
  // Keep the open conversation (including a quick-reply series) when it moves to All.
  if (showingNew.value && !groupBusy.value && activeChat.value && accountChats.value.includes(activeChat.value)) {
    category.value = 'Все'
    selected.value.clear()
  }
  if (props.inbox && activeId.value && !visibleChats.value.some(chat => chat.id === activeId.value)) switchChat('')
  if (selected.value.size) selected.value = reconcileSelection(selected.value, visibleChats.value, batchDrafts.value)
  if (!pinHistory.value && (!before || atEnd) && before !== recentMessages.value.at(-1)?.id) {
    await nextTick()
    messageList.value?.scrollTo(0, messageList.value.scrollHeight)
  }
  await nextTick()
  void readVisible()
}

async function refresh() {
  if (!open.value || busy.value || groupBusy.value || refreshing) return
  const revision = version
  refreshing = true
  try {
    const next = await request()
    if (!open.value || revision !== version) return
    await update(next)
    if (props.inbox && reconnectOnOpen && next.phase === 'idle') {
      reconnectOnOpen = false
      await act(() => request('connect'))
    }
  } catch (cause) {
    if (open.value && revision === version) showError(cause)
  } finally {
    refreshing = false
    if (repeatForNames) { repeatForNames = false; void refresh() }
  }
}

function stopPolling() {
  if (poll) clearInterval(poll)
  poll = undefined
  version += 1
}

watch(() => props.openedBatch, batch => {
  batchView.value = batch
  if (batch) {
    category.value = 'Новые'
    clearChatSelection()
    void refresh()
  }
})
watch(open, value => {
  if (!value) {
    stopPolling()
    password.value = ''
    return
  }
  error.value = ''
  void refresh()
  poll = setInterval(refresh, 1600)
}, { immediate: true })
onUnmounted(stopPolling)

async function act(request: () => Promise<TelegramTestState>) {
  if (busy.value) return false
  busy.value = true
  version += 1
  error.value = ''
  try {
    await update(await request())
    return true
  } catch (cause) {
    showError(cause)
    return false
  } finally {
    busy.value = false
  }
}

async function openContact(contact: TelegramContact) {
  if (busy.value || groupBusy.value || !props.operator) throw new Error('Дождитесь завершения текущего действия.')
  busy.value = true
  const revision = ++version
  try {
    const { chatId, state: next } = await workspaceRequest<{ chatId: string; state: TelegramTestState }>(
      'open-contact', { userId: contact.id, username: contact.username }, props.operator)
    if (revision !== version) return
    const chat = next.dialogs.find(item => item.id === chatId)
    if (!chat) throw new Error('Не удалось открыть диалог.')
    if (batchIds.value && !batchIds.value.has(chat.id)) {
      emit('showAll')
      await nextTick()
    }
    end()
    selected.value.clear()
    category.value = isNewBatchChat(chat, batchIds.value) ? 'Новые' : 'Все'
    switchChat(chatId)
    await update(next)
  } finally { busy.value = false }
  await nextTick()
  if (props.visible) composer.value?.focus()
}

const actionTarget = shallowRef<{ chatId: string; id: number; action: Exclude<MessageAction, 'reply' | 'copy'>; permissions?: MessageOptions; pinning?: boolean; fromBar?: boolean; albumMessageIds?: number[] }>()
const selectedMessage = computed(() => actionTarget.value?.chatId === messageChatId.value
  ? messages.value.find(item => item.id === actionTarget.value?.id) ?? pins.value.find(item => item.id === actionTarget.value?.id) : undefined)

async function chooseMessageAction(message: TelegramTestMessage, action: MessageAction, permissions: MessageOptions, album?: TelegramTestMessage[]) {
  if (busy.value || groupBusy.value || !messageChatId.value) return
  error.value = ''
  if (action === 'copy') {
    try {
      const captions = album?.filter(item => item.text) ?? [message]
      const plain = captions.map(item => item.text).join('\n\n')
      if (captions.some(item => item.emojis?.length || item.links?.length) && typeof ClipboardItem !== 'undefined' && navigator.clipboard.write) {
        const holder = document.createElement('div')
        for (const [i, item] of captions.entries()) {
          if (i) holder.append(document.createElement('br'), document.createElement('br'))
          holder.append(linkFragment(item.text, item.links ?? [], item.emojis))
        }
        await navigator.clipboard.write([new ClipboardItem({ 'text/plain': new Blob([plain], { type: 'text/plain' }),
          'text/html': new Blob([holder.innerHTML], { type: 'text/html' }) })])
      } else await navigator.clipboard.writeText(plain)
    }
    catch { error.value = 'Не удалось скопировать текст. Проверьте доступ браузера к буферу обмена.' }
  } else if (action === 'reply') {
    replyTo.value = message
    await nextTick()
    composer.value?.focus()
  } else {
    actionTarget.value = { chatId: messageChatId.value, id: message.id, action, permissions,
      albumMessageIds: album?.map(item => item.id),
      pinning: action === 'pin' ? !message.pinned : undefined }
  }
}

function loadMessageReply(signal: AbortSignal) {
  const target = actionTarget.value
  const group = historyGroups.value.find(items => items.some(message => message.id === target?.id))
  if (!target || !group || target.chatId !== messageChatId.value) throw new Error('Сообщение уже недоступно в этом чате.')
  return messageQuickReply(group, target.chatId, props.operator, signal)
}

function jumpToMessage(id: number) {
  messageList.value?.querySelector<HTMLElement>('[data-message-id="' + id + '"]')?.scrollIntoView({ block: 'center' })
  trackScroll()
}
async function jumpToPin(id: number) {
  if (!await locate(id)) return
  await nextTick()
  if (focusedPin.value === id) jumpToMessage(id)
}
async function backToLatest(fromButton = false) {
  const animate = fromButton && !pinHistory.value && reducedMotion.value !== 'reduce'
  latest()
  await nextTick()
  const list = messageList.value
  if (!list) return
  if (fromButton) list.focus({ preventScroll: true })
  list.scrollTo({ top: list.scrollHeight, behavior: animate ? 'smooth' : 'instant' })
}
function askToUnpin(message: TelegramTestMessage) {
  if (messageChatId.value && !busy.value && !groupBusy.value)
    actionTarget.value = { chatId: messageChatId.value, id: message.id, action: 'pin', pinning: false, fromBar: true }
}
function closeMessageAction() {
  const target = actionTarget.value
  actionTarget.value = undefined
  void nextTick(() => {
    const trigger = target?.fromBar ? messageList.value?.closest('[data-chat-body]')?.querySelector<HTMLElement>('[data-pin-action]')
      : target?.albumMessageIds ? messageList.value?.querySelector<HTMLElement>('[data-album-actions="' + target.albumMessageIds[0] + '"]')
      : messageList.value?.querySelector<HTMLElement>('[data-message-id="' + target?.id + '"] button[aria-haspopup="menu"]')
    const next = trigger ?? messageList.value
    next?.focus({ preventScroll: true })
  })
}
function hideSelectedPin() {
  const target = actionTarget.value
  if (target?.action === 'pin' && target.pinning === false && target.chatId === messageChatId.value) {
    closeMessageAction()
    setHidden(target.id, true)
  }
}
async function messageActionDone(next: TelegramTestState) {
  version++
  if (actionTarget.value?.pinning) setHidden(actionTarget.value.id, false)
  closeMessageAction()
  await update(next)
}
watch([selectedMessage, chatVisible], () => {
  if (!selectedMessage.value || !chatVisible.value) actionTarget.value = undefined
})
onDeactivated(() => { actionTarget.value = undefined })

async function submitPassword() {
  const value = password.value
  password.value = ''
  await act(() => request('password', { password: value }))
}

async function sendGroupText() {
  const chatId = activeGroup.value?.id
  const draft = text.value.trim()
  if (!chatId || !draft || busy.value || groupBusy.value) return
  if (await act(() => request('send', { group: true, chatId, text: draft, confirmed: 'yes' }))) {
    drafts.delete(chatId)
    if (activeId.value === chatId) text.value = ''
  }
}

const sendQuickReplies: SendReplyQueue = async (items, confirmed, signal) => {
  const chatId = activeChat.value?.id
  const operator = props.operator
  if (!operator || !chatId || !chatVisible.value || activeChat.value?.group || busy.value || groupBusy.value) {
    throw new Error('Выберите доступный личный чат.')
  }
  busy.value = true
  version++
  error.value = ''
  try {
    await sendReplyQueue(items, { operator, chatId, replyToId: replyTo.value?.id }, signal, async next => {
      confirmed()
      if (signal.aborted || props.operator !== operator || activeId.value !== chatId) throw new Error('Чат изменился.')
      replyTo.value = undefined
      await update(next)
    })
    if (pinHistory.value) await backToLatest()
  } finally {
    busy.value = false
  }
}

async function send() {
  const draft = text.value.trim()
  const attachments = files.value
  if (busy.value || groupBusy.value || draftFileIssue.value || (!visibleText.value.trim() && !attachments.length) || visibleText.value.length > (attachments.length ? 1024 : 4096)) return
  const chatId = activeId.value
  const replyToId = replyTo.value?.id
  const mode = attachmentMode.value
  const sent = await act(async () => {
    try {
      return await request('send', {
        text: draft, confirmed: 'yes', files: await attachmentPayload(attachments), attachmentMode: mode,
        replyToId, ...(props.inbox ? { chatId } : {}),
      })
    } catch (cause) {
      if (cause instanceof PartialAttachmentError) {
        const delivered = new Set(cause.sentAttachmentIndexes)
        const remaining = attachments.filter((_, index) => !delivered.has(index))
        if (activeId.value === chatId) {
          files.value = remaining
          if (delivered.has(0)) { text.value = ''; replyTo.value = undefined }
        } else {
          const saved = drafts.get(chatId)
          if (saved) {
            saved.files = remaining
            if (delivered.has(0)) { saved.text = ''; saved.reply = undefined }
          }
        }
      }
      throw cause
    }
  })
  if (sent) {
    drafts.delete(chatId)
    if (activeId.value !== chatId) return
    replyTo.value = undefined
    text.value = ''
    files.value = []
    attachmentMode.value = 'grouped'
    if (pinHistory.value) await backToLatest()
  }
}
</script>

<template>
  <DefineBody>
      <div data-chat-body :class="inbox ? 'flex h-full min-h-0 flex-col gap-3 overflow-y-auto' : 'min-h-0 space-y-4 overflow-y-auto'">
        <p v-if="error || state?.error" role="alert" class="text-sm text-destructive">{{ error || state?.error }}</p>
        <p v-if="!state || state.phase === 'connecting'" role="status" class="text-sm text-muted-foreground">
          {{ state ? 'Подключение к Telegram…' : 'Загружаем настройки…' }}
        </p>
        <p v-else-if="state.phase === 'setup'" class="text-sm text-muted-foreground">
          Укажите CRM_TELEGRAM_API_ID и CRM_TELEGRAM_API_HASH в файле .env.local.
        </p>
        <Button v-else-if="state.phase === 'idle' || state.phase === 'error'" :disabled="busy"
          @click="act(() => request('connect'))">
          {{ state.phase === 'error' ? 'Повторить подключение' : 'Войти через QR' }}
        </Button>
        <div v-else-if="state.phase === 'qr'" class="space-y-3">
          <p class="text-sm text-muted-foreground">
            Откройте Telegram на телефоне, перейдите в «Настройки → Устройства» и отсканируйте QR для подключения устройства.
          </p>
          <img v-if="state.qrImage" :src="state.qrImage" alt="QR для входа в Telegram" width="248" height="248"
            class="mx-auto rounded-lg bg-white">
        </div>
        <form v-else-if="state.phase === 'password'" class="space-y-3" @submit.prevent="submitPassword">
          <label for="telegram-test-password" class="text-sm font-medium">Пароль двухэтапной проверки Telegram</label>
          <Input id="telegram-test-password" v-model="password" type="password" autocomplete="current-password"
            :disabled="busy" />
          <Button type="submit" :disabled="busy || !password">Продолжить вход</Button>
        </form>
        <Button v-else-if="state.phase === 'wrong-account'" variant="outline" :disabled="busy"
          @click="act(() => request('change-account'))">
          Выйти из тестового сеанса
        </Button>
        <TelegramGroupHistory v-else-if="state.phase === 'ready' && activeGroup && operator" :key="activeGroup.id"
          v-model="text" :chat="activeGroup" :today="today" :operator="operator" :busy="busy || groupBusy" @send="sendGroupText" />
        <div v-else-if="state.phase === 'ready' && inbox && !activeChat" role="status"
          class="chat-panel flex flex-1 flex-col items-center justify-center gap-3 rounded-2xl bg-muted/40 p-4 text-center text-muted-foreground dark:bg-card/40">
          <MessageCircle aria-hidden="true" class="size-8" />
          <template v-if="activeDraft">
            <strong class="text-foreground">@{{ activeDraft.peer }}</strong>
            <p class="text-sm">Черновик в CRM. Сообщение не отправлено.</p>
            <p class="max-w-sm text-sm">{{ activeDraft.channel
              ? 'В таблице указан канал. Этот ник из PDF нужно сверить с автором.'
              : 'Telegram ограничил поиск. После снятия ограничения снова откройте пачку из меню аккаунта.' }}</p>
          </template>
          <p v-else class="text-sm">Выберите диалог</p>
        </div>
        <template v-else-if="state.phase === 'ready'">
          <p v-if="readError" role="status" class="text-xs text-muted-foreground">{{ readError }}</p>
          <p v-if="!inbox" role="status" class="text-sm text-muted-foreground">Подключён {{ state.account }}. Здесь видны сообщения после подключения.</p>
          <PinnedMessageBar v-if="messageChatId && pins.length" :key="messageChatId" :chat-id="messageChatId"
            :messages="pins" :operator="operator" :disabled="busy || groupBusy" @jump="jumpToPin" @unpin="askToUnpin" />
          <p v-if="pinError" role="status" class="flex items-center gap-2 text-xs text-muted-foreground">
            {{ pinError }} <button type="button" class="underline" @click="failedJump ? jumpToPin(failedJump) : retryPins++">Повторить</button>
          </p>
          <div class="chat-history-frame relative flex min-w-0 flex-col" :class="inbox ? 'min-h-36 flex-1' : 'max-h-56'">
            <div :id="messageLogId" ref="messageList" role="log" tabindex="-1" :aria-label="'Сообщения · ' + recipient"
              @scroll.passive="trackScroll(); readVisible()" :class="inbox ? 'chat-panel flex-1 rounded-2xl bg-muted/40 dark:bg-card/40' : 'max-h-56 rounded-lg border bg-muted/30'"
              class="min-h-0 scroll-pt-11 overflow-y-auto p-3">
              <div ref="messageContent" class="space-y-3">
                <p v-if="!historyDays.length" class="text-sm text-muted-foreground">Сообщений пока нет.</p>
                <div v-for="day in historyDays" :key="day.start" class="space-y-2">
                  <div class="pointer-events-none sticky top-0 z-10 flex justify-center">
                    <time :datetime="new Date(day.start).toISOString()" class="rounded-full border border-black/5 bg-zinc-200/90 px-3 py-1 text-xs font-medium text-zinc-700 shadow-sm backdrop-blur-md dark:border-white/5 dark:bg-zinc-800/90 dark:text-zinc-200">{{ day.label }}</time>
                  </div>
                  <template v-for="entry in day.entries" :key="(messageChatId || recipient) + ':' + entry.key">
                    <article v-if="'copy' in entry" class="telegram-bubble ml-auto space-y-1 rounded-lg bg-primary/15 px-3 py-2">
                      <p class="text-xs font-medium text-muted-foreground">{{ entry.copy.label }}</p>
                      <p class="whitespace-pre-wrap break-words text-sm"><LinkedText :text="entry.copy.text" :links="entry.copy.links" :emojis="entry.copy.emojis" /></p>
                    </article>
                    <TelegramHistoryGroup v-else :items="entry.group" :history="messages" :operator="operator" :chat-id="messageChatId || ''"
                      :selected="selectedMessage?.id" :focused="focusedPin" :disabled="busy || groupBusy || !chatVisible"
                      @action="chooseMessageAction" @jump="jumpToMessage" />
                  </template>
                </div>
              </div>
            </div>
            <Transition enter-active-class="motion-safe:transition motion-safe:duration-150" leave-active-class="pointer-events-none motion-safe:transition motion-safe:duration-150"
              enter-from-class="opacity-0 motion-safe:translate-y-1" leave-to-class="opacity-0 motion-safe:translate-y-1">
              <Button v-if="pinHistory || (historyDays.length && awayFromEnd)" type="button" size="icon" variant="outline"
                :aria-controls="messageLogId" aria-label="К последним сообщениям" title="К последним сообщениям"
                class="absolute right-4 bottom-3 z-10 size-11 rounded-full border-border/60 bg-popover text-popover-foreground shadow-lg hover:bg-accent hover:text-accent-foreground dark:bg-popover dark:hover:bg-accent"
                @click="backToLatest(true)"><ChevronDown class="size-5" aria-hidden="true" /></Button>
            </Transition>
          </div>
          <QuickReplyDialog v-if="actionTarget?.action === 'quick-reply' && selectedMessage" :key="actionTarget.chatId + ':' + actionTarget.id"
            :open="true" telegram :operator="operator" :create-from="loadMessageReply" @update:open="value => { if (!value) closeMessageAction() }" />
          <MessageActionDialog v-else-if="actionTarget && actionTarget.action !== 'quick-reply' && selectedMessage" :key="actionTarget.chatId + ':' + actionTarget.id + ':' + actionTarget.action"
            :action="actionTarget.action" :permissions="actionTarget.permissions" :message="selectedMessage"
            :pinning="actionTarget.pinning" :album-message-ids="actionTarget.albumMessageIds"
            :chat-id="actionTarget.chatId" :recipient="recipient || ''" :dialogs="state.dialogs" :operator="operator" :self-id="state.self?.id"
            @close="closeMessageAction" @done="messageActionDone" @hide-pin="hideSelectedPin" />
          <div v-if="replyTo" class="flex shrink-0 items-center gap-2 rounded-md border-l-2 border-action-primary bg-muted/50 px-3 py-1.5 text-sm">
            <Reply class="size-4 shrink-0" aria-hidden="true" />
            <div class="min-w-0 flex-1"><p class="text-xs font-medium">{{ replyTo.outgoing ? 'Ответ на ваше сообщение' : 'Ответ · ' + recipient }}</p>
              <p class="truncate text-muted-foreground">{{ replyTo.text || replyTo.label || 'Сообщение' }}</p></div>
            <Button size="icon-sm" variant="ghost" aria-label="Отменить ответ" :disabled="busy" @click="replyTo = undefined; composer?.focus()"><X /></Button>
          </div>
          <p v-if="attachmentMode === 'interactive' && draftFileIssue" role="alert" class="text-sm text-destructive">{{ draftFileIssue }}</p>
          <MessageComposer ref="composer" :key="messageChatId" compact :premium="state.self?.premium" v-model:text="text" v-model:images="files" v-model:attachment-mode="attachmentMode" label="Сообщение" :operator="operator" :disabled="busy || groupBusy" :send-on-enter="send" :send-queue="inbox ? sendQuickReplies : undefined">
            <template #send>
              <Button type="button" size="icon" class="size-12 rounded-lg bg-action-primary text-black" title="Отправить" aria-label="Отправить" :disabled="busy || groupBusy || !!draftFileIssue || (!visibleText.trim() && !files.length) || visibleText.length > (files.length ? 1024 : 4096)" @click="send">
                <span class="send-icon" aria-hidden="true" />
              </Button>
            </template>
          </MessageComposer>
        </template>
      </div>
  </DefineBody>
  <div v-if="inbox" class="chat-layout mx-auto grid h-full min-h-0 w-full max-w-[1624px] grid-rows-[auto_minmax(0,1fr)] gap-2 p-2 md:grid-cols-[auto_minmax(0,1fr)] md:grid-rows-1 md:gap-x-5 md:px-3 md:py-6 lg:grid-cols-[auto_minmax(0,1fr)_clamp(15rem,17.56vw,17.5625rem)]">
    <ChatSidebar>
      <Select v-if="accounts && operator" :model-value="operator" :disabled="busy || groupBusy"
        @update:model-value="value => { if (typeof value === 'string' && value !== operator) emit('switchAccount', value) }">
        <SelectTrigger class="chat-panel group flex min-h-14 w-full shrink-0 items-center gap-3 rounded-2xl bg-muted/70 px-3 py-2 text-card-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60 md:h-16 md:py-3 dark:bg-card"
          :aria-label="'Сменить аккаунт Telegram, текущий ' + operatorLabel(accounts, operator)" :aria-describedby="accountDetailsId">
          <TelegramAccountIdentity :id="accountDetailsId" :account="operator" :label="operatorLabel(accounts, operator)" :profile="state?.self" :phase="state?.phase" show-handle compact />
          <span aria-hidden="true" class="grid size-10 shrink-0 place-items-center rounded-full bg-foreground/10 text-muted-foreground">
            <span class="account-chevron size-6 bg-current motion-safe:transition-transform group-data-[state=open]:rotate-180" />
          </span>
        </SelectTrigger>
        <SelectContent position="popper" align="start" class="w-(--reka-select-trigger-width) p-1" aria-label="Аккаунты Telegram">
          <SelectItem v-for="item in accounts" :key="item.name" :value="item.name" :text-value="[item.profile?.name, item.label || item.name].filter(Boolean).join(' ')"
            class="min-h-12 pr-10 [&>span:last-child]:min-w-0 [&>span:last-child]:flex-1">
            <TelegramAccountIdentity :account="item.name" :label="operatorLabel(accounts, item.name)" show-handle
              :profile="item.name === operator ? state?.self : item.profile" :phase="(item.name === operator ? state?.phase : undefined) ?? item.phase ?? (item.ready ? 'ready' : 'idle')" />
            <Badge as="span" variant="secondary" class="min-w-6 tabular-nums" :class="{ 'opacity-65': !item.unreadMessages }"
              :title="item.ready ? 'Непрочитанные сообщения от авторов из пачек' : 'Счётчик недоступен без подключения'">
              <span class="sr-only">{{ item.ready ? 'Непрочитанных сообщений от авторов из пачек: ' : 'Счётчик недоступен без подключения' }}</span>
              {{ item.ready ? item.unreadMessages : '—' }}
            </Badge>
            <template #indicator-icon>
              <img src="@/assets/batches/batch-selected.svg" alt="" width="24" height="24" class="size-6 max-w-none shrink-0" />
            </template>
          </SelectItem>
        </SelectContent>
      </Select>
      <div v-if="operator" class="flex shrink-0 items-center gap-2">
        <AccountContactSearch :identity-revision="identityRevision" :operator="operator" :ready="state?.phase === 'ready' && !!state.self"
          :visible="visible" :disabled="busy || groupBusy" :open-contact="openContact" />
        <Button v-if="activeChat" variant="outline" size="icon" class="size-10 shrink-0 rounded-2xl lg:hidden" aria-label="Карточка автора" title="Карточка автора" @click="profileOpen = true"><ContactRound /></Button>
      </div>
      <div v-if="state?.phase === 'ready'" role="group" aria-label="Папки диалогов" class="chat-panel flex shrink-0 flex-wrap items-start gap-1.5 rounded-[16px] bg-muted/55 px-[13px] py-4 dark:bg-card/[0.32]">
        <Button v-for="tab in tabs" :key="tab.id ?? tab.slot"
          type="button" size="sm" variant="outline" :aria-pressed="activeFolder === tab || category === tab.slot"
          :disabled="busy || groupBusy" @click="filterChats(tab.id ?? tab.slot)"
          class="h-8 rounded-full border bg-background px-3 text-xs leading-[18px] font-medium shadow-none dark:border-white/10 dark:aria-pressed:border-transparent aria-pressed:border-transparent aria-pressed:bg-action-primary aria-pressed:text-action-primary-foreground dark:bg-background dark:aria-pressed:bg-action-primary">
          {{ tab.label }} {{ tab.status === 'ready' ? tab.count : tab.status === 'loading' ? '…' : '—' }}
        </Button>
      </div>
      <div class="flex shrink-0 items-center gap-1">
        <h2 class="mr-auto flex min-w-0 items-center gap-2 text-base">
          <span class="truncate text-muted-foreground">{{ showingNew ? (batchView?.name ?? (batchView ? 'Пачка №' + batchView.number : 'Новые')) : activeFolder?.label || 'Чаты' }}</span>
          <span v-if="state?.phase === 'ready'" class="shrink-0 tabular-nums">{{ rowCount }}</span>
        </h2>
        <Button v-if="showingNew && batchView" size="sm" variant="ghost" :disabled="busy || groupBusy" @click="filterChats('Все')">Все чаты</Button>
        <Button v-if="state?.phase === 'ready' && rowCount && (showingNew || category === 'Все' || activeFolder?.status === 'ready')" size="sm" variant="ghost"
          :disabled="busy || groupBusy" @click="toggleAll()">{{ selected.size === rowCount ? 'Снять выделение' : 'Выбрать все' }}</Button>
        <Button v-if="state?.phase === 'ready'" type="button" size="icon-sm" variant="ghost"
          class="shrink-0 rounded-full text-muted-foreground hover:text-foreground" :title="orderLabel" :aria-label="orderLabel"
          @click="toggleChatOrder">
          <ArrowUpNarrowWide v-if="oldestFirst" class="size-4" aria-hidden="true" />
          <ArrowDownWideNarrow v-else class="size-4" aria-hidden="true" />
        </Button>
        <button v-if="operator" hidden type="button" role="switch" :aria-checked="sorting" :aria-busy="changingDistribution"
          class="ml-auto inline-flex items-center gap-2 rounded-md text-sm focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50 md:gap-3"
          :disabled="changingDistribution || (!sorting && state?.phase !== 'ready')" @click="distribute">
          Распределять ИИ
          <span aria-hidden="true" class="flex h-6 w-[47px] items-center rounded-full px-1" :class="sorting ? 'bg-action-primary' : 'bg-muted-foreground/45'">
            <span class="grid size-5 place-items-center rounded-full bg-background motion-safe:transition-transform" :class="{ 'translate-x-[19px]': sorting }">
              <span class="sort-wand size-3" :class="sorting ? 'bg-action-primary' : 'bg-muted-foreground'" />
            </span>
          </span>
        </button>
      </div>
      <p v-if="showingNew && batchView?.unavailable" role="status" class="text-xs text-muted-foreground">Недоступных контактов в пачке: {{ batchView.unavailable }}</p>
      <p v-if="showingNew && batchView?.duplicates" role="status" class="text-xs text-muted-foreground">Пропущено дублей с другими аккаунтами — {{ batchView.duplicates }}</p>
      <p v-if="activeFolder && activeFolder.status !== 'ready'" role="status" class="text-xs text-muted-foreground">
        {{ activeFolder.status === 'missing' ? 'Telegram пока не передал эту папку для выбранного аккаунта.' : activeFolder.status === 'error' ? 'Не удалось загрузить папку. CRM повторит попытку.' : 'Загружаем папку из Telegram…' }}
      </p>
      <p v-else-if="activeFolder && !visibleChats.length" role="status" class="text-xs text-muted-foreground">В папке пока нет личных диалогов.</p>
      <p v-if="showingNew && !rowCount && state?.phase === 'ready'" role="status" class="text-xs text-muted-foreground">
        {{ batchView ? 'В этой пачке нет новых диалогов.' : 'Новых диалогов пока нет.' }}
      </p>
      <p v-if="folderNotice" role="status" class="text-xs text-muted-foreground">{{ folderNotice }}</p>
      <p v-if="sortError" role="alert" class="text-xs text-destructive">{{ sortError }}</p>
      <div ref="chatList" role="group" aria-label="Список чатов" class="chat-panel flex max-h-[17dvh] min-h-0 select-none flex-col overflow-y-auto overscroll-contain rounded-2xl bg-muted/45 md:max-h-none md:flex-1 dark:bg-card/45"
        @pointerdown="down" @pointermove="move" @pointerup="end" @pointercancel="end" @lostpointercapture="end"
        @keydown="selectAllKey" @keydown.esc="selected.clear()">
        <TelegramChatRow v-for="chat in visibleChats" :key="chat.id" :chat="chat" :local-removal="chat.group || state?.localChatRemoval"
          :today="today" :reminder="followUps && reminderDays(followUps[chat.id], now / 1000)"
          :operator="operator" :selected="activeId === chat.id" :marked="selected.has(chat.id)" :disabled="busy || groupBusy"
          :status="statusOf(chat)" :manual="!!manualStatus(chat)" @categorize="categorize(chat, $event)"
          @mark-unread="act(() => request('mark-unread', { chatId: chat.id, marked: !chat.markedAsUnread }))"
          @archive="act(() => request('archive', { chatId: chat.id, archived: !chat.archived }))" @remove="askToDelete([chat])"
          @open="selectChat(chat.id)" @toggle="toggle(chat.id, $event)" />
        <div v-for="draft in batchDrafts" :key="draftKey(draft.peer)" class="flex w-full shrink-0 items-center gap-3 rounded-xl p-3"
          :class="draftPeer === draft.peer ? 'bg-action-primary text-action-primary-foreground' : 'hover:bg-muted'">
          <button type="button" role="checkbox" :aria-label="'Выбрать @' + draft.peer" :aria-checked="selected.has(draftKey(draft.peer))"
            :data-select-chat="draftKey(draft.peer)" :disabled="busy || groupBusy" @click="toggle(draftKey(draft.peer), $event)"
            class="grid size-10 shrink-0 place-items-center rounded-full bg-muted text-sm font-semibold text-muted-foreground aria-checked:bg-action-primary aria-checked:text-action-primary-foreground">
            <Check v-if="selected.has(draftKey(draft.peer))" aria-hidden="true" class="size-5" />
            <template v-else>{{ draft.peer.slice(0,2).toUpperCase() }}</template>
          </button>
          <button type="button" :disabled="busy || groupBusy" :aria-pressed="draftPeer === draft.peer"
            @click="switchChat(''); draftPeer = draft.peer" class="min-w-0 flex-1 text-left">
            <span class="block truncate text-sm font-semibold">@{{ draft.peer }}</span>
            <span class="block text-xs opacity-75">{{ draft.channel ? 'Ник из PDF · нужна сверка' : 'Черновик · без отправки' }}</span>
          </button>
        </div>
      </div>
    </ChatSidebar>
    <DeleteTelegramChat v-if="deleteTargets?.length && operator" :key="operator + '/' + deletionMode + '/' + deleteTargets[0]!.id" :chats="deleteTargets"
      :account="operator" :account-label="operatorLabel(accounts, operator)" :local-removal="state?.localChatRemoval" :remove="deleteChat"
      :selection="deletionMode !== 'single'" :crm-only="deletionMode === 'crm'" :action-error="deleteError" @close="closeChatDeletion" />
    <section class="relative flex min-h-0 min-w-0 flex-col gap-3 md:gap-4" aria-label="Переписка в Telegram">
      <slot name="navigation" />
      <ChatBody />
      <ChatGroupActions v-if="visible || groupBusy" :chats="chosen" :drafts="chosenDrafts" :sender="sender" :refresh-batch="refreshBatch"
        :operator="operator" :archived="chosen.length > 0 && chosen.every(chat => chat.archived)" :folder="activeFolder" @notice="folderNotice = $event"
        @clear="selected.clear()" @hide="askToDelete(chosen, 'crm')" @remove="askToDelete(chosen, 'selection')" @done="groupDone" @busy="groupBusy=$event" />
    </section>
    <aside v-if="activeChat" aria-label="Карточка автора" class="chat-panel hidden min-h-0 overflow-y-auto rounded-2xl bg-muted/45 py-2 lg:block dark:bg-card/50">
      <ContactDetails :chat="activeChat" :operator="operator" :status="statusOf(activeChat)" :disabled="busy || groupBusy" @categorize="categorize(activeChat!, $event)" />
    </aside>
    <Dialog v-if="activeChat" v-model:open="profileOpen">
      <DialogContent class="chat-author-dialog max-h-[85dvh] overflow-y-auto">
        <DialogHeader><DialogTitle>Карточка автора</DialogTitle><DialogDescription>{{ activeChat.recipient }}</DialogDescription></DialogHeader>
        <ContactDetails :chat="activeChat" :operator="operator" :status="statusOf(activeChat)" :disabled="busy || groupBusy" @categorize="categorize(activeChat!, $event)" />
      </DialogContent>
    </Dialog>
  </div>
  <Dialog v-else v-model:open="open">
    <DialogTrigger as-child>
      <Button size="sm" variant="outline" aria-label="Тест Telegram">
        <Send class="size-4" aria-hidden="true" />
        <span class="hidden sm:inline">Тест Telegram</span>
      </Button>
    </DialogTrigger>
    <DialogContent class="max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)] overflow-hidden sm:max-w-lg">
      <DialogHeader class="pe-7 text-start">
        <DialogTitle>Тест Telegram</DialogTitle>
        <DialogDescription v-if="state?.expectedAccount">
          {{ state.expectedAccount }} · {{ state.recipient }}
        </DialogDescription>
        <DialogDescription v-else>Подключение одного тестового диалога.</DialogDescription>
      </DialogHeader>

      <ChatBody />
    </DialogContent>
  </Dialog>
</template>

<style scoped>
.account-chevron { mask: url('../assets/chat/account-chevron.svg') center / contain no-repeat; }
.sort-wand { mask: url('../assets/chat/auto-sort.svg') center / contain no-repeat; }
@media (max-width: 47.99rem) and (max-height: 40rem) {
  .chat-layout { grid-template-rows: minmax(0, 31%) minmax(0, 1fr); }
  .chat-layout > aside { overflow-y: auto; }
  .chat-layout [aria-label="Список чатов"] { flex: none; max-height: none; }
  .chat-history-frame { min-height: 2.5rem; }
  [data-chat-body] > fieldset { min-height: 0; max-height: calc(100% - 3.5rem); }
}
</style>
