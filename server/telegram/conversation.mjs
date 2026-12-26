import { classifyHistory, replyContent } from './classification.mjs'
import { describeContent } from './media.mjs'
import { createMessageActions } from './message-actions.mjs'
import { createPinnedHistory } from './pinned-history.mjs'
import { formatDraft, telegramLinks, telegramEmojis } from '../../src/telegram/text-links.mjs'
import { expandableCaption, richContent } from './interactive.mjs'

const maxMessages = 30

export function normalizeUsername(value = '') {
  const username = value.trim().replace(/^@/, '').toLowerCase()
  return /^[a-z0-9_]{1,32}$/.test(username) ? username : ''
}

function hasUsername(user, username) {
  return user.usernames?.active_usernames?.some(name => normalizeUsername(name) === username) === true
}

function personName(user) {
  return [user.first_name, user.last_name].filter(Boolean).join(' ').trim()
}

export function operatorProfile(user) {
  const username = user.usernames?.active_usernames?.[0]
  return { id: user.id, ...(user.is_premium ? { premium: true } : {}), name: personName(user) || (username ? '@' + username : 'Telegram ' + user.id),
    avatarId: user.profile_photo?.small?.id ?? 0, status: user.status ?? { _: 'userStatusEmpty' } }
}

export function operatorIdentity(user) {
  if (!Number.isSafeInteger(user.id) || user.id <= 0) throw dialogError('Telegram не подтвердил аккаунт.', 'TEST_INPUT')
  const usernames = (user.usernames?.active_usernames ?? []).map(name => normalizeUsername(name)).filter(Boolean)
  const fullName = personName(user)
  return { id: user.id, usernames, label: usernames[0] ? '@' + usernames[0] : fullName || ('Telegram ' + user.id) }
}

function dialogError(message, code) {
  return Object.assign(new Error(message), { code })
}

export function isMissingChat(error) {
  if (error?.code === 404) return true
  return error?.code === 400 && /^(?:chat(?: info)? not found|user not found|USER_ID_INVALID|PEER_ID_INVALID|CHAT_ID_INVALID|USERNAME_NOT_OCCUPIED|USERNAME_INVALID)$/i.test(error.message)
}

// Preserve the failing TDLib operation without storing the request payload.
async function invokeTelegram(client, request) {
  try { return await client.invoke(request) }
  catch (error) {
    error.telegramMethod = request._
    throw error
  }
}

async function savedPrivateChat(client, id, username) {
  const request = { _: 'createPrivateChat', user_id: id, force: false }
  try { return await invokeTelegram(client, request) }
  catch (error) { if (!isMissingChat(error)) throw error }

  if (!username) {
    try {
      const user = await invokeTelegram(client, { _: 'getUser', user_id: id })
      if (user.id === id) username = user.usernames?.active_usernames?.[0]
    } catch (error) { if (!isMissingChat(error)) throw error }
  }
  if (username) {
    try {
      const chat = await invokeTelegram(client, { _: 'searchPublicChat', username })
      if (chat.type?._ === 'chatTypePrivate' && chat.type.user_id === id) return chat
    } catch (error) { if (!isMissingChat(error)) throw error }
  }
  // A known user can have no server-side dialog, e.g. when it was opened without sending.
  return invokeTelegram(client, { ...request, force: true })
}

function messageBody(content) {
  const { text, label, media, preview, spoiler, captionAbove, sections, photos } = describeContent(content)
  return {
    kind: content._ === 'messagePhoto' ? 'photo' : content._ === 'messageText' ? 'text' : 'other',
    hasCaption: 'caption' in content,
    text, links: telegramLinks(content.text ?? content.caption), emojis: telegramEmojis(content.text ?? content.caption),
    label, media, preview, spoiler, captionAbove, sections, photos,
  }
}

export function toMessage(message, state) {
  const sending = message.sending_state?._
  const reply = message.reply_to
  return {
    id: message.id, date: message.date, outgoing: message.is_outgoing,
    albumId: message.media_album_id && String(message.media_album_id) !== '0' ? String(message.media_album_id) : undefined,
    pinned: !!message.is_pinned, forwarded: !!message.forward_info,
    replyToId: reply?._ === 'messageReplyToMessage' && reply.chat_id === message.chat_id ? reply.message_id : undefined,
    replyQuote: reply?.quote?.text?.text,
    ...messageBody(message.content),
    state: state ?? (sending === 'messageSendingStatePending' ? 'sending' : sending ? 'failed' : 'sent'),
  }
}

function normalizedName(name) {
  return name.normalize('NFC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('ru')
}

async function matchingContacts(client, query, limit, requireComplete = false) {
  const result = await client.invoke({ _: 'searchContacts', query, limit })
  if (requireComplete && result.total_count > result.user_ids.length) {
    throw dialogError('Слишком много совпадений. Уточните ник контакта.', 'TEST_CHAT_AMBIGUOUS')
  }
  const users = await Promise.all(result.user_ids.slice(0, limit).map(user_id => client.invoke({ _: 'getUser', user_id })))
  return users.filter(user => user.is_contact && user.type?._ === 'userTypeRegular')
}

export async function searchPeople(client, input, ownId, locallyHidden) {
  const query = typeof input === 'string' ? input.trim() : ''
  if (!query || query.length > 96) throw dialogError('Введите имя или @username контакта.', 'TEST_INPUT')
  const handle = query.startsWith('@') ? normalizeUsername(query) : ''
  if (query.startsWith('@') && !handle) return []
  const users = await matchingContacts(client, handle || query, 20)
  if (locallyHidden?.size) {
    const matches = await client.invoke({ _: 'searchChats', query: handle || query, limit: 50 })
    const known = new Set(users.map(user => user.id))
    const ids = matches.chat_ids.filter(id => locallyHidden.has(id) && !known.has(id))
    const hidden = await Promise.all(ids.slice(0, 20).map(user_id => client.invoke({ _: 'getUser', user_id })))
    users.unshift(...hidden.filter(user => user.type?._ === 'userTypeRegular'))
  }
  if (handle) {
    const exact = users.findIndex(user => hasUsername(user, handle))
    if (exact >= 0) users.unshift(...users.splice(exact, 1))
    else {
      try {
        const chat = await client.invoke({ _: 'searchPublicChat', username: handle })
        if (chat.type?._ === 'chatTypePrivate') {
          const user = await client.invoke({ _: 'getUser', user_id: chat.type.user_id })
          if (user.type?._ === 'userTypeRegular' && hasUsername(user, handle)) users.unshift(user)
        }
      } catch (error) {
        if (error.code !== 404 && !/USERNAME_(INVALID|NOT_OCCUPIED)|USERNAME_NOT_FOUND|chat not found/i.test(error.message)) throw error
      }
    }
  }
  return users.filter(user => user.id !== ownId).slice(0,20).map(user => {
    const username = user.usernames?.active_usernames?.[0] || ''
    return { id: user.id, name: personName(user) || (username ? '@' + username : 'Telegram ' + user.id), username }
  })
}

export async function checkDirectContact(client, id, username, ownId, locallyHidden = false) {
  if (!Number.isSafeInteger(id) || id <= 0 || id === ownId || typeof username !== 'string') {
    throw dialogError('Выберите контакт из результатов поиска.', 'TEST_INPUT')
  }
  const user = await client.invoke({ _: 'getUser', user_id: id })
  const known = user.is_contact || hasUsername(user, normalizeUsername(username)) || (locallyHidden && !username)
  if (user.id !== id || user.type?._ !== 'userTypeRegular' || !known) {
    throw dialogError('Контакт изменился. Повторите поиск.', 'TEST_CHAT_INVALID')
  }
}

async function findSavedContact(client, name) {
  const users = await matchingContacts(client, name, 100, true)
  const matches = users.filter(user => normalizedName(personName(user)) === normalizedName(name))
  if (!matches.length) throw dialogError('Контакт с таким полным именем не найден.', 'TEST_CHAT_NOT_FOUND')
  if (matches.length > 1) throw dialogError('Найдено несколько контактов с таким именем. Уточните ник.', 'TEST_CHAT_AMBIGUOUS')
  return matches[0]
}

export function avatarFile(actualId, fileId) {
  if (actualId && actualId === fileId) return { id: fileId, view: 'image', mime: 'image/jpeg', name: 'avatar.jpg' }
}

export async function downloadCurrentFile(client, find) {
  const media = find()
  if (!media) return
  const file = await client.invoke({ _: 'downloadFile', file_id: media.id, priority: 8, offset: 0, limit: 0, synchronous: true })
  if (!find()) return
  if (!file.local?.is_downloading_completed || !file.local.path) throw dialogError('Не удалось загрузить файл.', 'TEST_MEDIA_UNAVAILABLE')
  return { media, path: file.local.path }
}

export async function openTestDialog(client, expectedAccount, recipientUsername = '', contactName = '', savedUserId = 0) {
  const expected = typeof expectedAccount === 'number' ? expectedAccount : normalizeUsername(expectedAccount)
  const recipient = normalizeUsername(recipientUsername)
  if (recipientUsername && !recipient) throw dialogError('Проверьте ник тестового адресата.', 'TEST_CHAT_INVALID')
  const account = await invokeTelegram(client, { _: 'getMe' })
  if (!(typeof expected === 'number' ? account.id === expected : expected && hasUsername(account, expected))) {
    throw dialogError('Войдите в указанный для теста аккаунт Telegram.', 'UNEXPECTED_ACCOUNT')
  }

  if (recipient && contactName) throw dialogError('Укажите одного адресата.', 'TEST_CHAT_INVALID')
  const contact = contactName ? await findSavedContact(client, contactName) : undefined
  const savedMessages = savedUserId === account.id || (!savedUserId && !contact && (!recipient || hasUsername(account, recipient)))
  let chat
  if (savedUserId) chat = await savedPrivateChat(client, savedUserId, recipient)
  else if (savedMessages || contact) chat = await invokeTelegram(client, { _: 'createPrivateChat', user_id: contact?.id || account.id, force: false })
  else chat = await invokeTelegram(client, { _: 'searchPublicChat', username: recipient })
  if (chat.type._ !== 'chatTypePrivate' || (contact && chat.type.user_id !== contact.id) || (savedUserId && chat.type.user_id !== savedUserId)) {
    throw dialogError('Для теста нужен личный диалог Telegram.', 'TEST_CHAT_INVALID')
  }
  let person = contact ?? account
  if (!savedMessages && !contact) {
    const user = await invokeTelegram(client, { _: 'getUser', user_id: chat.type.user_id })
    person = user
    if (user.type._ !== 'userTypeRegular' || (!savedUserId && !hasUsername(user, recipient))) {
      throw dialogError('Тестовый адресат должен быть личным аккаунтом с указанным ником.', 'TEST_CHAT_INVALID')
    }
  }

  return createDialog(client, chat, person, typeof expected === 'number' ? operatorIdentity(account).label : '@' + expected, savedMessages)
}

export async function prepareFirstContact(client, sender, peer, savedId) {
  const username = normalizeUsername(peer)
  if (!username || sender.usernames.includes(username)) throw dialogError('Проверьте ник адресата.', 'TEST_CHAT_INVALID')

  // TDLib sends updateUser before returning a newly discovered user ID.
  let person
  function onUser(update) {
    if (update._ === 'updateUser' && (update.user.id === person?.id || hasUsername(update.user, username))) person = update.user
  }
  client.on('update', onUser)
  let chat
  try { chat = await invokeTelegram(client, { _: 'searchPublicChat', username }) }
  finally { client.off('update', onUser) }

  if (chat.type?._ !== 'chatTypePrivate' || !Number.isSafeInteger(chat.id) || chat.id <= 0 ||
      chat.id !== chat.type.user_id || chat.id === sender.id || (savedId && chat.id !== savedId)) {
    throw dialogError('Не найден нужный личный диалог.', 'TEST_CHAT_INVALID')
  }
  // A previously known user may have no new update. getUser is offline for user accounts.
  if (person?.id !== chat.id) person = await invokeTelegram(client, { _: 'getUser', user_id: chat.id })
  if (person.id !== chat.id || person.type?._ !== 'userTypeRegular' || !hasUsername(person, username)) {
    throw dialogError('Не найден личный аккаунт с указанным ником.', 'TEST_CHAT_INVALID')
  }
  return createDialog(client, chat, person, sender.label, false)
}

function createDialog(client, chat, person, account, savedMessages) {
  let usernames = person.usernames?.active_usernames ?? []
  let profileName = personName(person)
  let title = chat.title || profileName
  let isContact = Boolean(person.is_contact)
  const connectedAt = Math.floor(Date.now() / 1000)
  const messages = new Map()
  const pins = createPinnedHistory(client, chat.id, toMessage)
  const findMessage = id => messages.get(id) ?? pins.get(id)
  let earliestMessageId = Infinity
  let latestIncomingId = 0
  let latestConfirmedId = 0
  noteLatest(chat.last_message)
  let avatarId = chat.photo?.small?.id ?? 0
  let archived = chat.chat_lists?.some(list => list._ === 'chatListArchive') ?? false
  let archiveRevision = 0
  let positions = chat.positions ?? []
  let positionRevision = 0
  function pinnedOrder() {
    const list = archived ? 'chatListArchive' : 'chatListMain'
    const position = positions.find(item => item.list._ === list && String(item.order) !== '0')
    return position?.is_pinned ? String(position.order) : null
  }
  let lastReadInbox = chat.last_read_inbox_message_id ?? 0
  let unreadCount = chat.unread_count ?? 0
  let inboxRevision = 0
  let markedAsUnread = chat.is_marked_as_unread ?? false
  let unreadMarkRevision = 0
  let lastReadOutbox = chat.last_read_outbox_message_id ?? 0
  let loadingHistory = false
  let withHistory = false
  const removedDuringLoad = new Set()
  const followUpSince = savedMessages ? undefined : connectedAt - 7 * 86400
  let replyId = 0
  const unanswered = new Map()

  function trackContact(message) {
    if (!followUpSince || !message || message.chat_id !== chat.id || message.id <= replyId
      || !(message.date >= followUpSince) || message.sending_state || message.scheduling_state
      || !replyContent.test(message.content?._)) return
    if (message.is_outgoing) {
      unanswered.set(message.id, message.date)
      return
    }
    // History is newest first and live updates can interleave with it, even in the same second.
    replyId = message.id
    for (const id of unanswered.keys()) if (id <= replyId) unanswered.delete(id)
  }

  function followUp() {
    if (loadingHistory) return
    if (!unanswered.size) return replyId ? 'closed' : undefined
    let first = Infinity, last = 0
    for (const date of unanswered.values()) {
      first = Math.min(first, date)
      last = Math.max(last, date)
    }
    return replyId ? { first, last, replyId } : { first, last }
  }

  function noteLatest(message) {
    if (message && !message.sending_state) latestConfirmedId = Math.max(latestConfirmedId, message.id)
  }
  function remember(message, state) {
    if (message.chat_id !== chat.id || (!withHistory && message.date < connectedAt)) return
    if (state !== 'failed') trackContact(message)
    noteLatest(message)
    if (!message.sending_state && message.content?._ !== 'messageChatDeleteHistory') {
      earliestMessageId = Math.min(earliestMessageId, message.id)
      if (!message.is_outgoing) latestIncomingId = Math.max(latestIncomingId, message.id)
    }
    messages.set(message.id, toMessage(message, state))
    if (messages.size > maxMessages) {
      const sorted = [...messages.keys()].sort((a, b) => b - a)
      const edge = messages.get(sorted[maxMessages - 1]).albumId
      let keep = maxMessages
      while (edge && keep < sorted.length && keep < maxMessages + 9 && messages.get(sorted[keep]).albumId === edge) keep++
      for (const id of sorted.slice(keep)) messages.delete(id)
    }
  }

  function forget(id, refreshPins = true) {
    if (refreshPins && (pins.get(id) || messages.get(id)?.pinned)) pins.invalidate()
    messages.delete(id)
    pins.forget(id)
    if (loadingHistory) removedDuringLoad.add(id)
  }

  const actions = createMessageActions(client, chat.id, findMessage, remember, forget, savedMessages)
  const withReceipt = message => message.outgoing && message.state === 'sent' && message.id <= lastReadOutbox
    ? { ...message, state: 'read' } : message

  async function send(content, replyToId) {
    const message = await invokeTelegram(client, { _: 'sendMessage', chat_id: chat.id, input_message_content: content, ...await actions.replyFields(replyToId) })
    remember(message)
    return message.id
  }

  return {
    id: chat.id,
    get unreadCount() { return unreadCount },
    get usernames() { return usernames },
    get hasReturningReply() { return latestIncomingId > earliestMessageId },
    get lastMessageId() { return Math.max(latestConfirmedId, lastReadInbox, lastReadOutbox) },
    classifyReplies: (checkpoint, signal, savePage) => classifyHistory(client, chat.id, checkpoint, signal, savePage),
    ...actions,
    async pinnedMessages(around) {
      const list = around === undefined ? await pins.list() : await pins.around(around)
      return list.map(withReceipt)
    },
    async pinMessage(id, pinned, onlyForSelf) {
      await actions.pinMessage(id, pinned, onlyForSelf)
      pins.invalidate()
    },
    async setArchived(value) {
      const revision = archiveRevision
      await client.invoke({ _: 'addChatToList', chat_id: chat.id, chat_list: { _: value ? 'chatListArchive' : 'chatListMain' } })
      if (revision === archiveRevision) archived = value
    },
    async setMarkedAsUnread(value) {
      if (typeof value !== 'boolean') throw dialogError('Некорректная отметка прочтения.', 'TEST_INPUT')
      const revision = unreadMarkRevision
      await client.invoke({ _: 'toggleChatIsMarkedAsUnread', chat_id: chat.id, is_marked_as_unread: value })
      if (revision === unreadMarkRevision) markedAsUnread = value
    },
    async markViewed(messageId) {
      if (!Number.isSafeInteger(messageId) || messageId <= 0) throw dialogError('Некорректный номер сообщения.', 'TEST_INPUT')
      if (messageId <= lastReadInbox) return
      const item = findMessage(messageId)
      if (!item || item.outgoing) throw dialogError('Входящее сообщение недоступно.', 'TEST_INPUT')
      await client.invoke({ _: 'viewMessages', chat_id: chat.id, message_ids: [messageId], source: { _: 'messageSourceChatHistory' }, force_read: true })
    },
    async downloadMedia(messageId, fileId) {
      return downloadCurrentFile(client, () => {
        if (messageId === 'avatar') return avatarFile(avatarId, fileId)
        const message = findMessage(messageId)
        return [message?.media, message?.preview, ...(message?.photos ?? [])].find(item => item?.id === fileId)
      })
    },
    async loadHistory() {
      withHistory = true
      loadingHistory = true
      let cursor = 0
      try {
        await invokeTelegram(client, { _: 'openChat', chat_id: chat.id })
        const listRevision = archiveRevision
        const pinRevision = positionRevision
        const revision = inboxRevision
        const markRevision = unreadMarkRevision
        const currentChat = await invokeTelegram(client, { _: 'getChat', chat_id: chat.id })
        noteLatest(currentChat.last_message)
        if (pinRevision === positionRevision && currentChat.positions) positions = currentChat.positions
        if (listRevision === archiveRevision && currentChat.chat_lists) archived = currentChat.chat_lists.some(list => list._ === 'chatListArchive')
        if (markRevision === unreadMarkRevision) markedAsUnread = currentChat.is_marked_as_unread ?? markedAsUnread
        if (revision === inboxRevision) {
          lastReadInbox = currentChat.last_read_inbox_message_id ?? lastReadInbox
          unreadCount = currentChat.unread_count ?? unreadCount
        }
        lastReadOutbox = Math.max(lastReadOutbox, currentChat.last_read_outbox_message_id ?? 0)
        let boundaryAlbum
        let scanEarlier = !!followUpSince
        while (messages.size < maxMessages || boundaryAlbum || scanEarlier) {
          // A long outgoing series can start before the visible 30 messages. Retain only its timestamps.
          const timingOnly = messages.size >= maxMessages && !boundaryAlbum
          const page = await invokeTelegram(client, { _: 'getChatHistory', chat_id: chat.id, from_message_id: cursor,
            offset: 0, limit: timingOnly ? 100 : boundaryAlbum ? 10 : maxMessages, only_local: false })
          for (const item of page.messages) {
            if (removedDuringLoad.has(item.id)) continue
            if (timingOnly || (boundaryAlbum && String(item.media_album_id) !== boundaryAlbum)) {
              if (!scanEarlier || item.date < followUpSince) break
              trackContact(item)
            } else if (!messages.has(item.id)) remember(item)
          }
          const oldest = page.messages.at(-1)
          if (!oldest?.id || (cursor && oldest.id >= cursor)) break
          cursor = oldest.id
          scanEarlier = scanEarlier && cursor > replyId && oldest.date >= followUpSince
          boundaryAlbum = messages.size >= maxMessages && messages.size < maxMessages + 9 ? messages.get(cursor)?.albumId : undefined
        }
      } finally {
        loadingHistory = false
        removedDuringLoad.clear()
      }
    },
    snapshot: () => ({
      id: String(chat.id),
      followUp: followUp(),
      account,
      lastReadInbox, unreadCount, markedAsUnread, avatarId, archived,
      pinOrder: pinnedOrder(),
      pinsRevision: pins.revision,
      title, username: usernames[0] || '', isContact: !savedMessages && isContact,
      recipient: savedMessages ? 'Избранное' : title || (usernames[0] ? '@' + usernames[0] : 'Telegram ' + chat.id),
      messages: [...messages.values()].map(withReceipt).sort((a, b) => a.date - b.date || a.id - b.id),
    }),
    update(update) {
      if (update._ === 'updateChatLastMessage' && update.chat_id === chat.id) {
        noteLatest(update.last_message)
        trackContact(update.last_message)
      }
      switch (update._) {
        case 'updateUser':
          if (update.user.id === chat.type.user_id) {
            const nextName = personName(update.user)
            // A handle or photo update can carry an unchanged profile name after a chat rename.
            if (nextName !== profileName) title = nextName
            profileName = nextName
            usernames = update.user.usernames?.active_usernames ?? []
            isContact = Boolean(update.user.is_contact)
          }
          break
        case 'updateChatTitle':
          if (update.chat_id === chat.id) title = update.title
          break
        case 'updateChatPosition':
          if (update.chat_id === chat.id && ['chatListMain', 'chatListArchive'].includes(update.position.list._)) {
            positions = [...positions.filter(position => position.list._ !== update.position.list._), update.position]
            positionRevision++
          }
          break
        case 'updateChatLastMessage':
        case 'updateChatDraftMessage':
          if (update.chat_id === chat.id && update.positions) {
            positions = update.positions
            positionRevision++
          }
          break
        case 'updateChatAddedToList':
        case 'updateChatRemovedFromList':
          if (update.chat_id === chat.id && update.chat_list?._ === 'chatListArchive') {
            archiveRevision++
            archived = update._ === 'updateChatAddedToList'
          }
          break
        case 'updateChatPhoto':
          if (update.chat_id === chat.id) avatarId = update.photo?.small?.id ?? 0
          break
        case 'updateChatIsMarkedAsUnread':
          if (update.chat_id === chat.id) {
            unreadMarkRevision++
            markedAsUnread = update.is_marked_as_unread
          }
          break
        case 'updateChatReadInbox':
          if (update.chat_id === chat.id) {
            inboxRevision++
            lastReadInbox = Math.max(lastReadInbox, update.last_read_inbox_message_id)
            unreadCount = update.unread_count
          }
          break
        case 'updateChatReadOutbox':
          if (update.chat_id === chat.id) lastReadOutbox = Math.max(lastReadOutbox, update.last_read_outbox_message_id)
          break
        case 'updateNewMessage':
          if (update.message.chat_id === chat.id && (update.message.is_pinned || update.message.content?._ === 'messagePinMessage')) pins.invalidate()
          remember(update.message)
          break
        case 'updateMessageSendSucceeded':
        case 'updateMessageSendFailed':
          if (update.message.chat_id !== chat.id) return
          messages.delete(update.old_message_id)
          remember(update.message, update._ === 'updateMessageSendSucceeded' ? 'sent' : 'failed')
          break
        case 'updateMessageIsPinned': {
          if (update.chat_id !== chat.id) break
          const item = messages.get(update.message_id)
          if (item) messages.set(item.id, { ...item, pinned: update.is_pinned })
          pins.update(update.message_id, { pinned: update.is_pinned })
          pins.invalidate()
          break
        }
        case 'updateMessageContent': {
          if (update.chat_id !== chat.id) break
          const current = findMessage(update.message_id)
          if (current) {
            const body = messageBody(update.new_content)
            if (messages.has(current.id)) messages.set(current.id, { ...current, ...body })
            pins.update(current.id, body)
            if (current.pinned || pins.get(current.id)) pins.invalidate()
          }
          break
        }
        case 'updateDeleteMessages':
          if (update.chat_id !== chat.id || !update.is_permanent) return
          for (const id of update.message_ids) forget(id, false)
          // A deletion can arrive while the first pinned search is still in flight.
          pins.invalidate()
          break
      }
    },
    async sendInteractive(files, text, replyToId, premium) {
      if (premium) return [await send(richContent(text, files), replyToId)]
      const formatted = expandableCaption(text)
      if (files.length) return this.sendAttachments(files, text, replyToId, formatted)
      return [await send({ _: 'inputMessageText', text: formatted }, replyToId)]
    },
    async sendAttachments(files, caption, replyToId, formatted = formatDraft(caption)) {
      if (formatted.text.length > 1024 || !files.length || files.length > 10) throw dialogError('Проверьте вложения и длину подписи.', 'TEST_INPUT')
      const contents = files.map(({ path, photo }, i) => {
        const file = { _: 'inputFileLocal', path }
        const body = photo
          ? { _: 'inputMessagePhoto', photo: { _: 'inputPhoto', photo: file } }
          : { _: 'inputMessageDocument', document: { _: 'inputDocument', document: file, disable_content_type_detection: true } }
        return { ...body, caption: i === 0 ? formatted : formatDraft('') }
      })
      if (contents.length === 1) return [await send(contents[0], replyToId)]
      const album = await invokeTelegram(client, { _: 'sendMessageAlbum', chat_id: chat.id, input_message_contents: contents, ...await actions.replyFields(replyToId) })
      for (const item of album.messages) remember(item)
      return album.messages.map(item => item.id)
    },
    sendText(text, replyToId) {
      const formatted = formatDraft(text)
      if (!formatted.text.trim() || formatted.text.length > 4096) throw dialogError('Введите от 1 до 4096 символов.', 'TEST_MESSAGE_INVALID')
      return send({ _: 'inputMessageText', text: formatted }, replyToId)
    },
    sendPhoto(path, caption, replyToId) {
      const formatted = formatDraft(caption)
      if (formatted.text.length > 1024) throw dialogError('Подпись к фото должна быть до 1024 символов.', 'TEST_MESSAGE_INVALID')
      return send({
        _: 'inputMessagePhoto',
        photo: { _: 'inputPhoto', photo: { _: 'inputFileLocal', path } },
        caption: formatted,
      }, replyToId)
    },
  }
}
