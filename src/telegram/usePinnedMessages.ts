import { computed, onScopeDispose, ref, shallowRef, watch, type Ref } from 'vue'
import { useLocalStorage } from '@vueuse/core'
import { workspaceRequest } from './workspace'
import type { TelegramChat, TelegramTestMessage } from './api'

export function usePinnedMessages(chat: Readonly<Ref<TelegramChat | undefined>>, recent: Readonly<Ref<TelegramTestMessage[]>>,
  account: () => string | undefined, owner: () => number | string | undefined, visible: () => boolean) {
  const scope = computed(() => chat.value && owner() && visible() ? owner() + '/' + chat.value.id : '')
  const hidden = useLocalStorage<Record<string, number[]>>('hello-crm-hidden-message-pins', {})
  const hiddenIds = computed(() => new Set(hidden.value[scope.value] ?? []))
  const saved = shallowRef<TelegramTestMessage[]>([])
  const loadedRevision = ref<number>()
  const history = shallowRef<TelegramTestMessage[]>()
  const focused = ref<number>()
  const error = ref('')
  const retry = ref(0)
  const failedJump = ref<number>()
  let navigation: AbortController | undefined

  function latest() {
    navigation?.abort()
    history.value = undefined
    focused.value = undefined
    failedJump.value = undefined
  }
  watch(scope, () => { latest(); saved.value = []; loadedRevision.value = undefined; error.value = '' }, { flush: 'sync' })
  onScopeDispose(latest)
  watch([scope, () => chat.value?.pinsRevision ?? 0, retry], async ([key, version], _, cleanup) => {
    if (!key || !chat.value) return
    const controller = new AbortController()
    cleanup(() => controller.abort())
    error.value = ''
    try {
      const result = await workspaceRequest<{ messages: TelegramTestMessage[] }>('pinned-messages', { chatId: chat.value.id }, account(), controller.signal)
      if (controller.signal.aborted || scope.value !== key || version !== (chat.value?.pinsRevision ?? 0)) return
      saved.value = result.messages
      loadedRevision.value = version
      const existing = new Set(result.messages.map(item => item.id))
      const ids = hidden.value[key]
      if (ids?.some(id => !existing.has(id))) hidden.value[key] = ids.filter(id => existing.has(id))
      const anchor = focused.value
      if (history.value && anchor) {
        if (!existing.has(anchor)) latest()
        else {
          const active = navigation
          const page = await workspaceRequest<{ messages: TelegramTestMessage[] }>('pinned-messages',
            { chatId: chat.value.id, around: anchor }, account(), controller.signal)
          if (!controller.signal.aborted && active === navigation && history.value && focused.value === anchor) history.value = page.messages
        }
      }
    } catch {
      if (!controller.signal.aborted) error.value = 'Не удалось загрузить закреплённые сообщения.'
    }
  }, { immediate: true })

  const pins = computed(() => {
    const indexed = new Map(saved.value.map(message => [message.id, message]))
    const current = loadedRevision.value === (chat.value?.pinsRevision ?? 0)
    for (const message of recent.value) {
      if (message.pinned && (!current || indexed.has(message.id))) indexed.set(message.id, message)
    }
    return [...indexed.values()].filter(message => !hiddenIds.value.has(message.id)).sort((a, b) => a.id - b.id)
  })
  const messages = computed(() => {
    const current = new Map(recent.value.map(message => [message.id, message]))
    const pinned = new Set(pins.value.map(message => message.id))
    return (history.value ?? recent.value).map(stored => {
      const message = current.get(stored.id) ?? stored
      return !!message.pinned === pinned.has(message.id) ? message : { ...message, pinned: pinned.has(message.id) }
    })
  })
  function setHidden(id: number, hide: boolean) {
    if (!scope.value) return
    const ids = new Set(hiddenIds.value)
    if (hide) ids.add(id)
    else ids.delete(id)
    if (ids.size) hidden.value[scope.value] = [...ids]
    else delete hidden.value[scope.value]
  }
  async function locate(id: number) {
    const current = chat.value
    if (!current || !scope.value) return false
    navigation?.abort()
    const controller = new AbortController()
    navigation = controller
    error.value = ''
    failedJump.value = undefined
    try {
      if (recent.value.some(message => message.id === id)) history.value = undefined
      else if (!history.value?.some(message => message.id === id)) {
        const result = await workspaceRequest<{ messages: TelegramTestMessage[] }>('pinned-messages',
          { chatId: current.id, around: id }, account(), controller.signal)
        if (controller.signal.aborted) return false
        history.value = result.messages
      }
      focused.value = id
      return true
    } catch {
      if (!controller.signal.aborted) {
        failedJump.value = id
        error.value = 'Не удалось перейти к закреплённому сообщению.'
      }
      return false
    }
  }
  return { pins, messages, history, focused, error, retry, failedJump, setHidden, locate, latest }
}
