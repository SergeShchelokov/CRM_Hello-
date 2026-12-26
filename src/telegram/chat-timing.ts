import type { TelegramChat } from './api'

const day = 86400
export type FollowUp = { first: number; last: number; replyId?: number } | 'closed'

export function mergeFollowUp(saved: FollowUp | undefined, current: FollowUp): FollowUp {
  if (current === 'closed' || !saved || saved === 'closed') return current
  if (current.replyId && current.replyId !== saved.replyId) return current
  const first = Math.min(saved.first, current.first)
  const last = Math.max(saved.last, current.last)
  return saved.first === first && saved.last === last ? saved : { ...saved, first, last }
}

export function reminderDays(contact: FollowUp | undefined, now: number) {
  if (!contact || contact === 'closed') return
  const { first, last } = contact
  if (last >= first + 7 * day) return
  if (now >= first + 7 * day) return 7
  if (now >= first + 3 * day && last < first + 3 * day) return 3
}

export function isNewBatchChat(chat: TelegramChat, batchIds?: Set<string>) {
  if (chat.group || !(chat.profile?.batch || batchIds?.has(chat.id))) return false
  if (chat.historyDeferred || chat.oldAccount || chat.classification?.firstId || chat.classification?.previousContact
    || chat.batchCopies?.length || chat.followUp || chat.lastReadInbox > 0 || chat.unreadCount > 0) return false
  return !chat.messages.some(message => !message.outgoing || message.state === 'sent' || message.state === 'read')
}

export function splitChatTabs(chats: TelegramChat[], batchIds?: Set<string>) {
  const all: TelegramChat[] = []
  const fresh: TelegramChat[] = []
  for (const chat of chats) {
    if (!isNewBatchChat(chat, batchIds)) all.push(chat)
    else if (!batchIds || batchIds.has(chat.id)) fresh.push(chat)
  }
  return { all, fresh }
}

export function byPinOrder(a: TelegramChat, b: TelegramChat) {
  // Telegram positions can exceed Number.MAX_SAFE_INTEGER.
  const left = a.pinOrder || '', right = b.pinOrder || ''
  return right.length - left.length || right.localeCompare(left)
}

function lastActivity(chat: TelegramChat) {
  return Math.max(chat.messages.at(-1)?.date ?? 0, chat.batchCopies?.at(-1)?.batchStartedAt ?? 0)
}

export function sortChats(chats: TelegramChat[], oldestFirst: boolean) {
  return [...chats].sort((a, b) => {
    if (a.pinOrder || b.pinOrder) return byPinOrder(a, b)
    const left = lastActivity(a), right = lastActivity(b)
    if (!left || !right) return right - left
    return oldestFirst ? left - right : right - left
  })
}

const shortDate = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long' })
const fullDate = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' })
const clock = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' })
const calendarDate = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' })
const weekdays = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб']

export function chatPreviewTime(timestamp: number, today: number) {
  const date = new Date(timestamp * 1000)
  const midnight = new Date(date).setHours(0, 0, 0, 0) / 1000
  const age = Math.round((today - midnight) / day)
  if (age > 7) return calendarDate.format(date)
  const time = clock.format(date)
  if (age < 1) return time
  return (age === 1 ? 'Вчера' : weekdays[date.getDay()]) + ' ' + time
}

export function groupHistoryDays<T extends { date: number }>(entries: T[], now: number) {
  const today = new Date(now * 1000)
  today.setHours(0, 0, 0, 0)
  const yesterday = new Date(today)
  yesterday.setDate(today.getDate() - 1)
  const days: { start: number; label: string; entries: T[] }[] = []
  for (const entry of entries) {
    const date = new Date(entry.date * 1000)
    const start = date.setHours(0, 0, 0, 0)
    let group = days.at(-1)
    if (group?.start !== start) {
      const format = date.getFullYear() === today.getFullYear() ? shortDate : fullDate
      const label = start === today.getTime() ? 'Сегодня' : start === yesterday.getTime() ? 'Вчера' : format.format(date)
      group = { start, label, entries: [] }
      days.push(group)
    }
    group.entries.push(entry)
  }
  return days
}
