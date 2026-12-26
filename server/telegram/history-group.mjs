import { avatarFile, downloadCurrentFile, toMessage } from './conversation.mjs'

// The locally configured group is deliberately separate from the CRM contact list and queues.
export async function openHistoryGroup(client, accountId, config, removedIds) {
  const [owner, id, start] = (config || '').split(',')
  const chat_id = Number(id)
  const since = Date.parse(start) / 1000
  if (String(accountId) !== owner || !Number.isSafeInteger(chat_id) || chat_id >= 0 || !Number.isFinite(since)) return
  // TDLib may not have restored this supergroup to the local chat list yet.
  const supergroup_id = -chat_id - 1_000_000_000_000
  if (supergroup_id <= 0 || removedIds.has(chat_id)) return
  const chat = await client.invoke({ _: 'createSupergroupChat', supergroup_id, force: false })
  if (chat.id !== chat_id || chat.type._ !== 'chatTypeSupergroup' || chat.type.is_channel) return
  const names = new Map()
  const messages = new Map()
  let cursor = 0, done = false, pending
  const removed = new Set()
  let latest = chat.last_message
  const avatarId = chat.photo?.small?.id ?? 0
  const format = m => ({ ...toMessage(m), sender: names.get(m.sender_id?.user_id) || m.author_signature || chat.title })
  async function load() {
    const page = await client.invoke({ _: 'getChatHistory', chat_id, from_message_id: cursor, offset: 0, limit: 100, only_local: false })
    const rows = page.messages.filter(m => m.chat_id === chat_id && (!cursor || m.id < cursor))
    if (!rows.length && page.messages.length) throw new Error('Invalid group history cursor')
    const batch = rows.filter(m => m.date >= since)
    for (const id of new Set(batch.map(m => m.sender_id?.user_id))) {
      if (!id || names.has(id)) continue
      const user = await client.invoke({ _: 'getUser', user_id: id })
      names.set(id, [user.first_name, user.last_name].filter(Boolean).join(' ') || 'Участник')
    }
    for (const m of batch) if (!removed.has(m.id) && !messages.has(m.id)) messages.set(m.id, m)
    done = !rows.length || batch.length < rows.length
    cursor = rows.at(-1)?.id || cursor
    removed.clear()
  }
  return {
    id: chat_id,
    snapshot() {
      return { id, title: chat.title, recipient: chat.title, username: '', avatarId, archived: false, unreadCount: 0, lastReadInbox: 0,
        group: true, since, messages: latest && latest.date >= since ? [format(latest)] : [] }
    },
    async history(before) {
      if (!Number.isSafeInteger(before) || before < 0) throw new Error('Invalid cursor')
      // Never ask Telegram for arbitrary message IDs. Advance only from the last loaded page.
      if (!done && (!cursor || (before && before <= cursor))) {
        pending ??= load().finally(() => { pending = undefined })
        await pending
      }
      const page = [...messages.values()].filter(m => !before || m.id < before).sort((a,b) => b.id - a.id)
      const rows = page.slice(0, 100).reverse()
      return { messages: rows.map(format), more: !done || page.length > rows.length }
    },
    update(event) {
      if (event._ === 'updateUser' && names.has(event.user.id)) {
        names.set(event.user.id, [event.user.first_name, event.user.last_name].filter(Boolean).join(' ') || 'Участник')
      }
      if ((event.chat_id ?? event.message?.chat_id) !== chat_id) return
      if (event._ === 'updateChatTitle') chat.title = event.title
      if (event._ === 'updateChatLastMessage') latest = event.last_message
      if (event._ === 'updateNewMessage' || event._ === 'updateMessageSendSucceeded') {
        const m = event.message
        if (!m.sending_state && m.date >= since) {
          messages.set(m.id, m)
          latest = m
        }
      }
      if (event._ === 'updateMessageContent') {
        const m = messages.get(event.message_id)
        if (m) m.content = event.new_content
        if (latest?.id === event.message_id) latest.content = event.new_content
      }
      if (event._ === 'updateDeleteMessages' && event.is_permanent) {
        for (const id of event.message_ids) {
          if (pending) removed.add(id)
          messages.delete(id)
          if (latest?.id === id) latest = undefined
        }
      }
    },
    downloadMedia(messageId, fileId) {
      return downloadCurrentFile(client, () => {
        if (messageId === 'avatar') return avatarFile(avatarId, fileId)
        const m = messages.get(messageId)
        if (m) {
          const item = format(m)
          return [item.media, item.preview].find(f => f?.id === fileId)
        }
      })
    },
    async sendText(text) {
      const m = await client.invoke({ _: 'sendMessage', chat_id,
        input_message_content: { _: 'inputMessageText', text: { _: 'formattedText', text, entities: [] } } })
      return m.id
    },
  }
}
