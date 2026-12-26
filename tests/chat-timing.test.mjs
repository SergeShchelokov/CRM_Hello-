import assert from 'node:assert/strict'
import test from 'node:test'
import { chatPreviewTime, groupHistoryDays, mergeFollowUp, reminderDays, sortChats, splitChatTabs } from '../src/telegram/chat-timing.ts'

test('New shows only unstarted batch chats, filtered by the opened batch without narrowing All', () => {
  const chat = { id: 'new', profile: { batch: 35 }, messages: [] }
  const other = { ...chat, id: 'other', profile: { batch: 36 } }
  const history = [
    { ...chat, id: 'known', classification: { firstId: 4 } },
    { ...chat, id: 'restored', classification: { previousContact: true } },
    { ...chat, id: 'unloaded', historyDeferred: true },
    { ...chat, id: 'copy', batchCopies: [{ batchStartedAt: 7 }] },
    { ...chat, id: 'inbound', messages: [{ outgoing: false, date: 30 }] },
    { ...chat, id: 'outbound', messages: [{ outgoing: true, state: 'read', date: 15 }] },
  ]
  const chats = [chat, other, ...history]
  const batch = new Set([chat.id, ...history.map(c => c.id)])
  assert.deepEqual(splitChatTabs(chats, batch), { fresh: [chat], all: history })
  assert.deepEqual(splitChatTabs(chats).fresh, [chat, other])
  for (const state of ['sending', 'failed']) {
    chat.messages = [{ outgoing: true, state, date: 20 }]
    assert.deepEqual(splitChatTabs(chats, batch).fresh, [chat])
  }
  chat.messages[0].state = 'sent'
  const { all, fresh } = splitChatTabs(chats, batch)
  assert.equal(fresh.length, 0)
  assert.deepEqual(sortChats(all, false).slice(0, 3).map(c => c.id), ['inbound', 'new', 'outbound'])
})

test('chat order keeps Telegram pins and empty rows in place in both directions', () => {
  const chats = [
    { id: 'empty', messages: [] },
    { id: 'outgoing', messages: [{ date: 1 }, { date: 30, outgoing: true }] },
    { id: 'pin2', messages: [{ date: 50 }], pinOrder: '9223372036854775804' },
    { id: 'copy', messages: [{ date: 5 }], batchCopies: [{ batchStartedAt: 20 }] },
    { id: 'incoming', messages: [{ date: 10, outgoing: false }], unreadCount: 8 },
    { id: 'tie', messages: [{ date: 10 }] },
    { id: 'pin1', messages: [], pinOrder: '9223372036854775805' },
    { id: 'anotherEmpty', messages: [] },
  ]
  const ids = oldest => sortChats(chats, oldest).map(chat => chat.id)
  assert.deepEqual(ids(false), ['pin1', 'pin2', 'outgoing', 'copy', 'incoming', 'tie', 'empty', 'anotherEmpty'])
  assert.deepEqual(ids(true), ['pin1', 'pin2', 'incoming', 'tie', 'copy', 'outgoing', 'empty', 'anotherEmpty'])
  assert.equal(chats[0].id, 'empty')
  chats[0].messages.push({ date: 60 })
  assert.equal(ids(false)[2], 'empty')
  assert.equal(ids(true).at(-2), 'empty')
})

test('chat previews switch at local midnight, then show the weekday through day seven', () => {
  const midnight = d => new Date(2027, 0, d).getTime() / 1000
  const sent = new Date(2026, 11, 31, 23, 59).getTime() / 1000
  assert.equal(chatPreviewTime(sent, midnight(0)), '23:59')
  assert.equal(chatPreviewTime(sent, midnight(1)), 'Вчера 23:59')
  assert.equal(chatPreviewTime(sent, midnight(2)), 'Чт 23:59')
  assert.equal(chatPreviewTime(sent, midnight(7)), 'Чт 23:59')
  assert.equal(chatPreviewTime(sent, midnight(8)), '31.12.2026')
})

test('reminders use the first successful message, including a burst and a missed reminder', () => {
  const day = 86400, first = 1_800_000_000
  const initial = mergeFollowUp(undefined, { first, last: first + 50 })
  assert.equal(reminderDays(initial, first + 3 * day - 1), undefined)
  assert.equal(reminderDays(initial, first + 3 * day), 3)
  assert.equal(reminderDays(initial, first + 7 * day), 7)
  const repeated = mergeFollowUp(initial, { first, last: first + 4 * day })
  assert.equal(reminderDays(repeated, first + 6 * day), undefined)
  const restored = mergeFollowUp(JSON.parse(JSON.stringify(repeated)), { first: first + 4 * day, last: first + 4 * day })
  assert.equal(reminderDays(restored, first + 8 * day), 7)
  const finished = mergeFollowUp(restored, { first, last: first + 7 * day })
  assert.equal(reminderDays(mergeFollowUp(finished, initial), first + 14 * day), undefined)
})

test('a reply ends only its own cycle, including when the browser previously saved closed', () => {
  const day = 86400, first = 1_800_000_000
  const start = { first, last: first + 12, replyId: 20 }
  const old = { first: first - 4 * day, last: first - 3 * day, replyId: 10 }
  assert.equal(mergeFollowUp(old, 'closed'), 'closed')
  for (const saved of ['closed', old, { first: old.first, last: old.last }]) {
    const next = mergeFollowUp(saved, start)
    assert.deepEqual(next, start)
    assert.equal(reminderDays(next, first + 3 * day - 1), undefined)
    assert.equal(reminderDays(next, first + 3 * day), 3)
    assert.equal(reminderDays(next, first + 7 * day), 7)
  }
  const repeated = mergeFollowUp(start, { first, last: first + 4 * day, replyId: 20 })
  assert.equal(reminderDays(repeated, first + 4 * day), undefined)
  assert.equal(reminderDays(mergeFollowUp(repeated, 'closed'), first + 8 * day), undefined)
  const next = { first: first + 8 * day, last: first + 8 * day, replyId: 23 }
  assert.deepEqual(mergeFollowUp(repeated, next), next)
})

test('chat dates use local midnight across month and year boundaries and preserve albums', () => {
  const local = (m, d, h = 12) => new Date(2026, m, d, h).getTime() / 1000
  const album = { date: local(11, 31, 23), group: [1, 2] }
  const entries = [{ date: local(-1, 1) }, { date: local(11, 29) }, album, { date: local(12, 1, 0) }, { date: local(12, 1, 1) }]
  const days = groupHistoryDays(entries, local(12, 1))
  assert.match(days[0].label, /1 декабря 2025/)
  assert.match(days[1].label, /29 декабря 2026/)
  assert.equal(days[2].label, 'Вчера')
  assert.deepEqual(days[2].entries, [album])
  assert.equal(days[3].label, 'Сегодня')
  assert.equal(days[3].entries.length, 2)
  assert.equal(groupHistoryDays(entries, local(12, 2)).at(-1).label, 'Вчера')
  assert.equal(groupHistoryDays([{ date: local(1, 3) }], local(1, 5))[0].label, '3 февраля')
  assert.deepEqual(groupHistoryDays([], local(1, 5)), [])
})
