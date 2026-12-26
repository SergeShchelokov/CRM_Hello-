import { shallowRef } from 'vue'
import { attachmentError, type QuickReply } from '../quickReplies'
import { attachmentPayload, telegramTestRequest, type TelegramTestState } from './api'
import { sectionIssue } from './sections.mjs'
import { readDraft } from './text-links.mjs'

export const replyLimit = 6
export type SendReplyQueue = (items: QuickReply[], confirmed: () => void, signal: AbortSignal) => Promise<void>

export function useReplySelection() {
  const selected = shallowRef<QuickReply[]>([])
  let timer: ReturnType<typeof setTimeout> | undefined
  let held: QuickReply | undefined

  function cancelHold() {
    clearTimeout(timer)
    timer = undefined
  }
  function startHold(item: QuickReply, event: PointerEvent) {
    if (!event.isPrimary || event.button !== 0) return
    cancelHold()
    held = undefined
    if (selected.value.length) return
    timer = setTimeout(() => {
      held = item
      selected.value = [item]
    }, 2000)
  }
  function select(item: QuickReply, event: MouseEvent) {
    cancelHold()
    // The click following a completed hold must not deselect the first card.
    if (event.detail && held === item) { held = undefined; return true }
    held = undefined
    if (!selected.value.length && !event.shiftKey) return false
    if (selected.value.includes(item)) selected.value = selected.value.filter(reply => reply !== item)
    else if (selected.value.length < replyLimit) selected.value = [...selected.value, item]
    return true
  }
  function reset() {
    cancelHold()
    held = undefined
    selected.value = []
  }
  return { selected, startHold, cancelHold, select, reset }
}

export function queueIssue(items: QuickReply[]) {
  if (!items.length || items.length > replyLimit) return 'Выберите от 1 до 6 быстрых ответов.'
  for (const item of items) {
    const visible = readDraft(item.text.trim()).text
    const limit = item.images.length ? 1024 : 4096
    const error = attachmentError(item.images, true) ||
      (item.attachmentMode === 'interactive' && sectionIssue(visible, item.images.every(f => ['image/png', 'image/jpeg'].includes(f.type)))) ||
      (!visible.trim() && !item.images.length ? 'Пустой ответ.' : '') ||
      (visible.length > limit ? 'Сократите текст до ' + limit + ' символов.' : '')
    if (error) return '/' + item.shortcut + ' · ' + error
  }
  return ''
}

export async function sendReplyQueue(items: QuickReply[], target: { operator: string; chatId: string; replyToId?: number },
  signal: AbortSignal, confirmed: (next: TelegramTestState) => Promise<void>) {
  const issue = queueIssue(items)
  if (issue) throw new Error(issue)
  for (const [index, item] of items.entries()) {
    signal.throwIfAborted()
    const files = await attachmentPayload(item.images)
    signal.throwIfAborted()
    const next = await telegramTestRequest('send', {
      chatId: target.chatId, text: item.text.trim(), files, attachmentMode: item.attachmentMode ?? 'grouped',
      replyToId: index === 0 ? target.replyToId : undefined, confirmed: 'yes',
    }, target.operator, signal)
    await confirmed(next)
  }
}
