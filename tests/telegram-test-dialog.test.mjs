import assert from 'node:assert/strict'
import test from 'node:test'
import { openTestDialog } from '../server/telegram/conversation.mjs'

const operator = {
  _: 'user', id: 110, usernames: { _: 'usernames', active_usernames: ['crm_operator'] },
  type: { _: 'userTypeRegular' },
}

function message(chatId, id, text, sendingState = null) {
  return {
    _: 'message', chat_id: chatId, id, date: Math.floor(Date.now() / 1000), is_outgoing: true,
    content: { _: 'messageText', text: { _: 'formattedText', text, entities: [] } },
    sending_state: sendingState,
  }
}

test('wrong Telegram account cannot open a test conversation', async () => {
  const requests = []
  const client = { invoke: async request => { requests.push(request._); return operator } }

  await assert.rejects(openTestDialog(client, 'different_operator'), { code: 'UNEXPECTED_ACCOUNT' })
  assert.deepEqual(requests, ['getMe'])
})

test('the chat list reflects pins changed in Telegram without writing chat pins', async () => {
  const main = { _: 'chatListMain' }
  const archive = { _: 'chatListArchive' }
  const pos = (list, order, pinned) => ({ list, order, is_pinned: pinned })
  const requests = []
  const client = { async invoke(req) {
    if (req._ === 'getMe') return operator
    if (req._ === 'createPrivateChat') return { id: 110, type: { _: 'chatTypePrivate', user_id: 110 }, positions: [pos(main, '9223372036854775805', true)] }
    requests.push(req)
    return {}
  } }
  const dialog = await openTestDialog(client, 'crm_operator')
  assert.equal(dialog.snapshot().pinOrder, '9223372036854775805')
  dialog.update({ _: 'updateChatPosition', chat_id: 110, position: pos(main, '326', false) })
  assert.equal(dialog.snapshot().pinOrder, null)
  await dialog.setArchived(true)
  dialog.update({ _: 'updateChatPosition', chat_id: 110, position: pos(archive, '376', true) })
  dialog.update({ _: 'updateChatLastMessage', chat_id: 999, positions: [] })
  assert.ok(dialog.snapshot().pinOrder)
  dialog.update({ _: 'updateChatLastMessage', chat_id: 110, positions: [pos(archive, '999', true)] })
  assert.equal(dialog.snapshot().pinOrder, '999')
  dialog.update({ _: 'updateChatPosition', chat_id: 110, position: pos(archive, '0', true) })
  assert.equal(dialog.snapshot().pinOrder, null)
  assert.deepEqual(requests.map(request => request._), ['addChatToList'])
})

test('manual send and live updates are scoped to Saved Messages', async () => {
  const sent = []
  const client = {
    async invoke(request) {
      switch (request._) {
        case 'getMe': return operator
        case 'createPrivateChat':
          assert.equal(request.user_id, 110)
          return { _: 'chat', id: 110, type: { _: 'chatTypePrivate', user_id: 110 } }
        case 'sendMessage':
          sent.push(request)
          return message(110, 22, 'Проверка CRM', { _: 'messageSendingStatePending' })
        default: assert.fail(`Unexpected TDLib request ${request._}`)
      }
    },
  }
  const dialog = await openTestDialog(client, 'CRM_OPERATOR')
  await dialog.sendText('Проверка CRM')
  assert.equal(sent.length, 1)
  assert.equal(sent[0].chat_id, 110)
  assert.equal(dialog.snapshot().messages[0].state, 'sending')

  dialog.update({ _: 'updateNewMessage', message: message(220, 10, 'Другой чат') })
  dialog.update({ _: 'updateMessageSendSucceeded', old_message_id: 22, message: message(110, 25, 'Проверка CRM') })
  assert.deepEqual(dialog.snapshot().messages.map(({ id, text, state }) => [id, text, state]), [
    [25, 'Проверка CRM', 'sent'],
  ])
})

test('named links survive a manual send, an album caption and an incoming message update', async () => {
  const calls = []
  const client = { async invoke(req) {
    switch (req._) {
      case 'getMe': return operator
      case 'createPrivateChat': return { id: 110, type: { _: 'chatTypePrivate', user_id: 110 } }
      case 'sendMessage': calls.push(req); return message(110, 30, '')
      case 'sendMessageAlbum': calls.push(req); return { messages: [message(110, 31, ''), message(110, 32, '')] }
      default: assert.fail(req._)
    }
  } }
  const dialog = await openTestDialog(client, 'crm_operator')
  const draft = '💙 [Hello Doc](https://example.org/)'
  await dialog.sendText(draft)
  const text = calls[0].input_message_content.text
  assert.equal(text.text, '💙 Hello Doc')
  assert.deepEqual(text.entities, [{ _: 'textEntity', offset: 3, length: 9, type: { _: 'textEntityTypeTextUrl', url: 'https://example.org/' } }])
  await dialog.sendAttachments([{ path: 'one', photo: true }, { path: 'two', photo: true }], draft)
  assert.deepEqual(calls[1].input_message_contents.map(item => item.caption.entities), [text.entities, []])
  dialog.update({ _: 'updateMessageContent', chat_id: 110, message_id: 30, new_content: { _: 'messagePhoto', photo: { sizes: [] }, caption: text } })
  assert.deepEqual(dialog.snapshot().messages.find(item => item.id === 30).links, [{ offset: 3, length: 9, url: 'https://example.org/' }])
})

test('a contact name must uniquely match a saved person before opening a chat', async () => {
  const user = { id: 80, first_name: 'Имя', last_name: 'Фамилия', is_contact: true, type: { _: 'userTypeRegular' } }
  let ids = [80]
  let opened = 0
  const client = {
    async invoke(request) {
      if (request._ === 'getMe') return operator
      if (request._ === 'searchContacts') return { user_ids: ids, total_count: ids.length }
      if (request._ === 'getUser') return { ...user, id: request.user_id }
      if (request._ === 'createPrivateChat') {
        assert.equal(request.user_id, 80)
        opened++
        return { id: 80, type: { _: 'chatTypePrivate', user_id: 80 } }
      }
      assert.fail(request._)
    },
  }
  const open = () => openTestDialog(client, 'crm_operator', '', 'Имя Фамилия')
  assert.equal((await open()).snapshot().recipient, 'Имя Фамилия')
  ids.push(81)
  await assert.rejects(open(), { code: 'TEST_CHAT_AMBIGUOUS' })
  ids = []
  await assert.rejects(open(), { code: 'TEST_CHAT_NOT_FOUND' })
  assert.equal(opened, 1)
})

test('two chats keep separate history and incoming updates during synchronization', async () => {
  const peerIds = { first_peer: 210, second_peer: 320 }
  const incoming = (chat, id) => ({ ...message(chat, id, 'Ответ'), is_outgoing: false, date: 1000 })
  let dialogs
  const client = {
    async invoke(request) {
      switch (request._) {
        case 'getMe': return operator
        case 'searchPublicChat': {
          const id = peerIds[request.username]
          return { id, type: { _: 'chatTypePrivate', user_id: id } }
        }
        case 'getUser': return { type: { _: 'userTypeRegular' }, usernames: {
          active_usernames: Object.keys(peerIds).filter(key => peerIds[key] === request.user_id),
        } }
        case 'getChat': return { last_read_outbox_message_id: 0 }
        case 'openChat': return { _: 'ok' }
        case 'getChatHistory': {
          if (request.from_message_id) return { messages: [] }
          const chat = request.chat_id
          for (const dialog of dialogs) {
            dialog.update({ _: 'updateNewMessage', message: incoming(chat, 3) })
            dialog.update({ _: 'updateNewMessage', message: incoming(999, 8) })
            dialog.update({ _: 'updateDeleteMessages', chat_id: chat, is_permanent: true, message_ids: [2] })
          }
          return { messages: [incoming(chat, 3), incoming(chat, 2), incoming(chat, 1)] }
        }
        default: assert.fail(request._)
      }
    },
  }
  dialogs = await Promise.all(Object.keys(peerIds).map(peer => openTestDialog(client, 'crm_operator', peer)))
  await Promise.all(dialogs.map(dialog => dialog.loadHistory()))
  for (const dialog of dialogs) dialog.update({ _: 'updateNewMessage', message: incoming(320, 4) })
  assert.deepEqual(dialogs.map(dialog => dialog.snapshot().messages.map(item => item.id)), [[1, 3], [1, 3, 4]])
  assert.equal(dialogs[1].snapshot().messages.at(-1).outgoing, false)
})

test('media belongs to the current message, read receipts to its chat', async () => {
  const downloads = []
  const client = { async invoke(req) {
    if (req._ === 'getMe') return operator
    if (req._ === 'createPrivateChat') return { id: 110, type: { _: 'chatTypePrivate', user_id: 110 }, last_read_outbox_message_id: 41 }
    assert.equal(req._, 'downloadFile')
    downloads.push(req.file_id)
    return { local: { path: 'telegram-cache/example', is_downloading_completed: true } }
  } }
  const dialog = await openTestDialog(client, 'crm_operator')
  const photo = { _: 'messagePhoto', photo: { sizes: [
    { width: 80, height: 60, photo: { id: 7 } }, { width: 800, height: 600, photo: { id: 8 } },
  ] }, caption: { text: 'Подпись' } }
  dialog.update({ _: 'updateNewMessage', message: message(110, 41, 'До подключения') })
  dialog.update({ _: 'updateNewMessage', message: { ...message(110, 42, ''), content: photo } })
  dialog.update({ _: 'updateNewMessage', message: { ...message(110, 43, 'Входящее'), is_outgoing: false } })
  dialog.update({ _: 'updateChatReadOutbox', chat_id: 123, last_read_outbox_message_id: 45 })
  assert.deepEqual(dialog.snapshot().messages.map(item => item.state), ['read', 'sent', 'sent'])
  dialog.update({ _: 'updateChatReadOutbox', chat_id: 110, last_read_outbox_message_id: 44 })
  assert.deepEqual(dialog.snapshot().messages.map(item => item.state), ['read', 'read', 'sent'])
  assert.equal(dialog.snapshot().messages[1].text, 'Подпись')
  assert.equal((await dialog.downloadMedia(42, 8)).media.view, 'image')
  assert.equal(await dialog.downloadMedia(41, 8), undefined)
  assert.equal(await dialog.downloadMedia(42, 7), undefined)
  dialog.update({ _: 'updateMessageContent', chat_id: 110, message_id: 42,
    new_content: { _: 'messageVoiceNote', voice_note: { voice: { id: 9 } } } })
  assert.equal(await dialog.downloadMedia(42, 8), undefined)
  assert.equal((await dialog.downloadMedia(42, 9)).media.view, 'audio')
  dialog.update({ _: 'updateDeleteMessages', chat_id: 110, message_ids: [42], is_permanent: true })
  assert.equal(await dialog.downloadMedia(42, 9), undefined)
  assert.deepEqual(downloads, [8, 9])
})

test('visible incoming messages synchronize with Telegram; background snapshots do not mark messages', async () => {
  const views = []
  const client = { async invoke(q) {
    if (q._ === 'getMe') return operator
    if (q._ === 'createPrivateChat') return { id:110,type:{_:'chatTypePrivate',user_id:110}, unread_count:2,last_read_inbox_message_id:15 }
    assert.equal(q._, 'viewMessages'); views.push(q)
  } }
  const dialog = await openTestDialog(client,'crm_operator')
  dialog.update({_: 'updateNewMessage', message:{...message(110,20,'Incoming'),is_outgoing:false}})
  dialog.update({_: 'updateNewMessage', message:message(110,21,'Outgoing')})
  assert.equal(dialog.snapshot().unreadCount,2)
  assert.equal(views.length,0)
  await assert.rejects(dialog.markViewed(21))
  await dialog.markViewed(20)
  assert.deepEqual(views[0].message_ids,[20])
  assert.equal(views[0].chat_id,110)
  dialog.update({_: 'updateChatReadInbox',chat_id:220,last_read_inbox_message_id:999,unread_count:0})
  assert.equal(dialog.snapshot().unreadCount,2)
  dialog.update({_: 'updateChatReadInbox',chat_id:110,last_read_inbox_message_id:20,unread_count:0})
  assert.equal(dialog.snapshot().unreadCount,0)
  await dialog.markViewed(20)
  assert.equal(views.length,1)
})

test('manual unread and archive updates survive a stale history refresh', async () => {
  let returnChat, requestedChat
  const pending = new Promise(resolve => { requestedChat = resolve })
  const changes = []
  const original = { id: 110, type: { _: 'chatTypePrivate', user_id: 110 },
    unread_count: 0, is_marked_as_unread: true, chat_lists: [] }
  const client = { async invoke(q) {
    if (q._ === 'getMe') return operator
    if (q._ === 'createPrivateChat') return original
    if (q._ === 'openChat') return {}
    if (q._ === 'getChat') { requestedChat(); return new Promise(resolve => { returnChat = resolve }) }
    if (q._ === 'getChatHistory') return { messages: [] }
    assert.equal(q._, 'toggleChatIsMarkedAsUnread')
    changes.push([q.chat_id, q.is_marked_as_unread])
  } }
  const dialog = await openTestDialog(client, 'crm_operator')
  assert.equal(dialog.snapshot().markedAsUnread, true)
  assert.equal(dialog.snapshot().unreadCount, 0)
  const refresh = dialog.loadHistory()
  await pending
  const mark = { _: 'updateChatIsMarkedAsUnread', chat_id: 110, is_marked_as_unread: false }
  dialog.update({ ...mark, chat_id: 220 })
  assert.equal(dialog.snapshot().markedAsUnread, true)
  dialog.update(mark)
  dialog.update({ _: 'updateChatAddedToList', chat_id: 110, chat_list: { _: 'chatListArchive' } })
  returnChat(original)
  await refresh
  assert.equal(dialog.snapshot().archived, true)
  assert.equal(dialog.snapshot().markedAsUnread, false)
  await dialog.setMarkedAsUnread(true)
  await assert.rejects(dialog.setMarkedAsUnread('false'))
  assert.deepEqual(changes, [[110, true]])
  assert.equal(dialog.snapshot().markedAsUnread, true)
})

test('a chat avatar is scoped to the current photo, including changes during a download', async () => {
  const calls = []
  let release
  const client = { async invoke(request) {
    if (request._ === 'getMe') return operator
    if (request._ === 'createPrivateChat') return { id: 110, type: { _: 'chatTypePrivate', user_id: 110 }, photo: { small: { id: 7 } } }
    assert.equal(request._, 'downloadFile')
    calls.push(request.file_id)
    if (request.file_id === 7) await new Promise(resolve => { release = resolve })
    return { local: { path: 'telegram-cache/avatar.jpg', is_downloading_completed: true } }
  } }
  const dialog = await openTestDialog(client, 'crm_operator')
  assert.equal(dialog.snapshot().avatarId, 7)
  assert.equal(await dialog.downloadMedia('avatar', 9), undefined)
  const pending = dialog.downloadMedia('avatar', 7)
  dialog.update({ _: 'updateChatPhoto', chat_id: 110, photo: { small: { id: 8 } } })
  release()
  assert.equal(await pending, undefined)
  dialog.update({ _: 'updateChatPhoto', chat_id: 220, photo: null })
  assert.equal((await dialog.downloadMedia('avatar', 8)).media.mime, 'image/jpeg')
  dialog.update({ _: 'updateChatPhoto', chat_id: 110, photo: null })
  assert.equal(dialog.snapshot().avatarId, 0)
  assert.equal(await dialog.downloadMedia('avatar', 8), undefined)
  assert.deepEqual(calls, [7, 8])
})

test('archive membership follows the Telegram account and external folder updates', async () => {
  const moves=[]
  const client={ async invoke(q) {
    if(q._==='getMe') return operator
    if(q._==='createPrivateChat') return { id:110,type:{_:'chatTypePrivate',user_id:110},chat_lists:[{_:'chatListArchive'}] }
    assert.equal(q._,'addChatToList'); moves.push([q.chat_id,q.chat_list._])
  }}
  const chat=await openTestDialog(client,'crm_operator')
  assert.equal(chat.snapshot().archived,true)
  await chat.setArchived(false)
  assert.equal(chat.snapshot().archived,false)
  await chat.setArchived(true)
  assert.deepEqual(moves,[[110,'chatListMain'],[110,'chatListArchive']])
  chat.update({_: 'updateChatRemovedFromList',chat_id:222,chat_list:{_:'chatListArchive'}})
  assert.equal(chat.snapshot().archived,true)
  chat.update({_: 'updateChatRemovedFromList',chat_id:110,chat_list:{_:'chatListArchive'}})
  assert.equal(chat.snapshot().archived,false)
})

test('send a named document or photo album to the selected chat with a single caption', async()=>{
  const sent=[]
  const client={ async invoke(q){
    if(q._==='getMe') return operator
    if(q._==='createPrivateChat') return {id:110,type:{_:'chatTypePrivate',user_id:110}}
    sent.push(q)
    return q._==='sendMessageAlbum' ? {messages:[message(110,22,''),message(110,23,'')]} : message(110,20,'')
  }}
  const chat=await openTestDialog(client,'crm_operator')
  await chat.sendAttachments([{path:'files/example.pdf',photo:false}],'Документ')
  assert.equal(sent[0].input_message_content.document.document.path,'files/example.pdf')
  await chat.sendAttachments([{path:'one.jpg',photo:true},{path:'two.png',photo:true}],'Фото')
  assert.equal(sent[1].chat_id,110)
  assert.deepEqual(sent[1].input_message_contents.map(item=>[item._,item.caption.text]),[['inputMessagePhoto','Фото'],['inputMessagePhoto','']])
})

test('deletion for everyone checks current TDLib permission before revoking a single message in its chat', async () => {
  const calls = []
  let allowed = true
  let failDelete = false
  const client = { async invoke(request) {
    if (request._ === 'getMe') return operator
    if (request._ === 'createPrivateChat') return { id: 110, type: { _: 'chatTypePrivate', user_id: 110 } }
    calls.push(request)
    if (request._ === 'getMessageProperties') return { can_be_deleted_for_all_users: allowed }
    assert.equal(request._, 'deleteMessages')
    if (failDelete) throw new Error('Telegram unavailable')
    return { _: 'ok' }
  } }
  const dialog = await openTestDialog(client, 'crm_operator')
  dialog.update({ _: 'updateNewMessage', message: message(110, 21, 'Keep') })
  dialog.update({ _: 'updateNewMessage', message: { ...message(110, 22, 'Remove'), is_outgoing: false } })
  dialog.update({ _: 'updateNewMessage', message: message(220, 23, 'Foreign') })

  await assert.rejects(dialog.deleteForAll(23), { code: 'TEST_MESSAGE_UNAVAILABLE' })
  assert.equal(calls.length, 0)
  assert.equal(await dialog.canDeleteForAll(22), true)
  allowed = false
  await assert.rejects(dialog.deleteForAll(22), { code: 'TEST_REVOKE_UNAVAILABLE' })
  assert.ok(calls.every(req => req._ === 'getMessageProperties'))
  allowed = true
  failDelete = true
  await assert.rejects(dialog.deleteForAll(22), /unavailable/)
  assert.deepEqual(dialog.snapshot().messages.map(item => item.id), [21, 22])
  failDelete = false
  await dialog.deleteForAll(22)
  assert.deepEqual(calls.slice(-2), [
    { _: 'getMessageProperties', chat_id: 110, message_id: 22 },
    { _: 'deleteMessages', chat_id: 110, message_ids: [22], revoke: true },
  ])
  assert.deepEqual(dialog.snapshot().messages.map(item => item.id), [21])
  await assert.rejects(dialog.deleteForAll(22), { code: 'TEST_MESSAGE_UNAVAILABLE' })
})

test('message menu uses TDLib permissions, actual read time and both deletion scopes', async () => {
  let privateRead = false
  let pinAllowed = true
  const calls = []
  const client = { async invoke(q) {
    calls.push(q)
    switch (q._) {
      case 'getMe': return operator
      case 'createPrivateChat': return { id: 110, type: { _: 'chatTypePrivate', user_id: 110 } }
      case 'getMessageProperties': return { can_be_pinned: pinAllowed, can_be_replied: true, can_be_edited: true,
        can_be_saved: true, can_get_read_date: true, can_be_deleted_only_for_self: true, can_be_deleted_for_all_users: false }
      case 'getMessageReadDate': return privateRead ? { _: 'messageReadDateUserPrivacyRestricted' } : { _: 'messageReadDateRead', read_date: 1770000000 }
      case 'getMessage': return { ...message(110, 31, 'Текст'), is_pinned: dialog.snapshot().messages[0].pinned }
      case 'pinChatMessage': case 'unpinChatMessage': case 'deleteMessages': return { _: 'ok' }
      default: assert.fail(q._)
    }
  } }
  const dialog = await openTestDialog(client, 'crm_operator')
  dialog.update({ _: 'updateNewMessage', message: message(110, 31, 'Текст') })
  const p = await dialog.messageOptions(31)
  assert.deepEqual([p.reply, p.edit, p.copy, p.forward, p.deleteSelf, p.deleteAll, p.readAt], [true,true,true,false,true,false,1770000000])
  privateRead = true
  assert.equal((await dialog.messageOptions(31)).readAt, undefined)
  await dialog.pinMessage(31, true, true)
  assert.deepEqual(calls.at(-1), { _: 'pinChatMessage', chat_id: 110, message_id: 31, disable_notification: true, only_for_self: false })
  dialog.update({ _: 'updateMessageContent', chat_id: 110, message_id: 31, new_content: message(110,31,'Изменено в Telegram').content })
  assert.equal(dialog.snapshot().messages[0].pinned, true)
  await dialog.pinMessage(31, false, false)
  assert.deepEqual(calls.at(-1), { _: 'unpinChatMessage', chat_id: 110, message_id: 31 })
  dialog.update({ _: 'updateMessageIsPinned', chat_id: 110, message_id: 31, is_pinned: true })
  assert.equal(dialog.snapshot().messages[0].pinned, true)
  pinAllowed = false
  await assert.rejects(dialog.pinMessage(31, false, false), { code: 'TEST_MESSAGE_PERMISSION' })
  await assert.rejects(dialog.deleteMessage(31, 'all'), { code: 'TEST_REVOKE_UNAVAILABLE' })
  await dialog.deleteMessage(31, 'self')
  assert.deepEqual(calls.at(-1), { _: 'deleteMessages', chat_id: 110, message_ids: [31], revoke: false })
  assert.deepEqual(dialog.snapshot().messages, [])
})

test('quick replies can copy saved incoming text and captionless media', async () => {
  const client = { async invoke(request) {
    if (request._ === 'getMe') return operator
    if (request._ === 'createPrivateChat') return { id: 110, type: { _: 'chatTypePrivate', user_id: 110 } }
    if (request._ === 'getMessageProperties') return { can_be_saved: request.message_id !== 3 }
    assert.fail(request._)
  } }
  const dialog = await openTestDialog(client, 'crm_operator')
  const text = message(110, 1, 'Текст')
  const photo = { _: 'messagePhoto', photo: { sizes: [{ photo: { id: 101 }, width: 300, height: 200 }] } }
  for (const [id, content, outgoing, allowed] of [
    [1, text.content, false, true], [2, photo, false, true], [3, photo, false, false],
    [4, text.content, true, false], [5, { _: 'messageChatChangeTitle' }, false, false],
  ]) {
    dialog.update({ _: 'updateNewMessage', message: { ...text, id, content, is_outgoing: outgoing } })
    assert.equal((await dialog.messageOptions(id)).quickReply, allowed)
  }
})

test('message pins in a private dialog reconcile with Telegram and preserve the requested scope', async () => {
  const chatId = 210
  const id = 1048576
  const stored = { ...message(chatId, id, 'Тест'), is_pinned: false }
  let outcome = 'ok'
  const writes = []
  const client = { async invoke(q) {
    switch (q._) {
      case 'getMe': return operator
      case 'searchPublicChat': return { id: chatId, type: { _: 'chatTypePrivate', user_id: chatId } }
      case 'getUser': return { ...operator, id: chatId, usernames: { active_usernames: ['test_peer'] } }
      case 'getMessage': return { ...stored }
      case 'getMessageProperties': return { can_be_pinned: true }
      case 'pinChatMessage':
      case 'unpinChatMessage':
        writes.push(q)
        if (outcome === 'alreadyPinned') stored.is_pinned = true
        if (outcome === 'alreadyPinned' || outcome === 'conflict') throw Object.assign(new Error('CHAT_NOT_MODIFIED'), { code: 400 })
        if (outcome !== 'ok') throw Object.assign(new Error(outcome), { code: 400 })
        stored.is_pinned = q._ === 'pinChatMessage'
        return { _: 'ok' }
      default: assert.fail(q._)
    }
  } }
  const dialog = await openTestDialog(client, 'crm_operator', 'test_peer')
  dialog.update({ _: 'updateNewMessage', message: { ...stored } })
  const isPinned = () => dialog.snapshot().messages[0].pinned
  await dialog.pinMessage(id, true, true)
  assert.deepEqual(writes[0], { _: 'pinChatMessage', chat_id: chatId, message_id: id, disable_notification: true, only_for_self: true })
  assert.equal(isPinned(), true)
  await assert.rejects(dialog.pinMessage(id, false, true), { code: 'TEST_INPUT' })
  assert.equal(writes.length, 1)
  await dialog.pinMessage(id, true, false)
  assert.equal(writes[1].only_for_self, false)
  stored.is_pinned = false // Unpinned on another device before the CRM gets the update.
  await dialog.pinMessage(id, false, false)
  assert.equal(writes.length, 2)
  assert.equal(isPinned(), false)
  outcome = 'alreadyPinned'
  await dialog.pinMessage(id, true, false)
  assert.equal(writes[2].only_for_self, false)
  assert.equal(isPinned(), true)
  outcome = 'ok'
  await dialog.pinMessage(id, false, false)
  assert.deepEqual(writes[3], { _: 'unpinChatMessage', chat_id: chatId, message_id: id })
  outcome = 'conflict'
  await assert.rejects(dialog.pinMessage(id, true, true), /Закрепление изменилось/)
  for (const reason of ['PIN_RESTRICTED', "Can't update pinned message"]) {
    outcome = reason
    await assert.rejects(dialog.pinMessage(id, true, true), /Telegram не разрешает закреплять/)
  }
  assert.equal(isPinned(), false)
})

test('the pinned bar loads older pins by filter, serves their media and opens the original without reading the chat', async () => {
  const id = 110
  const photo = { ...message(id, 20, ''), is_pinned: true, content: { _: 'messagePhoto', caption: { text: 'Кадр' },
    photo: { sizes: [{ width: 640, height: 480, photo: { id: 71 } }] } } }
  const newer = { ...message(id, 800, 'План'), is_pinned: true }
  let withPhoto = true
  const pages = []
  const client = { async invoke(q) {
    switch (q._) {
      case 'getMe': return operator
      case 'createPrivateChat': return { id, type: { _: 'chatTypePrivate', user_id: id } }
      case 'searchChatMessages':
        assert.equal(q.chat_id, id)
        assert.deepEqual(q.filter, { _: 'searchMessagesFilterPinned' })
        pages.push(q.from_message_id)
        return !q.from_message_id
          ? { messages: [newer], next_from_message_id: 20 }
          : { messages: [...(withPhoto ? [photo] : []), { ...photo, chat_id: 999 }], next_from_message_id: 0 }
      case 'getChatHistory':
        assert.equal(q.chat_id, id)
        assert.equal(q.from_message_id, photo.id)
        return { messages: [message(id, 21, 'После'), { ...photo, chat_id: 999 }, message(id, 19, 'До')] }
      case 'downloadFile':
        assert.equal(q.file_id, 71)
        return { local: { is_downloading_completed: true, path: 'fixture.jpg' } }
      case 'getMessage': return photo
      case 'getMessageProperties': return { can_be_pinned: true }
      case 'unpinChatMessage':
        assert.equal(q.message_id, photo.id)
        withPhoto = false
        return { _: 'ok' }
      default: assert.fail(q._)
    }
  } }
  const dialog = await openTestDialog(client, 'crm_operator')
  for (let n = 1000; n < 1030; n++) dialog.update({ _: 'updateNewMessage', message: message(id, n, 'Недавнее') })
  const [first, second] = await Promise.all([dialog.pinnedMessages(), dialog.pinnedMessages()])
  assert.deepEqual(first.map(item => item.id), [20, 800])
  assert.deepEqual(second, first)
  assert.deepEqual(pages, [0, 20])
  assert.equal((await dialog.downloadMedia(20, 71)).path, 'fixture.jpg')
  assert.equal(await dialog.downloadMedia(800, 71), undefined)
  await assert.rejects(dialog.pinnedMessages(999), { code: 'TEST_MESSAGE_UNAVAILABLE' })
  assert.deepEqual((await dialog.pinnedMessages(20)).map(item => item.id), [19, 20, 21])
  assert.equal(dialog.snapshot().messages.length, 30)
  assert.equal(dialog.snapshot().messages[0].id, 1000)
  await dialog.pinMessage(20, false, false)
  assert.deepEqual((await dialog.pinnedMessages()).map(item => item.id), [800])
  await assert.rejects(dialog.pinnedMessages(20), { code: 'TEST_MESSAGE_UNAVAILABLE' })
})

test('a late pinned search cannot resurrect a pin removed on another device', async () => {
  let finish
  let searches = 0
  const old = { ...message(110, 18, 'Старый закреп'), is_pinned: true }
  const client = { async invoke(q) {
    if (q._ === 'getMe') return operator
    if (q._ === 'createPrivateChat') return { id: 110, type: { _: 'chatTypePrivate', user_id: 110 } }
    assert.equal(q._, 'searchChatMessages')
    if (++searches === 1) return new Promise(resolve => { finish = resolve })
    return { messages: [], next_from_message_id: 0 }
  } }
  const dialog = await openTestDialog(client, 'crm_operator')
  const before = dialog.pinnedMessages()
  dialog.update({ _: 'updateMessageIsPinned', chat_id: 110, message_id: old.id, is_pinned: false })
  assert.deepEqual(await dialog.pinnedMessages(), [])
  finish({ messages: [old], next_from_message_id: 0 })
  assert.deepEqual(await before, [])
  assert.equal(searches, 2)
})

test('opening an old pin during a Telegram edit or deletion refreshes the surrounding messages', async () => {
  const chatId = 110
  const original = { ...message(chatId, 40, 'Первая версия'), is_pinned: true }
  const edited = { ...message(chatId, 40, 'Обновлено'), is_pinned: true }
  const removed = message(chatId, 39, 'Удалено')
  let version = original
  let entered, release
  const started = new Promise(resolve => { entered = resolve })
  let historyCalls = 0
  const client = { async invoke(q) {
    if (q._ === 'getMe') return operator
    if (q._ === 'createPrivateChat') return { id: chatId, type: { _: 'chatTypePrivate', user_id: chatId } }
    if (q._ === 'searchChatMessages') return { messages: [version], next_from_message_id: 0 }
    assert.equal(q._, 'getChatHistory')
    if (++historyCalls === 1) {
      entered()
      return new Promise(resolve => { release = resolve })
    }
    return { messages: [edited] }
  } }
  const dialog = await openTestDialog(client, 'crm_operator')
  const around = dialog.pinnedMessages(40)
  await started
  version = edited
  dialog.update({ _: 'updateMessageContent', chat_id: chatId, message_id: 40, new_content: edited.content })
  dialog.update({ _: 'updateDeleteMessages', chat_id: chatId, is_permanent: true, message_ids: [39] })
  release({ messages: [original, removed] })
  assert.deepEqual((await around).map(item => [item.id, item.text]), [[40, 'Обновлено']])
  assert.equal(historyCalls, 2)
})

test('reply targets are checked in the source chat for text, single files and albums', async () => {
  let allowed = true
  const calls = []
  const client = { async invoke(q) {
    switch (q._) {
      case 'getMe': return operator
      case 'createPrivateChat': return { id:110, type:{ _: 'chatTypePrivate', user_id:110 } }
      case 'getMessageProperties': return { can_be_replied: allowed }
      case 'sendMessage': case 'sendMessageAlbum': {
        calls.push(q)
        const sent = { ...message(110,50 + calls.length,'Ответ'), reply_to:{ _: 'messageReplyToMessage', chat_id:110, message_id:q.reply_to.message_id } }
        return q._ === 'sendMessageAlbum' ? { messages:[sent] } : sent
      }
      default: assert.fail(q._)
    }
  } }
  const dialog = await openTestDialog(client, 'crm_operator')
  dialog.update({ _: 'updateNewMessage', message:message(110,30,'Вопрос') })
  await dialog.sendText('Ответ', 30)
  await dialog.sendAttachments([{ path:'one',photo:true }], '', 30)
  await dialog.sendAttachments([{ path:'one',photo:true },{ path:'two',photo:true }], 'Ответ', 30)
  assert.deepEqual(calls.map(q=>q.reply_to), Array(3).fill({ _: 'inputMessageReplyToMessage', message_id:30 }))
  assert.equal(dialog.snapshot().messages.at(-1).replyToId,30)
  allowed = false
  await assert.rejects(dialog.sendText('Ответ',30), { code:'TEST_MESSAGE_PERMISSION' })
  await assert.rejects(dialog.sendText('Ответ',99), { code:'TEST_MESSAGE_UNAVAILABLE' })
  assert.equal(calls.length,3)
})

test('edit preserves eligible text entities and caption placement, and detects a stale original', async () => {
  let raw = message(110,12,'Ссылка')
  const entity = { type:{ _:'textEntityTypeTextUrl', url:'https://example.org' }, offset:0, length:6 }
  raw.content.text.entities = [entity]
  let edit
  const client = { async invoke(q) {
    switch (q._) {
      case 'getMe': return operator
      case 'createPrivateChat': return { id:110,type:{ _:'chatTypePrivate',user_id:110 } }
      case 'getMessageProperties': return { can_be_edited:true }
      case 'getMessage': return raw
      case 'editMessageText': case 'editMessageCaption':
        edit = q
        raw = { ...raw, content:q.caption ? { ...raw.content, caption:q.caption } : { ...raw.content,text:q.input_message_content.text } }
        return raw
      default: assert.fail(q._)
    }
  } }
  const dialog = await openTestDialog(client,'crm_operator')
  dialog.update({ _:'updateNewMessage',message:raw })
  await dialog.editMessage(12,'👉 Ссылка','Ссылка')
  assert.equal(edit._,'editMessageText')
  assert.deepEqual(edit.input_message_content.text.entities,[{ ...entity,offset:3 }])
  assert.equal(dialog.snapshot().messages[0].text,'👉 Ссылка')
  const originalDraft = '👉 [Ссылка](https://example.org/)'
  await dialog.editMessage(12, '👉 [Ссылка](https://example.net/)', '👉 Ссылка', originalDraft)
  assert.equal(edit.input_message_content.text.text, '👉 Ссылка')
  assert.deepEqual(dialog.snapshot().messages[0].links, [{ offset: 3, length: 6, url: 'https://example.net/' }])
  await assert.rejects(dialog.editMessage(12, '👉 Ссылка', '👉 Ссылка', originalDraft), { code: 'TEST_MESSAGE_UNAVAILABLE' })
  await dialog.editMessage(12, '👉 Ссылка', '👉 Ссылка', '👉 [Ссылка](https://example.net/)')
  assert.deepEqual(edit.input_message_content.text.entities, [])
  raw.content.text.entities = [{ offset: 0, length: 5, type: { _: 'textEntityTypeBold' } }]
  await dialog.editMessage(12, originalDraft, '👉 Ссылка', '👉 Ссылка')
  assert.deepEqual(edit.input_message_content.text.entities.map(e => [e.type._, e.offset, e.length]), [
    ['textEntityTypeBold', 0, 3], ['textEntityTypeTextUrl', 3, 6], ['textEntityTypeBold', 3, 2],
  ])
  await assert.rejects(dialog.editMessage(12,'Другой вариант','Ссылка'), { code:'TEST_MESSAGE_UNAVAILABLE' })
  raw = { ...message(110,13,''), content:{ _:'messagePhoto',caption:{ text:'Подпись',entities:[] }, show_caption_above_media:true } }
  dialog.update({ _:'updateNewMessage',message:raw })
  await dialog.editMessage(13,'','Подпись')
  assert.equal(edit._,'editMessageCaption')
  assert.equal(edit.show_caption_above_media,true)
  assert.equal(edit.caption.text,'')
  raw = { ...message(110,14,'Чужое'), is_outgoing:false }
  dialog.update({ _:'updateNewMessage',message:raw })
  await assert.rejects(dialog.editMessage(14,'Новый текст','Чужое'), { code:'TEST_MESSAGE_PERMISSION' })
})
