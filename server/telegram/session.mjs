import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import QRCode from 'qrcode'
import { openHistoryGroup } from './history-group.mjs'
import { createLocalClient } from './tdlib.mjs'
import { createAccountEmoji } from './custom-emoji.mjs'
import { noticeFromError, noticeFromUpdate } from './account-notice.mjs'
import { avatarFile, checkDirectContact, downloadCurrentFile, isMissingChat, openTestDialog, operatorIdentity, operatorProfile, prepareFirstContact, searchPeople } from './conversation.mjs'
import { createStageFolders } from './stage-folders.mjs'
import { readDraft } from '../../src/telegram/text-links.mjs'
import { sectionIssue } from '../../src/telegram/sections.mjs'
import { messageText } from './media.mjs'

const maxPhotoBytes = 5 * 1024 * 1024

export function publicTelegramError(error) {
  if (typeof error?.code === 'string' && error.code.startsWith('TEST_')) return error.message
  if (error?.code === 400 && isMissingChat(error)) return 'Telegram пока не нашёл этот диалог. Попробуйте открыть контакт через поиск.'
  if (/MESSAGE_ID_INVALID|^message (is |was )?not found/i.test(error?.message)) return 'Сообщение больше недоступно. Откройте меню другого сообщения.'
  if (error?.message === 'PREMIUM_ACCOUNT_REQUIRED') return 'Для этого формата Telegram требует Premium.'
  if (error?.message === 'MESSAGE_NOT_MODIFIED') return 'Этот текст уже сохранён в Telegram.'
  if (error?.code === 429) return 'Telegram временно ограничил частоту действий. Попробуйте позже.'
  const reason = /^[A-Z][A-Z0-9_]{2,80}$/.test(error?.message) ? error.message : Number.isInteger(error?.code) ? 'код ' + error.code : ''
  const detail = reason ? ' (' + reason + ')' : ''
  return 'Не удалось выполнить действие в Telegram' + detail + '.'
}

function invalid(message, code = 'TEST_INPUT') {
  return Object.assign(new Error(message), { code })
}

export async function savePhoto(directory, dataUrl) {
  const match = /^data:image\/(jpeg|png);base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl)
  if (!match || match[2].length > Math.ceil(maxPhotoBytes / 3) * 4) {
    throw invalid('Выберите фото JPG или PNG до 5 МБ.')
  }
  const bytes = Buffer.from(match[2], 'base64')
  const png = match[1] === 'png'
  const signature = png ? '89504e470d0a1a0a' : 'ffd8ff'
  if (bytes.length > maxPhotoBytes || !bytes.subarray(0, signature.length / 2).equals(Buffer.from(signature, 'hex'))) {
    throw invalid('Выберите корректное фото JPG или PNG до 5 МБ.')
  }
  const path = join(directory, randomUUID() + (png ? '.png' : '.jpg'))
  await writeFile(path, bytes, { flag: 'wx', mode: 0o600 })
  return path
}

export async function sendAttachmentGroups(files, mode, submit, beforeNextGroup) {
  let start = 0
  try {
    for (let end = 1; end <= files.length; end++) {
      // Documents and photos must be in separate Telegram albums.
      if (mode === 'grouped' && end < files.length && files[start].photo === files[end].photo) continue
      if (start && beforeNextGroup) await beforeNextGroup()
      await submit(files.slice(start, end), start === 0)
      start = end
    }
  } catch (error) {
    const delivered = files.slice(0, start).map((_, i) => i)
    for (const index of error.confirmedIndexes ?? []) delivered.push(start + index)
    if (!delivered.length) throw error
    const problem = invalid(`Доставлено вложений: ${delivered.length} из ${files.length}. ${publicTelegramError(error)}`)
    problem.cause = error
    problem.sentAttachmentIndexes = delivered
    throw problem
  }
}

export function validateAttachmentDraft(files, mode, text) {
  if (!['grouped','separate'].includes(mode)) throw invalid('Выберите отправку группой или раздельно.')
  if (!Array.isArray(files) || files.length > 10 || readDraft(text).text.length > (files.length ? 1024 : 4096)) {
    throw invalid('Проверьте текст и количество вложений.')
  }
}

export async function saveAttachments(directory, attachments) {
  const dir = await mkdtemp(join(directory, 'message-'))
  const discard = () => rm(dir, { recursive:true, force:true })
  const files = []
  let size = 0
  try {
    for (const [index, item] of attachments.entries()) {
      const data = typeof item?.data === 'string' && /^data:([^;,]*);base64,([A-Za-z0-9+/]+={0,2})$/.exec(item.data)
      if (!data || typeof item.name !== 'string') throw invalid('Не удалось прочитать вложение.')
      const buffer = Buffer.from(data[2], 'base64')
      size += buffer.length
      if (!buffer.length || size > maxPhotoBytes) throw invalid('Общий размер вложений — до 5 МБ.')
      const photo = ['image/jpeg','image/png'].includes(data[1])
      // Keep the Telegram document name without accepting paths or reserved device names.
      let filename = item.name.replace(/[\\/<>:"|?*\x00-\x1f]/g, '_').replace(/[. ]+$/g, '').slice(0,130)
      if (!filename || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(filename)) filename = 'file-' + index
      const base = filename
      for (let suffix = index; files.some(f => f.name.toLowerCase() === filename.toLowerCase()); suffix++) {
        filename = suffix + '-' + base
      }
      const path = photo ? await savePhoto(dir, item.data) : join(dir, filename)
      if (!photo) await writeFile(path,buffer,{flag:'wx',mode:0o600})
      files.push({ path, photo, name:filename })
    }
    return { files, discard }
  } catch (error) {
    await discard()
    throw error
  }
}

export async function confirmDialogSend(dialog, submit, confirmations, recordSent) {
  const outcomes = new Map()
  let ids, finish
  const result = new Promise(resolve => { finish = resolve })
  function complete() {
    if (!ids) return
    for (const id of ids) {
      const outcome = outcomes.get(id)
      if (!outcome?.message || outcome.recorded) continue
      try {
        recordSent(dialog.id, outcome.message.id, outcome.text)
        outcome.recorded = true
      } catch (error) { finish(error); return }
    }
    if (ids.every(id => outcomes.has(id))) finish(ids.map(id => outcomes.get(id).error).find(Boolean))
  }
  function confirm(update) {
    if (update._ === 'closed') return finish(invalid('Сеанс закрыт. Проверьте результат в диалоге.'))
    if (update.message?.chat_id !== dialog.id || !['updateMessageSendSucceeded','updateMessageSendFailed'].includes(update._)) return
    const message = update.message
    const failure = message.sending_state
    const problem = update.error ?? failure?.error
    outcomes.set(update.old_message_id, update._ === 'updateMessageSendSucceeded'
      ? { message, text: messageText(message.content) }
      : { error: Object.assign(new Error(problem?.message || 'SEND_FAILED'), {
          code: problem?.code, retryAfter: failure?.retry_after, telegramMethod: update._,
        }) })
    complete()
  }
  confirmations.add(confirm)
  const timer = setTimeout(() => finish(invalid('Telegram не подтвердил отправку. Проверьте результат в диалоге.')), 90000)
  try {
    ids = await submit()
    for (const message of dialog.snapshot().messages) {
      if (ids.includes(message.id) && !outcomes.has(message.id) && ['sent','read'].includes(message.state)) {
        outcomes.set(message.id, { message, text: message.text })
      }
    }
    complete()
    const error = await result
    if (error) {
      error.confirmation = true
      error.confirmedIndexes = ids.flatMap((id, index) => outcomes.get(id)?.message ? [index] : [])
      throw error
    }
  } finally { clearTimeout(timer); confirmations.delete(confirm) }
}

export function createTestSession(settings, storedDialogs = () => [], storedStatuses = () => new Map(), recordSent = () => {}, onIdentity, createDriver = createLocalClient, dialogStore = {}) {
  let phase = settings.ready ? 'idle' : 'setup'
  let verifiedId
  const pendingNotices = new Map()
  let verifiedIdentity
  let localChatRemoval = false
  let self
  const opening = new Map()
  const deferredHistory = new WeakSet()
  const removing = new Set()
  let removedIds = new Set()
  let localRemovals = new Map()
  const returnedChats = new Set()
  const restoring = new Map()
  let generation = 0
  let driver
  let accountEmoji
  let stageFolders
  let historyGroup
  let dialogs = []
  let starting
  let retryTimer
  let inboxTimer
  let inboxWarning = ''
  let retryDelay = 2000
  let authState = ''
  let qrLink = ''
  let qrImage = ''
  let errorText = ''
  const profiles = new Map()
  const oldContacts = new Set()
  const pendingIncoming = new Map()
  const confirmations = new Set()

  function cancelRetry() {
    clearTimeout(retryTimer)
    retryTimer = undefined
  }

  function cancelInboxRetry() {
    clearTimeout(inboxTimer)
    inboxTimer = undefined
    inboxWarning = ''
  }

  function scheduleReconnect() {
    if (retryTimer || !settings.accountId || settings.pairing) return
    phase = 'connecting'
    retryTimer = setTimeout(() => { void startOnce() }, retryDelay)
    retryTimer.unref?.()
    retryDelay = Math.min(retryDelay * 2, 60000)
  }

  function fail(error) {
    cancelInboxRetry()
    verifiedId = undefined
    self = undefined
    opening.clear()
    qrImage = ''
    if (error?.code === 'UNEXPECTED_ACCOUNT') {
      cancelRetry()
      phase = 'wrong-account'
      errorText = error.message
      return
    }
    phase = 'error'
    dialogs = []
    errorText = publicTelegramError(error)
    if (['ECONNRESET', 'ETIMEDOUT', 'ENETUNREACH', 'EAI_AGAIN', 'EBUSY'].includes(error?.code)
      || (error?.code >= 500 && error?.code < 600) || /can't lock file|database is locked/i.test(error?.message)) {
      scheduleReconnect()
    }
  }

  async function authorize(client, state) {
    if (authState === state._ && (state._ !== 'authorizationStateWaitOtherDeviceConfirmation' || qrLink === state.link)) return
    authState = state._
    if (state._ !== 'authorizationStateReady' && state._ !== 'authorizationStateWaitTdlibParameters') pendingNotices.clear()
    qrLink = ''
    qrImage = ''
    if (state._ !== 'authorizationStateReady') {
      cancelInboxRetry()
      dialogs = []
      verifiedId = undefined
      self = undefined
      opening.clear()
    }
    switch (state._) {
      case 'authorizationStateWaitOtherDeviceConfirmation': {
        cancelRetry()
        phase = 'connecting'
        qrLink = state.link
        const image = await QRCode.toDataURL(state.link, { width: 248, margin: 2 })
        if (qrLink === state.link && driver?.client === client) {
          qrImage = image
          phase = 'qr'
        }
        break
      }
      case 'authorizationStateWaitPhoneNumber':
        cancelRetry()
        phase = 'connecting'
        await client.invoke({ _: 'requestQrCodeAuthentication', other_user_ids: [] })
        break
      case 'authorizationStateWaitPassword':
        cancelRetry()
        phase = 'password'
        break
      case 'authorizationStateReady': {
        phase = 'connecting'
        let partialInbox = false
        const me = await client.invoke({ _: 'getMe' })
        const user = operatorIdentity(me)
        if (driver?.client !== client || authState !== state._) return
        const expected = settings.accountId ? user.id === settings.accountId : user.usernames.includes(settings.account)
        if (!expected && !(settings.pairing && !settings.account)) {
          throw Object.assign(new Error('Войдите в выбранный аккаунт Telegram.'), { code: 'UNEXPECTED_ACCOUNT' })
        }
        if (onIdentity?.(user) === false) return
        verifiedId = user.id
        stageFolders?.bindAccount(dialogStore.stageBindings?.() ?? [], dialogStore.saveStageBindings)
        for (const notice of pendingNotices.values()) dialogStore.accountNotice?.(notice)
        pendingNotices.clear()
        // QR pairing has now resolved the account to its stable CRM operator key.
        localChatRemoval = settings.account === 'izumrudov'
        self = operatorProfile(me)
        verifiedIdentity = user
        removedIds = dialogStore.removedIds?.() ?? new Set()
        localRemovals = dialogStore.localRemovalCursors?.() ?? new Map()
        // Subscribe restored dialogs to Telegram updates while the remaining dialogs load.
        dialogs = []
        const inbox = settings.emptyInbox || settings.inboxPeer
        const current = () => driver?.client === client && authState === state._ && verifiedId === user.id
        const history = []
        async function restore(username, contactName = '', chatId = 0, direct = false) {
          if (chatId && dialogs.some(item => item.id === chatId)) return
          try {
            const dialog = await openTestDialog(client, user.id, username, contactName, chatId)
            if (!current() || removedIds.has(dialog.id)) return
            if (dialogs.some(item => item.id === dialog.id)) {
              if (chatId) return
              throw invalid('Для списка чатов нужны два разных контакта.')
            }
            dialogs.push(dialog)
            if (inbox) history.push(dialog)
          } catch (error) {
            const unavailable = isMissingChat(error) || error.code === 'TEST_CHAT_NOT_FOUND' ||
              ((direct || chatId > 0) && error.code === 'TEST_CHAT_INVALID')
            if (!inbox || !unavailable) throw error
            partialInbox = true
          }
        }
        const saved = []
        if (!settings.emptyInbox) saved.push({ username: settings.recipient, contactName: settings.contactName })
        if (settings.inboxPeer) saved.push({ username: settings.inboxPeer })
        for (const entry of storedDialogs()) saved.push(entry)
        let nextChat = 0
        let nextHistory = 0
        async function loadSavedHistory(dialog) {
          if (!dialogs.includes(dialog)) return
          try {
            await dialog.loadHistory()
          } catch (error) {
            if (noticeFromError(error)?.kind === 'warning' || error.code === 401 || error.code === 'UNEXPECTED_ACCOUNT') throw error
            partialInbox = true
            return
          }
          if (current() && dialogs.includes(dialog) && dialog.hasReturningReply) markOld(dialog)
        }
        async function syncInbox() {
          try {
            for (; nextChat < saved.length; nextChat++) {
              if (!current()) return
              const { chatId, profile, direct, username, contactName, oldAccount } = saved[nextChat]
              if (removedIds.has(chatId)) continue
              if (oldAccount && !localChatRemoval) oldContacts.add(chatId)
              if (profile) profiles.set(chatId, profile)
              await restore(profile?.telegram || username || '', contactName, chatId, direct)
            }
            if (!current()) return
            phase = 'ready'
            // Advance only after the read finishes, so a rate limit resumes on the same chat.
            for (; nextHistory < history.length; nextHistory++) {
              if (!current()) return
              await loadSavedHistory(history[nextHistory])
            }
            if (current()) inboxWarning = partialInbox ? 'Telegram вернул не все сохранённые диалоги или сообщения. Нужный контакт можно открыть через поиск.' : ''
          } catch (error) {
            if (!current()) return
            const notice = noticeFromError(error)
            if (!inbox || notice?.kind !== 'warning') throw error
            phase = 'ready'
            inboxWarning = 'Telegram временно ограничил загрузку истории. CRM продолжит автоматически.'
            inboxTimer = setTimeout(async () => {
              if (!current()) return
              inboxTimer = undefined
              try { await syncInbox() }
              catch (retryError) { if (current()) fail(retryError) }
            }, (notice.seconds || 60) * 1000)
            inboxTimer.unref?.()
          }
        }
        await syncInbox()
        if (!current()) return
        cancelRetry()
        retryDelay = 2000
        for (const [id, entry] of pendingIncoming) void discoverIncoming(client, id, entry)
        for (const id of returnedChats) restoreReturnedChat(client, id)
        if (settings.historyGroup) {
          try {
            const group = await openHistoryGroup(client, user.id, settings.historyGroup, removedIds)
            if (current()) historyGroup = group
          } catch (error) {
            if (current()) inboxWarning = 'Не удалось открыть группу. ' + publicTelegramError(error)
          }
        }
        stageFolders?.sync()
        void checkLocallyHidden(client)
        break
      }
      case 'authorizationStateWaitTdlibParameters':
      case 'authorizationStateClosing':
      case 'authorizationStateLoggingOut':
        phase = 'connecting'
        break
      case 'authorizationStateClosed':
        phase = 'error'
        errorText = 'Соединение с Telegram закрыто.'
        for (const confirm of confirmations) confirm({ _: 'closed' })
        scheduleReconnect()
        break
      default:
        fail(invalid('Telegram запросил дополнительный шаг входа. Повторите вход с QR.'))
    }
  }

  function hasVisibleHistory(chat) {
    return !!chat.last_message && chat.last_message.content?._ !== 'messageChatDeleteHistory'
      && chat.positions?.some(position => ['chatListMain','chatListArchive'].includes(position.list._) && String(position.order) !== '0')
  }
  function incomingFromPeer(message, id) {
    return id > 0 && message?.chat_id === id && !message.is_outgoing && message.sender_id?._ === 'messageSenderUser'
      && message.sender_id.user_id === id && message.content?._ !== 'messageChatDeleteHistory'
  }
  async function hasIncomingAfter(client, id, after) {
    if (returnedChats.has(id)) return true
    const chat = await client.invoke({ _: 'getChat', chat_id: id })
    let messages = chat.last_message ? [chat.last_message] : []
    let cursor = 0
    while (driver?.client === client && localRemovals.get(id) === after) {
      if (returnedChats.has(id) || messages.some(m => m.id > after && incomingFromPeer(m, id))) return true
      const oldest = messages.at(-1)?.id
      if (!oldest || oldest <= after || oldest === cursor) break
      cursor = oldest
      const page = await client.invoke({ _: 'getChatHistory', chat_id: id, from_message_id: cursor, offset: 0, limit: 30, only_local: false })
      messages = page.messages
    }
    return false
  }
  async function checkLocallyHidden(client) {
    for (const id of localRemovals.keys()) {
      if (driver?.client !== client || phase !== 'ready') return
      await restoreReturnedChat(client, id)
    }
  }
  function restoreReturnedChat(client, id) {
    if (phase !== 'ready' || restoring.has(id)) return restoring.get(id)
    const after = localRemovals.get(id)
    const task = (async () => {
      if (after !== undefined) {
        if (!await hasIncomingAfter(client, id, after) && !returnedChats.has(id)) return
      } else {
        const chat = await client.invoke({ _: 'getChat', chat_id: id })
        if (!hasVisibleHistory(chat) || !returnedChats.has(id)) return
      }
      assertCurrent(client)
      if (!removedIds.has(id) || localRemovals.get(id) !== after) return
      const opened = await openTestDialog(client, verifiedId, '', '', id)
      if (!removedIds.has(id) || localRemovals.get(id) !== after || (after === undefined && !returnedChats.has(id))) return
      await attachDialog(client, opened)
      dialogStore.remember?.(id)
      removedIds.delete(id)
      localRemovals.delete(id)
    })().catch(error => {
      if (driver?.client === client && (after === undefined || !isMissingChat(error))) errorText = publicTelegramError(error)
    }).finally(() => {
      if (restoring.get(id) === task) { restoring.delete(id); returnedChats.delete(id) }
    })
    restoring.set(id, task)
    return task
  }

  function onUpdate(client, update) {
    if (driver?.client !== client) return
    const notice = noticeFromUpdate(update)
    if (notice) {
      if (verifiedId) dialogStore.accountNotice?.(notice)
      else pendingNotices.set(['frozen', 'unfrozen'].includes(notice.kind) ? 'freeze' : 'notice', notice)
    }
    stageFolders?.update(update)
    historyGroup?.update(update)
    accountEmoji?.update(update)
    if (update._ === 'updateAuthorizationState') {
      void authorize(client, update.authorization_state).catch(error => {
        if (driver?.client === client && authState === update.authorization_state._) fail(error)
      })
      return
    }
    if (self && update._ === 'updateUser' && update.user.id === verifiedId) {
      self = operatorProfile(update.user)
      const identity = operatorIdentity(update.user)
      if (identity.label !== verifiedIdentity.label || identity.usernames.join() !== verifiedIdentity.usernames.join()) {
        onIdentity?.(identity)
        verifiedIdentity = identity
      }
    }
    if (self && update._ === 'updateUserStatus' && update.user_id === verifiedId) self = { ...self, status: update.status }
    const chat = update._ === 'updateNewChat' ? update.chat : update._ === 'updateChatLastMessage' ? update : undefined
    const message = update._ === 'updateNewMessage' ? update.message : chat?.last_message
    const id = chat?.id ?? chat?.chat_id ?? message?.chat_id
    if (id > 0 && removedIds.has(id)) {
      const after = localRemovals.get(id)
      if (after !== undefined) {
        if (message?.id > after && incomingFromPeer(message, id)) {
          returnedChats.add(id)
          restoreReturnedChat(client, id)
        } else if (update._ === 'updateNewChat' && message?.id > after) {
          restoreReturnedChat(client, id)
        }
      } else if (chat) {
        if (hasVisibleHistory(chat)) { returnedChats.add(id); restoreReturnedChat(client, id) }
        else returnedChats.delete(id)
      }
    }
    for (const item of dialogs) item.update(update)
    if (phase === 'ready' && (update._ === 'updateUser' || update._ === 'updateChatFolders' || (update._ === 'updateChatTitle' && update.chat_id > 0))) {
      dialogStore.identityChanged?.()
    }
    if (phase === 'ready' && (update._ === 'updateNewMessage' || update._ === 'updateMessageSendSucceeded')) {
      const live = update.message
      if (live?.chat_id > 0 && !removedIds.has(live.chat_id) && (live.is_outgoing || incomingFromPeer(live, live.chat_id))) {
        dialogStore.liveMessage?.(live)
      }
    }
    const incoming = update._ === 'updateNewMessage' ? update.message
      : update._ === 'updateNewChat' && update.chat.unread_count > 0 ? update.chat.last_message : undefined
    if (dialogStore.isBatchAuthor && (settings.inboxPeer || settings.emptyInbox) && incomingFromPeer(incoming, incoming?.chat_id)
        && !removedIds.has(incoming.chat_id)) {
      const dialog = dialogs.find(item => item.id === incoming.chat_id)
      if (dialog) {
        if (dialog.hasReturningReply) markOld(dialog)
      } else {
        const entry = pendingIncoming.get(incoming.chat_id) ?? { latest: 0, checking: false }
        entry.latest = Math.max(entry.latest, incoming.id)
        pendingIncoming.set(incoming.chat_id, entry)
        void discoverIncoming(client, incoming.chat_id, entry)
      }
    }
    for (const confirm of confirmations) confirm(update)

  }

  async function close() {
    generation++
    pendingNotices.clear()
    cancelRetry()
    cancelInboxRetry()
    phase = settings.ready ? 'idle' : 'setup'
    const current = driver
    driver = undefined
    accountEmoji = undefined
    stageFolders = undefined
    historyGroup = undefined
    verifiedId = undefined
    self = undefined
    opening.clear()
    returnedChats.clear()
    localRemovals.clear()
    restoring.clear()
    pendingIncoming.clear()
    oldContacts.clear()
    profiles.clear()
    dialogs = []
    authState = ''
    qrLink = ''
    qrImage = ''
    errorText = ''
    for (const confirm of confirmations) confirm({ _: 'closed' })
    if (current && !current.client.isClosed()) await current.client.close()
  }

  async function start() {
    const closing = close()
    const revision = generation
    phase = 'connecting'
    try {
      await closing
      if (revision !== generation) return
      removedIds = dialogStore.removedIds?.() ?? new Set()
      localRemovals = dialogStore.localRemovalCursors?.() ?? new Map()
      const created = await createDriver(settings)
      if (revision !== generation) { await created.client.close(); return }
      driver = created
      const { client } = driver
      accountEmoji = createAccountEmoji(client, () => assertCurrent(client))
      if (settings.inboxPeer || settings.emptyInbox || dialogStore.remember) {
        stageFolders = createStageFolders(client, () => driver?.client === client && isReady(), async (id, stillMember) => {
          if (id === verifiedId || removedIds.has(id) || dialogs.some(item => item.id === id)) return
          let dialog
          try { dialog = await openTestDialog(client, verifiedId, '', '', id) }
          catch (error) {
            if (isMissingChat(error) || error.code === 'TEST_CHAT_INVALID' || error.code === 'TEST_CHAT_NOT_FOUND') return
            throw error
          }
          if (stillMember() && !removedIds.has(id)) {
            try { dialogStore.checkContact?.(id, dialog.usernames?.[0]) }
            catch (error) { if (error.code === 'TEST_DUPLICATE_CONTACT') return; throw error }
            await attachDialog(client, dialog)
          }
        })
      }
      client.on('error', error => { if (driver?.client === client && authState !== 'authorizationStateClosed') fail(error) })
      client.on('close', () => {
        if (driver?.client === client) void authorize(client, { _: 'authorizationStateClosed' })
      })
      client.on('update', update => onUpdate(client, update))
      const state = await client.invoke({ _: 'getAuthorizationState' })
      if (revision === generation && !authState) await authorize(client, state)
    } catch (error) {
      if (revision === generation && authState !== 'authorizationStateClosed') fail(error)
    }
  }

  async function startOnce() {
    const attempt = start()
    starting = attempt
    try { await attempt }
    finally { if (starting === attempt) starting = undefined }
  }

  function isReady() {
    return Boolean(phase === 'ready' && verifiedId && self && driver && !driver.client.isClosed())
  }

  function activeDialog(chatId) {
    const target = dialogs.find(item => String(item.id) === chatId)
    if (!target || removing.has(target) || phase !== 'ready') throw invalid('Диалог недоступен.')
    return target
  }

  function readyClient() {
    if (!isReady()) throw invalid('Сначала подключите аккаунт Telegram.')
    return driver.client
  }
  function assertCurrent(client) {
    if (client !== driver?.client || phase !== 'ready' || !verifiedId) throw invalid('Аккаунт изменился. Повторите действие.')
  }
  async function emojiRequest(method, arg) {
    const client = readyClient()
    const result = await accountEmoji[method](arg)
    assertCurrent(client)
    return result
  }
  function attachDialog(client, dialog, deferHistory = false) {
    assertCurrent(client)
    if (opening.has(dialog.id)) return opening.get(dialog.id)
    const existing = dialogs.find(item => item.id === dialog.id)
    if (removing.has(existing)) throw invalid('Чат удаляется.')
    if (existing && (deferHistory || !deferredHistory.has(existing))) return existing
    // Subscribe before sending so confirmations and replies are never lost.
    if (existing) dialog = existing
    else dialogs.push(dialog)
    if (deferHistory) {
      deferredHistory.add(dialog)
      return dialog
    }
    const task = dialog.loadHistory().then(() => {
      assertCurrent(client)
      deferredHistory.delete(dialog)
      if (dialog.hasReturningReply) markOld(dialog)
      return dialog
    }).catch(error => {
      // A failed manual history load must not discard a first message or its replies.
      if (!existing) dialogs = dialogs.filter(item => item !== dialog)
      throw error
    }).finally(() => { if (opening.get(dialog.id) === task) opening.delete(dialog.id) })
    opening.set(dialog.id, task)
    return task
  }
  async function confirmedSend(dialog, submit) {
    if (phase !== 'ready' || !dialogs.includes(dialog) || removing.has(dialog)) throw invalid('Диалог недоступен.')
    if (dialog.id !== verifiedId && !dialog.lastMessageId) {
      dialogStore.checkContact?.(dialog.id, dialog.usernames?.[0], profiles.get(dialog.id))
    }
    const current = driver
    try {
      return await confirmDialogSend(dialog, submit, confirmations, recordSent)
    } catch (error) {
      const notice = noticeFromError(error)
      if (notice && current === driver) dialogStore.accountNotice?.(notice)
      throw error
    }
  }
  async function sendPrepared(target, text, files, mode, replyToId, beforeNextGroup) {
    return sendAttachmentGroups(files, mode, (group, first) => confirmedSend(target, () =>
      target.sendAttachments(group, first ? text : '', first ? replyToId : undefined)), beforeNextGroup)
  }
  function isBatchAuthor(dialog) {
    return profiles.has(dialog.id) || dialogStore.isBatchAuthor?.(dialog.id, dialog.usernames) === true
  }
  function markOld(dialog) {
    if (localChatRemoval || !dialogStore.markOld || dialog.id === verifiedId || oldContacts.has(dialog.id) || isBatchAuthor(dialog) || removedIds.has(dialog.id)) return
    dialogStore.markOld(dialog.id)
    oldContacts.add(dialog.id)
  }
  async function discoverIncoming(client, id, entry) {
    if (phase !== 'ready' || entry.checking) return
    const latest = entry.latest
    entry.checking = true
    try {
      if (id === verifiedId || removedIds.has(id) || dialogs.some(dialog => dialog.id === id)) return
      const opened = await openTestDialog(client, verifiedId, '', '', id)
      if (!isBatchAuthor(opened)) {
        // One earlier message proves the conversation existed before this incoming message.
        const page = await client.invoke({ _: 'getChatHistory', chat_id: id, from_message_id: latest, offset: 0, limit: 2, only_local: false })
        if (!page.messages.some(message => message.id < latest && message.content?._ !== 'messageChatDeleteHistory')) return
      }
      assertCurrent(client)
      if (removedIds.has(id)) return
      const dialog = await attachDialog(client, opened)
      if (localChatRemoval || isBatchAuthor(dialog)) dialogStore.remember?.(id)
      else markOld(dialog)
    } catch (error) {
      if (driver?.client === client && !isMissingChat(error) && error.code !== 'TEST_CHAT_INVALID') errorText = publicTelegramError(error)
    } finally {
      if (pendingIncoming.get(id) === entry) {
        if (entry.latest === latest) pendingIncoming.delete(id)
        else { entry.checking = false; void discoverIncoming(client, id, entry) }
      }
    }
  }
  async function deletionScopes(client, target) {
    const chat = await client.invoke({ _: 'getChat', chat_id: target.id })
    assertCurrent(client)
    if (!dialogs.includes(target) || chat.id !== target.id) throw invalid('Диалог изменился. Откройте меню ещё раз.')
    return { self: chat.can_be_deleted_only_for_self === true, all: chat.can_be_deleted_for_all_users === true }
  }

  return {
    activeDialog,
    verifiedUserId: () => verifiedId,
    ownProfile: () => phase === 'ready' ? self : undefined,
    loginState: () => ({ phase, qrImage, error: errorText }),
    async discardPairing() {
      try {
        if (driver && authState === 'authorizationStateReady') await driver.client.invoke({ _: 'logOut' })
      } finally { await close() }
    },
    async readChatFolderCatalog() {
      const client = readyClient()
      const state = await client.invoke({ _: 'getCurrentState' })
      assertCurrent(client)
      const update = state.updates.find(event => event._ === 'updateChatFolders')
      return { accountId: verifiedId, folders: update?.chat_folders.map(folder => ({ id: folder.id, title: folder.name.text.text })) ?? null }
    },
    async groupHistory(chatId, before = 0) {
      const client = readyClient()
      if (!historyGroup || String(historyGroup.id) !== chatId) throw invalid('Группа недоступна.')
      const result = await historyGroup.history(before)
      assertCurrent(client)
      return result
    },
    connectedDialogs: () => [...dialogs],
    unreadBatchMessages: () => phase === 'ready'
      ? dialogs.reduce((total, dialog) => total + (dialog.unreadCount && isBatchAuthor(dialog) ? dialog.unreadCount : 0), 0)
      : 0,
    snapshot() {
      const statuses = storedStatuses()
      const copies = dialogStore.localBatchCopies?.()
      return {
        phase, localChatRemoval, self: phase === 'ready' ? self : undefined,
        expectedAccount: settings.label || (settings.account ? '@' + settings.account : ''),
        recipient: settings.contactName || (settings.recipient ? '@' + settings.recipient : 'Избранное'),
        qrImage,
        error: errorText || inboxWarning,
        messages: [],
        ...dialogs[0]?.snapshot(),
        account: phase === 'ready' ? verifiedIdentity.label : '',
        stageFolders: phase === 'ready' ? stageFolders?.snapshot() : undefined,
        historyGroup: isReady() ? historyGroup?.snapshot() : undefined,
        dialogs: dialogs.map(item => ({ ...item.snapshot(), historyDeferred: deferredHistory.has(item) || undefined,
          folderIds: stageFolders?.idsFor(item.id), profile: profiles.get(item.id), classification: statuses.get(String(item.id)),
          batchCopies: copies?.get(item.id),
          oldAccount: oldContacts.has(item.id) && !isBatchAuthor(item) })),
      }
    },
    async connect() {
      if (!settings.ready) throw invalid('Заполните настройки Telegram в .env.local.')
      if (starting) return starting
      if (phase === 'idle' || phase === 'error') await startOnce()
    },
    async password(password) {
      if (phase !== 'password' || typeof password !== 'string' || !password) {
        throw invalid('Введите пароль двухэтапной проверки в окне входа.')
      }
      await driver.client.invoke({ _: 'checkAuthenticationPassword', password })
    },
    async changeAccount() {
      if (phase !== 'wrong-account') throw invalid('Смена доступна после входа в другой аккаунт.')
      const { client } = driver
      const closed = new Promise(resolve => client.once('close', resolve))
      await client.invoke({ _: 'logOut' })
      await closed
      await close()
      phase = 'idle'
      errorText = ''
    },
    isReady,
    async markViewed(chatId, messageId) {
      await activeDialog(chatId).markViewed(messageId)
    },
    async deletionPermission(chatId, messageId) {
      return { allowed: await activeDialog(chatId).canDeleteForAll(messageId) }
    },
    messageOptions({ chatId, messageId, albumMessageIds }) {
      return activeDialog(chatId).messageOptions(messageId, albumMessageIds)
    },
    async deleteMessage({ chatId, messageId, albumMessageIds, confirmed, scope = 'all' }) {
      if (confirmed !== 'yes') throw invalid('Подтвердите удаление сообщения.', 'TEST_CONFIRMATION_REQUIRED')
      await activeDialog(chatId).deleteMessage(messageId, scope, albumMessageIds)
    },
    async editMessage({ chatId, messageId, text, expectedText, expectedDraft }) {
      await activeDialog(chatId).editMessage(messageId, text, expectedText, expectedDraft)
    },
    async pinMessage({ chatId, messageId, pinned, onlyForSelf }) {
      await activeDialog(chatId).pinMessage(messageId, pinned, onlyForSelf)
    },
    async pinnedMessages({ chatId, around }) {
      const target = activeDialog(chatId)
      const messages = await target.pinnedMessages(around)
      if (activeDialog(chatId) !== target) throw invalid('Диалог изменился. Откройте его ещё раз.')
      return { messages }
    },
    async forwardMessage({ chatId, messageId, albumMessageIds, targetChatId, confirmed }) {
      if (confirmed !== 'yes') throw invalid('Выберите и подтвердите адресата пересылки.', 'TEST_CONFIRMATION_REQUIRED')
      const source = activeDialog(chatId)
      const client = readyClient()
      const ownId = verifiedId
      let target
      if (targetChatId === 'self' && (settings.inboxPeer || settings.emptyInbox)) {
        target = dialogs.find(dialog => dialog.id === ownId) ?? await attachDialog(client, await openTestDialog(client, ownId))
      } else target = activeDialog(targetChatId)
      let forwarded
      await confirmedSend(target, async () => {
        forwarded = await source.forwardTo(messageId, target, () => {
          assertCurrent(client)
          activeDialog(chatId)
          activeDialog(String(target.id))
        }, albumMessageIds)
        return forwarded
      })
      if (targetChatId === 'self') {
        removedIds.delete(ownId)
        localRemovals.delete(ownId)
        dialogStore.remember?.(ownId)
      }
      if (albumMessageIds && forwarded.length !== albumMessageIds.length) {
        throw invalid('Telegram переслал только часть альбома. Проверьте вложения в чате получателя.')
      }
    },
    async chatDeletionScopes(chatId, selection = false) {
      const target = activeDialog(chatId)
      if (!localChatRemoval) return deletionScopes(readyClient(), target)
      const all = selection === true && (await deletionScopes(readyClient(), target)).all
      return { crm: true, self: false, all }
    },
    async deleteChat({ chatId, scope, confirmed, selection }) {
      const permitted = (scope === 'crm' && (localChatRemoval || selection === true))
        || (scope === 'self' && !localChatRemoval)
        || (scope === 'all' && (!localChatRemoval || selection === true))
      if (confirmed !== 'yes' || !permitted) {
        throw invalid('Выберите и подтвердите способ удаления.', 'TEST_CONFIRMATION_REQUIRED')
      }
      const client = readyClient()
      if (scope === 'crm' && !dialogStore.forget) throw invalid('Не удалось открыть локальное хранилище CRM.')
      if (historyGroup && String(historyGroup.id) === chatId) {
        if (scope !== 'crm') throw invalid('Группу можно убрать только из CRM.')
        dialogStore.forget(historyGroup.id)
        removedIds.add(historyGroup.id)
        historyGroup = undefined
        return
      }
      const target = activeDialog(chatId)
      if (opening.has(target.id)) throw invalid('Дождитесь загрузки диалога.')
      removing.add(target)
      try {
        if (scope === 'crm') {
          const after = target.lastMessageId
          dialogStore.forget(target.id, after)
          localRemovals.set(target.id, after)
          returnedChats.delete(target.id)
        } else {
          const allowed = await deletionScopes(client, target)
          if (!allowed[scope]) throw invalid('Telegram не разрешает выбранный способ удаления.')
          await client.invoke({ _: 'deleteChatHistory', chat_id: target.id, remove_from_chat_list: true, revoke: scope === 'all' })
        }
        removedIds.add(target.id)
        dialogs = dialogs.filter(item => item.id !== target.id)
        profiles.delete(target.id)
        oldContacts.delete(target.id)
        if (scope !== 'crm') dialogStore.forget?.(target.id)
      } finally { removing.delete(target) }
    },
    async searchContacts(query) {
      const client = readyClient()
      const contacts = await searchPeople(client, query, verifiedId, localRemovals)
      assertCurrent(client)
      return contacts
    },
    async openContact(id, username = '') {
      const client = readyClient()
      const accountId = verifiedId
      await checkDirectContact(client, id, username, accountId, localRemovals.has(id))
      assertCurrent(client)
      const existing = dialogs.find(item => item.id === id)
      if (removing.has(existing)) throw invalid('Чат удаляется.')
      let dialog = await (opening.get(id) || existing)
      if (!dialog) {
        const opened = await openTestDialog(client, accountId, username, '', id)
        dialog = await attachDialog(client, opened)
      }
      assertCurrent(client)
      removedIds.delete(id)
      localRemovals.delete(id)
      return dialog
    },
    async loadDeferredHistory(chatId) {
      const dialog = activeDialog(chatId)
      if (deferredHistory.has(dialog)) await attachDialog(readyClient(), dialog)
    },
    async prepare(peer, profile, savedId, reopenIds, { deferHistory = false, beforeAttach } = {}) {
      const client = readyClient()
      const opened = deferHistory
        ? await prepareFirstContact(client, verifiedIdentity, peer, savedId)
        : await openTestDialog(client, verifiedId, peer, '', savedId || 0)
      const reopen = reopenIds?.has(opened.id)
      if (removedIds.has(opened.id) && !reopen) throw invalid('Чат удалён из этого аккаунта.', 'TEST_CHAT_INVALID')
      beforeAttach?.(opened.id)
      const attached = await attachDialog(client, opened, deferHistory)
      if (reopen) {
        assertCurrent(client)
        if (!dialogs.includes(attached) || removing.has(attached)) throw invalid('Чат удаляется.', 'TEST_CHAT_INVALID')
        dialogStore.remember(attached.id)
        removedIds.delete(attached.id)
        localRemovals.delete(attached.id)
      }
      profiles.set(attached.id, profile)
      return attached
    },
    async sendSavedNote(text) {
      const client = readyClient()
      if (settings.account !== 'izumrudov' || !verifiedIdentity?.usernames.includes('izumrudov')) throw invalid('Проверьте аккаунт для отчётов.')
      const self = await openTestDialog(client, verifiedId)
      assertCurrent(client)
      if (self.id !== verifiedId) throw invalid('Не удалось подтвердить Избранное.')
      return confirmDialogSend(self, async () => [await self.sendText(text)], confirmations, () => {})
    },
    sendFirst(dialog, text, photo, attachments, beforeNextGroup) {
      if (attachments) return sendPrepared(dialog, text, attachments.files, attachments.mode, undefined, beforeNextGroup)
      return confirmedSend(dialog, async () => [photo ? await dialog.sendPhoto(photo,text) : await dialog.sendText(text)])
    },
    async archive(chatId, value) {
      if (typeof value !== 'boolean') throw invalid('Выберите доступный диалог.')
      await activeDialog(chatId).setArchived(value)
    },
    async emojiCatalog() {
      const result = await emojiRequest('catalog')
      return { ...result, accountLabel: verifiedIdentity?.label }
    },
    emojiSet: id => emojiRequest('set', id),
    removeEmojiSet: body => emojiRequest('remove', body),
    resolveEmojis: ids => emojiRequest('resolve', ids),
    async emojiMedia(id, rendition) {
      const client = readyClient()
      const file = await accountEmoji.file(id, rendition)
      assertCurrent(client)
      return downloadCurrentFile(client, () => driver?.client === client && phase === 'ready' && file)
    },
    async emojis(query) {
      if (phase !== 'ready' || typeof query !== 'string' || !query.trim() || query.length > 64) throw invalid('Введите слово для поиска эмодзи.')
      const result = await driver.client.invoke({ _: 'searchEmojis', text: query.trim(), input_language_codes: ['ru', 'en'] })
      return { emojis: [...new Set((result.emoji_keywords ?? []).map(entry => entry.emoji))].slice(0,96) }
    },
    async media(chatId, messageId, fileId) {
      if (phase !== 'ready') return
      if (messageId === 'avatar' && chatId === 'self' && verifiedId) {
        const client = driver.client
        return downloadCurrentFile(client, () => driver?.client === client && phase === 'ready' && self && avatarFile(self.avatarId, fileId))
      }
      if (historyGroup && historyGroup.id === chatId) {
        const group = historyGroup
        const file = await group.downloadMedia(messageId, fileId)
        if (group === historyGroup && isReady()) return file
        return
      }
      const target = dialogs.find(item => item.id === chatId)
      const file = await target?.downloadMedia(messageId, fileId)
      if (phase === 'ready' && dialogs.includes(target)) return file
    },
    async send(draft) {
      if (draft.confirmed !== 'yes') {
        throw invalid('Подтвердите отправку тестового сообщения.', 'TEST_CONFIRMATION_REQUIRED')
      }
      const interactive = draft.attachmentMode === 'interactive'
      if (interactive && (!Array.isArray(draft.files) || draft.photo || draft.group || draft.folderIds !== undefined || draft.folderId !== undefined)) {
        throw invalid('Интерактивный ответ доступен только в личном чате.')
      }
      if (draft.group === true || String(draft.chatId).startsWith('-')) {
        const group = historyGroup
        const text = typeof draft.text === 'string' ? draft.text.trim() : ''
        if (!isReady() || !group || draft.group !== true || draft.chatId !== String(group.id)
          || draft.folderId !== undefined || draft.folderIds !== undefined || draft.files?.length || draft.photo
          || !text || text.length > 4096) throw invalid('Выберите доступную группу и введите текст.')
        return confirmDialogSend(group, async () => [await group.sendText(text)], confirmations, () => {})
      }
      if (phase !== 'ready' || !dialogs.length) throw invalid('Сначала подключите тестовый диалог.')
      const folderSelection = draft.folderIds === undefined ? draft.folderId : draft.folderIds
      const target = folderSelection !== undefined || settings.inboxPeer || settings.emptyInbox ? dialogs.find(item => String(item.id) === draft.chatId) : dialogs[0]
      if (!target) throw invalid('Выберите подключённый чат перед отправкой.', 'TEST_CHAT_INVALID')
      if (folderSelection !== undefined) {
        const client = readyClient()
        const chat = await client.invoke({ _: 'getChat', chat_id: target.id })
        assertCurrent(client)
        if (!stageFolders?.validate(chat, folderSelection, draft.folderSlot ?? draft.folderLabel)) {
          return { ...this.snapshot(), skippedFolderRecipient: true }
        }
      }
      const text = typeof draft.text === 'string' ? draft.text.trim() : ''
      if (draft.files !== undefined) {
        const mode = draft.attachmentMode === undefined ? 'grouped' : draft.attachmentMode
        validateAttachmentDraft(draft.files, interactive ? 'grouped' : mode, text)
        if (interactive) {
          const issue = sectionIssue(readDraft(text).text, draft.files.every(file => /^data:image\/(jpeg|png);base64,/.test(file?.data)))
          if (issue) throw invalid(issue)
          const upload = draft.files.length ? await saveAttachments(driver.uploads, draft.files) : undefined
          try {
            return await confirmedSend(target, () => target.sendInteractive(upload?.files ?? [], text, draft.replyToId, self.premium))
          } finally { await upload?.discard() }
        }
        if (!draft.files.length) return confirmedSend(target, async () => [await target.sendText(text, draft.replyToId)])
        const upload = await saveAttachments(driver.uploads, draft.files)
        try { return await sendPrepared(target, text, upload.files, mode, draft.replyToId) }
        finally { await upload.discard() }
      }
      if (typeof draft.photo !== 'string' || !draft.photo) {
        return confirmedSend(target, async () => [await target.sendText(text, draft.replyToId)])
      }

      const path = await savePhoto(driver.uploads, draft.photo)
      try {
        if (!dialogs.includes(target)) throw invalid('Тестовый диалог был отключён.')
        await confirmedSend(target, async () => [await target.sendPhoto(path, text, draft.replyToId)])
      } finally { await unlink(path).catch(() => {}) }
    },
    async close() {
      await Promise.all([close(), starting])
    },
  }
}
