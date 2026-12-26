import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { openJobs } from '../server/telegram/jobs.mjs'
import { createTestSession } from '../server/telegram/session.mjs'

function person(id, name, handle, contact = true) {
  return { id, first_name: name, is_contact: contact, type: { _: 'userTypeRegular' },
    usernames: { active_usernames: handle ? [handle] : [] } }
}

async function connect(saved = () => [], dialogStore, options = {}, wrapInvoke, uploads) {
  const me = { ...person(101, 'Оператор', 'operator'), profile_photo: { small: { id: 42 } }, status: { _: 'userStatusRecently' } }
  const people = [person(201,'Аня','anna'), person(202,'Аня',''), person(203,'Павел','pavel',false),
    { ...person(204,'Аня Бот','not_a_person'), type:{_:'userTypeBot'} }]
  const client = new EventEmitter(), calls = []
  client.isClosed = () => false
  client.close = async () => {}
  client.invoke = async req => {
    calls.push(req)
    switch (req._) {
      case 'getAuthorizationState': return { _: 'authorizationStateReady' }
      case 'getMe': return me
      case 'getUser': return people.find(user => user.id === req.user_id) ?? me
      case 'searchContacts': {
        const term = req.query.toLowerCase()
        const ids = [...people,me].filter(p=>p.is_contact && (p.first_name.toLowerCase().includes(term) || p.usernames.active_usernames.some(name=>name.includes(term)))).map(p=>p.id)
        return { total_count: ids.length, user_ids: ids }
      }
      case 'searchPublicChat':
        if (req.username === 'channel') return { id:-44, type:{_:'chatTypeSupergroup'} }
        if (req.username !== 'pavel') throw Object.assign(new Error('USERNAME_NOT_OCCUPIED'),{code:400})
        return {id:203,type:{_:'chatTypePrivate',user_id:203}}
      case 'createPrivateChat': return {id:req.user_id,title:'',type:{_:'chatTypePrivate',user_id:req.user_id}}
      case 'openChat': return {}
      case 'getChat': return { id:req.chat_id,chat_lists:[] }
      case 'getChatHistory': return { messages:[] }
      case 'downloadFile': return { local:{is_downloading_completed:true,path:'/test/avatar.jpg'} }
      case 'sendMessage': return { id:10,date:Math.floor(Date.now()/1000),is_outgoing:true,chat_id:req.chat_id,
        content:{_:'messageText',text:req.input_message_content.text} }
      default: assert.fail('Unexpected TDLib call '+req._)
    }
  }
  if (wrapInvoke) client.invoke = wrapInvoke(client.invoke)
  const session = createTestSession({ready:true,account:'operator',accountId:101,emptyInbox:true,...options}, saved, undefined, undefined, undefined, async()=>({client, uploads}), dialogStore)
  await session.connect()
  assert.equal(session.isReady(),true)
  return {client,me,calls,session}
}


test('only the verified owner sees the configured Telegram group, outside contacts and campaigns', async t => {
  const id = -1000000000037
  const historyGroup = '101,' + id + ',2026-06-16T00:00:00+05:00'
  const since = Date.parse('2026-06-16T00:00:00+05:00') / 1000
  const message = (i, date) => ({ chat_id: id, id: i, date, sender_id: { user_id: 201 },
    content: { _: 'messageText', text: { text: String(i) } } })
  const wrap = invoke => async req => {
    if (req._ === 'createSupergroupChat') {
      assert.equal(req.supergroup_id, 37)
      assert.equal(req.force, false)
      return { id, title: 'Группа', type: { _: 'chatTypeSupergroup', is_channel: false }, last_message: message(3, since + 2) }
    }
    if (req._ === 'getChatHistory') {
      assert.equal(req.chat_id, id)
      return { messages: req.from_message_id ? [message(2, since), message(1, since - 1)] : [message(3, since + 2)] }
    }
    return invoke(req)
  }
  const { client, session, calls } = await connect(undefined, undefined, { historyGroup }, wrap)
  t.after(() => session.close())
  assert.equal(session.snapshot().historyGroup.title, 'Группа')
  assert.equal(session.connectedDialogs().length, 0)
  assert.deepEqual(session.snapshot().dialogs, [])
  const chatId = String(id)
  const first = await session.groupHistory(chatId)
  assert.equal(first.more, true)
  assert.equal(first.messages[0].sender, 'Аня')
  const last = await session.groupHistory(chatId, 3)
  assert.equal(last.more, false)
  assert.deepEqual(last.messages.map(m => m.id), [2])
  client.emit('update', { _: 'updateNewMessage', message: message(4, since + 3) })
  client.emit('update', { _: 'updateDeleteMessages', is_permanent: true, chat_id: id, message_ids: [3] })
  assert.deepEqual((await session.groupHistory(chatId)).messages.map(m => m.id), [2, 4])
  await assert.rejects(session.groupHistory('-2'))
  await assert.rejects(session.send({ chatId, text: 'test', confirmed: 'yes' }))
  await assert.rejects(session.send({ group: true, chatId, text: 'test', confirmed: 'yes', folderIds: [1] }))
  assert(!calls.some(req => req._ === 'sendMessage'))
  const other = await connect(undefined, undefined, { historyGroup: historyGroup.replace('101,', '103,') }, wrap)
  t.after(() => other.session.close())
  assert.equal(other.session.snapshot().historyGroup, undefined)
  await assert.rejects(other.session.groupHistory(chatId))
})

test('hiding a selected group affects only its CRM account and persists across reconnects', async t => {
  const id = -1000000000037
  const account = 'izumrudov'
  const jobs = openJobs(':memory:', account, () => {})
  t.after(() => jobs.close())
  const store = {
    removedIds: () => jobs.removedDialogIds(account),
    forget: chatId => jobs.forgetDialog(account, chatId),
  }
  const open = () => connect(undefined, store, { account, historyGroup: '101,' + id + ',2026-06-16' },
    invoke => req => req._ === 'createSupergroupChat'
      ? { id, title: 'Группа', type: { _: 'chatTypeSupergroup', is_channel: false } }
      : invoke(req))
  const { session, calls, client } = await open()
  t.after(() => session.close())
  const hide = { chatId: String(id), selection: true, scope: 'crm', confirmed: 'yes' }
  assert.equal(session.snapshot().historyGroup.id, hide.chatId)
  const before = calls.length
  for (const change of [{ confirmed: false }, { scope: 'self' }, { scope: 'all' }, { chatId: '-123' }]) {
    await assert.rejects(session.deleteChat({ ...hide, ...change }))
  }
  assert.equal(jobs.removedDialogIds(account).size, 0)
  await session.deleteChat(hide)
  assert.equal(session.snapshot().historyGroup, undefined)
  await assert.rejects(session.groupHistory(hide.chatId))
  client.emit('update', { _: 'updateChatLastMessage', chat_id: id, last_message: { id: 42 },
    positions: [{ list: { _: 'chatListMain' }, order: '42' }] })
  assert.equal(calls.length, before)
  assert.deepEqual([...jobs.removedDialogIds(account)], [id])
  assert.equal(jobs.removedDialogIds('other').size, 0)
  await session.close()
  const again = await open()
  t.after(() => again.session.close())
  assert.equal(again.session.snapshot().historyGroup, undefined)
  assert(!again.calls.some(req => req._ === 'createSupergroupChat'))
})

test('each account tracks its own confirmed contacts from the last week, including a long outgoing series', async t => {
  const now = Math.floor(Date.now() / 1000)
  const first = now - 4 * 86400
  const msg = (id, date, outgoing = true) => ({ id, chat_id: 201, date, is_outgoing: outgoing,
    sender_id: { _: 'messageSenderUser', user_id: outgoing ? 101 : 201 }, content: { _: 'messageText', text: { text: 'test' } } })
  const history = Array.from({ length: 36 }, (_, index) => msg(36 - index, first + 35 - index))
  const open = async (name, items) => {
    const result = await connect(() => [{ chatId: 201, direct: true }], {}, { account: name }, invoke => async req => {
      if (req._ === 'getChatHistory') return { messages: items.filter(m => !req.from_message_id || m.id <= req.from_message_id).slice(0, req.limit) }
      return invoke(req)
    })
    t.after(() => result.session.close())
    return result
  }
  const { session, client, calls } = await open('izumrudov', history)
  const contact = () => session.snapshot().dialogs[0].followUp
  assert.equal(session.snapshot().dialogs[0].messages.length, 30)
  assert.deepEqual(contact(), { first, last: first + 35 })
  const emit = message => client.emit('update', { _: 'updateNewMessage', message })
  client.emit('update', { _: 'updateChatReadOutbox', chat_id: 201, last_read_outbox_message_id: 36 })
  emit({ ...msg(37, now, false), content: { _: 'messagePinMessage' } })
  emit({ ...msg(38, now), sending_state: { _: 'messageSendingStateFailed' } })
  emit({ ...msg(39, now), sending_state: { _: 'messageSendingStatePending' } })
  assert.deepEqual(contact(), { first, last: first + 35 })
  client.emit('update', { _: 'updateMessageSendSucceeded', old_message_id: 39, message: msg(40, now) })
  assert.deepEqual(contact(), { first, last: now })
  emit({ ...msg(41, now, false), content: { _: 'messageSticker', sticker: {} } })
  assert.equal(contact(), 'closed')
  emit(msg(42, now))
  assert.deepEqual(contact(), { first: now, last: now, replyId: 41 })
  emit(msg(40, now, false))
  assert.deepEqual(contact(), { first: now, last: now, replyId: 41 })
  emit(msg(43, now, false))
  assert.equal(contact(), 'closed')
  assert.ok(calls.every(r => !['sendMessage', 'viewMessages'].includes(r._)))
  const other = await open('operator', history)
  assert.deepEqual(other.session.snapshot().dialogs[0].followUp, { first, last: first + 35 })
  assert.equal(contact(), 'closed')
  const old = await open('izumrudov', [msg(1, now - 8 * 86400)])
  assert.equal(old.session.snapshot().dialogs[0].followUp, undefined)
  // Telegram history arrives newest first. The reply just outside the list starts a new cycle.
  const restarted = await open('operator', [...history, msg(0, first - 50, false), msg(-1, first - 100)]
    .map(m => ({ ...m, id: m.id + 10 })))
  assert.deepEqual(restarted.session.snapshot().dialogs[0].followUp, { first, last: first + 35, replyId: 10 })
  const example = await open('operator', [msg(4, first + 12), msg(3, first), msg(2, first - 2 * 86400, false), msg(1, first - 2 * 86400 - 300)])
  assert.deepEqual(example.session.snapshot().dialogs[0].followUp, { first, last: first + 12, replyId: 2 })
})

test('Telegram contact changes update the existing dialog name, handle and contact flag', async t => {
  const { session, client, calls } = await connect(() => [{ chatId: 203, direct: true }])
  t.after(() => session.close())
  const peer = () => session.snapshot().dialogs.find(chat => chat.id === '203')
  assert.equal(peer().isContact, false)
  const before = calls.length
  const update = user => client.emit('update', { _: 'updateUser', user })
  update({ ...person(203, 'Павел', 'new_handle'), last_name: 'Казань' })
  assert.deepEqual([peer().title, peer().recipient, peer().username, peer().isContact],
    ['Павел Казань', 'Павел Казань', 'new_handle', true])
  client.emit('update', { _: 'updateChatTitle', chat_id: 203, title: 'Паша' })
  client.emit('update', { _: 'updateChatTitle', chat_id: 201, title: 'Другой контакт' })
  update(person(201, 'Чужое имя', 'anna'))
  assert.equal(peer().recipient, 'Паша')
  update(person(203, 'Павел', '', false))
  assert.deepEqual([peer().recipient, peer().username, peer().isContact], ['Павел', '', false])
  assert.equal(calls.length, before)
})

test('separate Telegram accounts keep independent names for the same peer and notify on renames', async t => {
  const changes = []
  const saved = () => [{ chatId: 203, direct: true }]
  const a = await connect(saved, { identityChanged: () => changes.push('a') })
  const b = await connect(saved, { identityChanged: () => changes.push('b') }, { account: 'second', accountId: 990 },
    invoke => req => req._ === 'getMe' ? person(990, 'Второй', 'second') : invoke(req))
  t.after(async () => { await Promise.all([a.session.close(), b.session.close()]) })
  const title = account => account.session.snapshot().dialogs.find(chat => chat.id === '203').recipient
  a.client.emit('update', { _: 'updateUser', user: person(203, 'Новое публичное имя', '', false) })
  b.client.emit('update', { _: 'updateUser', user: person(203, 'Мой контакт', 'pavel') })
  b.client.emit('update', { _: 'updateChatTitle', chat_id: 203, title: 'Паша из Казани' })
  b.client.emit('update', { _: 'updateUser', user: { ...person(203, 'Мой контакт', 'new_handle'), profile_photo: null } })
  assert.equal(title(a), 'Новое публичное имя')
  assert.equal(title(b), 'Паша из Казани')
  a.client.emit('update', { _: 'updateUser', user: person(101, 'Новое имя оператора', 'renamed') })
  assert.equal(a.session.ownProfile().name, 'Новое имя оператора')
  assert.equal(b.session.ownProfile().name, 'Второй')
  assert.ok(changes.includes('a') && changes.includes('b'))
})

test('sender badges follow Telegram send failures and trusted service updates for that account only', async t => {
  let time = 50_000
  const db = openJobs(':memory:', 'operator', () => assert.fail('no live transport'), () => time)
  db.addAccount('another')
  let failure
  const { session, client } = await connect(() => [{ chatId: 201, direct: true }],
    { accountNotice: notice => db.recordAccountNotice('operator', notice) }, {}, invoke => req => {
      if (req._ === 'sendMessage') throw failure
      return invoke(req)
    })
  t.after(async () => { await session.close(); await db.close() })
  const badges = () => db.summary().accounts.map(account => account.notice)
  const failSend = async message => {
    failure = new Error(message)
    await assert.rejects(session.sendFirst(session.activeDialog('201'), 'test'), failure)
  }
  const notify = (type, text) => client.emit('update', { _: 'updateServiceNotification', type,
    content: { _: 'messageText', text: { text } } })
  const receive = (chat, sender, text, extra) => client.emit('update', { _: 'updateNewMessage', message: {
    id: 42, chat_id: chat, sender_id: { _: 'messageSenderUser', user_id: sender },
    is_outgoing: false, content: { _: 'messageText', text: { text } }, ...extra,
  } })
  const officialText = 'Your messages were reported as spam.'
  receive(201, 201, officialText)
  receive(201, 777000, officialText)
  receive(777000, 777000, officialText, { forward_info: {} })
  notify('announcement', 'Your login code is 12345.')
  for (const code of ['USER_IS_BLOCKED', 'USER_PRIVACY_RESTRICTED', 'USER_BANNED_IN_CHANNEL', 'SLOWMODE_WAIT_10']) await failSend(code)
  assert.deepEqual(badges(), [null, null])
  await failSend('PEER_FLOOD')
  assert.deepEqual(badges(), ['spam', null])
  await failSend('USER_RESTRICTED')
  assert.deepEqual(badges(), ['blocked', null])
  await failSend('FLOOD_WAIT_12')
  assert.deepEqual(badges(), ['warning', null])
  time += 12_000
  assert.deepEqual(badges(), [null, null])
  client.emit('update', { _: 'updateMessageSendFailed', error: { code: 420, message: 'FROZEN_METHOD_INVALID' },
    message: { id: 20, chat_id: 201, is_outgoing: true, content: { _: 'messageText', text: { text: 'test' } } } })
  assert.deepEqual(badges(), ['blocked', null])
  client.emit('update', { _: 'updateFreezeState', is_frozen: false })
  receive(777000, 777000, officialText)
  assert.deepEqual(badges(), ['spam', null])
  client.emit('update', { _: 'updateFreezeState', is_frozen: true })
  notify('warning', 'Правила отправки изменились.')
  assert.deepEqual(badges(), ['blocked', null])
  client.emit('update', { _: 'updateFreezeState', is_frozen: false })
  assert.deepEqual(badges(), ['warning', null])
  notify('notice', 'Your account is no longer restricted.')
  assert.deepEqual(badges(), [null, null])
})

test('attachment sends validate the complete draft, preserve order and only retry undelivered files', async t => {
  const uploads = mkdtempSync(join(tmpdir(), 'crm-attachment-sends-'))
  t.after(() => rmSync(uploads, { recursive: true, force: true }))
  const sent = []
  let failAt, nextId = 1000
  const { session } = await connect(() => [{ chatId: 201, direct: true }], undefined, {}, invoke => async req => {
    if (req._ === 'getMessageProperties') return { can_be_replied: true }
    if (!['sendMessage', 'sendMessageAlbum'].includes(req._)) return invoke(req)
    if (sent.length === failAt) throw Object.assign(new Error('FLOOD_WAIT'), { code: 429 })
    sent.push(req)
    const contents = req.input_message_contents ?? [req.input_message_content]
    const messages = contents.map(() => ({ id: ++nextId, date: Date.now() / 1000, is_outgoing: true,
      chat_id: req.chat_id, content: { _: 'messageText', text: { text: '' } } }))
    return req._ === 'sendMessage' ? messages[0] : { messages }
  }, uploads)
  t.after(() => session.close())
  const photo = { name: 'p.jpg', data: 'data:image/jpeg;base64,/9j/' }
  const document = { name: 'd.txt', data: 'data:text/plain;base64,eA==' }
  const body = { chatId: '201', confirmed: 'yes', text: 'Подпись', files: [photo, photo, document, document, photo] }
  await assert.rejects(session.send({ ...body, attachmentMode: 'unknown' }), { code: 'TEST_INPUT' })
  await assert.rejects(session.send({ ...body, files: [document, { ...photo, data: 'invalid' }] }), { code: 'TEST_INPUT' })
  assert.equal(sent.length, 0)
  await session.send(body)
  assert.deepEqual(sent.map(req => req._), ['sendMessageAlbum', 'sendMessageAlbum', 'sendMessage'])
  assert.deepEqual(sent.map(req => (req.input_message_contents ?? [req.input_message_content]).map(item => item._)),
    [['inputMessagePhoto', 'inputMessagePhoto'], ['inputMessageDocument', 'inputMessageDocument'], ['inputMessagePhoto']])
  assert.deepEqual(sent.flatMap(req => (req.input_message_contents ?? [req.input_message_content]).map(item => item.caption.text)), ['Подпись', '', '', '', ''])
  sent.length = 0
  failAt = 2
  await assert.rejects(session.send({ ...body, attachmentMode: 'separate', replyToId: 1001 }), { sentAttachmentIndexes: [0, 1] })
  assert.deepEqual(sent.map(req => [req._, req.input_message_content.caption.text, req.reply_to?.message_id]),
    [['sendMessage', 'Подпись', 1001], ['sendMessage', '', undefined]])
  failAt = undefined
  await session.send({ ...body, files: body.files.slice(2), attachmentMode: 'separate', text: '' })
  assert.deepEqual(sent.map(req => req.input_message_content._),
    ['inputMessagePhoto', 'inputMessagePhoto', 'inputMessageDocument', 'inputMessageDocument', 'inputMessagePhoto'])
})

test('batch unread totals follow Telegram for each account, regardless of the open chat or archive', async () => {
  const db = openJobs(':memory:', 'operator', () => ({
    isReady: () => true, prepare: async () => ({ id: 201 }), sendFirst: async () => {},
  }))
  const contacts = () => [201, 202, 203].map(chatId => ({ chatId, direct: true }))
  const batch = (number, ...names) => ({ number, contacts: names.map(telegram => ({ telegram })) })
  const sessions = []
  try {
    db.enqueue('operator', batch(1, '@anna'), 'test', '')
    await db.tick()
    const membership = db.batchMembership([batch(2, '@ANNA', '@pavel'), batch(3, '@PAVEL')])
    assert.equal(membership(201, ['new_username']), true)
    assert.equal(membership(202, ['anna']), false)
    const store = { isBatchAuthor: membership }
    const first = await connect(contacts, store)
    sessions.push(first.session)
    const second = await connect(contacts, store)
    sessions.push(second.session)
    const unread = (account, id, count) => account.client.emit('update', { _: 'updateChatReadInbox',
      chat_id: id, last_read_inbox_message_id: 5000, unread_count: count })
    const total = () => sessions.reduce((sum, session) => sum + session.unreadBatchMessages(), 0)
    unread(first, 201, 112)
    unread(first, 201, 112)
    unread(first, 202, 16) // direct contact outside the batches
    unread(second, 203, 4)
    second.client.emit('update', { _: 'updateChatAddedToList', chat_id: 203, chat_list: { _: 'chatListArchive' } })
    first.client.emit('update', { _: 'updateChatReadOutbox', chat_id: 201, last_read_outbox_message_id: 6000 })
    assert.equal(total(), 116)
    assert.equal(first.session.activeDialog('202').snapshot().unreadCount, 16)
    unread(second, 203, 1)
    assert.equal(total(), 113)
    unread(first, 201, 0)
    unread(second, 203, 0)
    assert.equal(total(), 0)
    assert.ok([...first.calls, ...second.calls].every(r => !['sendMessage', 'viewMessages'].includes(r._)))
  } finally {
    await Promise.all(sessions.map(session => session.close()))
    await db.close()
  }
})

test('a returning private sender gets an account-scoped old badge, while batch authors count from their first incoming message', async () => {
  const db = openJobs(':memory:', 'operator', () => {})
  const authors = new Set([203])
  const store = { isBatchAuthor: id => authors.has(id), remember: id => db.rememberContact('operator', id),
    markOld: id => db.markOldContact('operator', id) }
  const message = (chat_id, id, is_outgoing) => ({ chat_id, id, is_outgoing, date: 1710000000 + id,
    sender_id: { _: 'messageSenderUser', user_id: is_outgoing ? 101 : chat_id }, content: { _: 'messageText', text: { text: 'Тест' } } })
  const histories = new Map([[201, [message(201, 12, false), message(201, 10, true)]],
    [202, [message(202, 20, false)]], [203, [message(203, 30, false)]]])
  const open = () => connect(() => db.savedDialogs('operator'), store, {}, invoke => async req => {
    if (req._ === 'getChat') return { id: req.chat_id, unread_count: 1 }
    if (req._ === 'getChatHistory') return { messages: histories.get(req.chat_id).filter(m => !req.from_message_id || m.id <= req.from_message_id).slice(0, req.limit) }
    return invoke(req)
  })
  let account
  try {
    account = await open()
    for (const messages of histories.values()) account.client.emit('update', { _: 'updateNewMessage', message: messages[0] })
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(account.session.snapshot().dialogs.map(d => [d.id, d.oldAccount]).sort(), [['201', true], ['203', false]])
    assert.equal(account.session.unreadBatchMessages(), 1)
    assert.deepEqual(db.savedDialogs('other'), [])
    await account.session.close()
    account = await open()
    account.client.emit('update', { _: 'updateChatReadInbox', chat_id: 201, unread_count: 0, last_read_inbox_message_id: 12 })
    assert.equal(account.session.snapshot().dialogs.find(d => d.id === '201').oldAccount, true)
    authors.add(201)
    assert.equal(account.session.snapshot().dialogs.find(d => d.id === '201').oldAccount, false)
    account.client.emit('update', { _: 'updateChatReadInbox', chat_id: 201, unread_count: 3, last_read_inbox_message_id: 12 })
    assert.equal(account.session.unreadBatchMessages(), 4)
    assert.ok(account.calls.every(r => !['sendMessage', 'viewMessages'].includes(r._)))
  } finally { await account?.session.close(); await db.close() }
})

test('forward preserves the original sender and uses a confirmed destination of this account', async () => {
  let canForward = true
  const forwards = []
  const { session, client } = await connect(() => [], undefined, {}, invoke => async req => {
    if (req._ === 'getMessageProperties') return { can_be_forwarded: canForward }
    if (req._ !== 'forwardMessages') return invoke(req)
    forwards.push(req)
    const content = { _: 'messageText', text: { text: 'Исходное сообщение', entities: [] } }
    return { messages: [{ id: 77, chat_id: req.chat_id, date: Math.floor(Date.now()/1000), is_outgoing: true, content, forward_info: {} }] }
  })
  const body = { chatId: '201', messageId: 31, targetChatId: '202', confirmed: 'yes' }
  try {
    await session.openContact(201)
    await session.openContact(202)
    client.emit('update', { _: 'updateNewMessage', message: { id: 31, chat_id: 201, date: Math.floor(Date.now()/1000),
      is_outgoing: false, content: { _: 'messageText', text: { text: 'Исходное сообщение' } } } })
    await assert.rejects(session.forwardMessage({ ...body, targetChatId:'999' }), { code:'TEST_INPUT' })
    await assert.rejects(session.forwardMessage({ ...body, chatId:'202' }), { code:'TEST_MESSAGE_UNAVAILABLE' })
    await session.forwardMessage(body)
    assert.deepEqual(forwards, [{ _: 'forwardMessages', from_chat_id: 201, chat_id: 202, message_ids:[31], send_copy:false }])
    assert.equal(session.activeDialog('202').snapshot().messages.at(-1).forwarded,true)
    await session.forwardMessage({ ...body, targetChatId: 'self' })
    assert.equal(forwards[1].chat_id, 101)
    assert.equal(session.activeDialog('101').snapshot().recipient, 'Избранное')
    canForward = false
    await assert.rejects(session.forwardMessage(body), { code:'TEST_MESSAGE_PERMISSION' })
    assert.equal(forwards.length,2)
  } finally { await session.close() }
})

test('an authorized restart restores a cold direct chat by its verified identity, without another QR', async () => {
  const db = openJobs(':memory:', 'operator', () => {})
  let session
  const requests = []
  try {
    db.rememberContact('operator', 203)
    db.saveIdentity('tg-203', { id:203, usernames:['pavel'], label:'@pavel' })
    session = (await connect(() => db.savedDialogs('operator'), undefined, {}, invoke => async req => {
      requests.push(req._)
      if (req._ === 'createPrivateChat') throw Object.assign(new Error('Chat info not found'), { code:400 })
      return invoke(req)
    })).session
    const state = session.snapshot()
    assert.equal(state.phase, 'ready')
    assert.equal(state.error, '')
    assert.deepEqual(state.dialogs.map(item => [item.id, item.recipient]), [['203','Павел']])
    assert.ok(requests.includes('searchPublicChat'))
    assert.ok(!requests.some(method => ['requestQrCodeAuthentication','logOut','sendMessage','viewMessages'].includes(method)))
  } finally { await session?.close(); await db.close() }
})

test('an unavailable saved campaign recipient does not block other chats on reconnect', async t => {
  const saved = () => [
    { chatId: 201, profile: { telegram: '@anna' } },
    { chatId: 204, profile: { telegram: '@not_a_person' } },
    { chatId: 203, profile: { telegram: '@pavel' } },
  ]
  const { session, calls } = await connect(saved)
  t.after(() => session.close())
  const state = session.snapshot()
  assert.equal(state.phase, 'ready')
  assert.match(state.error, /диалоги или сообщения/)
  assert.deepEqual(state.dialogs.map(row => row.id), ['201', '203'])
  assert.ok(!calls.some(req => ['sendMessage', 'viewMessages', 'deleteChatHistory', 'logOut'].includes(req._)))
})

test('a reassigned handle or missing history does not replace the peer or invalidate a verified login', async () => {
  const saved = () => [
    { chatId:201, direct:true, username:'pavel' }, { chatId:202, direct:true },
  ]
  const history = []
  const { session } = await connect(saved, undefined, {}, invoke => async req => {
    if (req._ === 'createPrivateChat' && (req.user_id === 201 || !req.force)) {
      throw Object.assign(new Error('Chat info not found'), { code:400 })
    }
    if (req._ === 'getChatHistory') {
      history.push(req.chat_id)
      throw Object.assign(new Error('Chat not found'), { code:400 })
    }
    return invoke(req)
  })
  try {
    const state = session.snapshot()
    assert.equal(state.phase,'ready')
    assert.equal(state.qrImage,'')
    assert.match(state.error,/диалоги или сообщения/)
    assert.deepEqual(state.dialogs.map(row => row.id), ['202'])
    assert.deepEqual(history, [202])
  } finally { await session.close() }
})

test('inbox restores histories serially, keeps live updates and resumes from the limited chat', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const history = []
  const message = (chat_id, id) => ({ id, chat_id, date: Math.floor(Date.now() / 1000),
    is_outgoing: false, content: { _: 'messageText', text: { text: String(id) } } })
  const saved = () => [201, 202, 203].map(chatId => ({ chatId, direct: true }))
  let inFlight = 0
  let peak = 0
  let attempts = 0
  const { session, client, calls } = await connect(saved, undefined, {}, invoke => async req => {
    if (req._ !== 'getChatHistory' || req.from_message_id) return invoke(req)
    history.push(req.chat_id)
    peak = Math.max(peak, ++inFlight)
    await Promise.resolve()
    inFlight--
    if (req.chat_id === 202) attempts++
    if (req.chat_id === 202 && attempts === 1) {
      throw Object.assign(new Error('Too Many Requests: retry after 12'), { code: 429 })
    }
    if (req.chat_id === 202 && attempts === 2) throw new Error('FLOOD_WAIT_3')
    return { messages: [message(req.chat_id, 10)] }
  })
  t.after(() => session.close())
  assert.equal(peak, 1)
  assert.deepEqual(history, [201, 202])
  assert.equal(session.snapshot().account, '@operator')
  assert.match(session.snapshot().error, /автоматически/)
  assert.deepEqual(session.activeDialog('201').snapshot().messages.map(m => m.id), [10])
  client.emit('update', { _: 'updateNewMessage', message: message(202, 11) })
  const tick = async ms => {
    t.mock.timers.tick(ms)
    await new Promise(resolve => setImmediate(resolve))
  }
  await tick(11999)
  assert.deepEqual(history, [201, 202])
  await tick(1)
  await tick(2999)
  assert.deepEqual(history, [201, 202, 202])
  await tick(1)
  assert.deepEqual(history, [201, 202, 202, 202, 203])
  assert.deepEqual(session.activeDialog('202').snapshot().messages.map(m => m.id), [10, 11])
  assert.equal(session.snapshot().error, '')
  assert.equal(session.isReady(), true)
  assert.ok(!calls.some(req => ['viewMessages', 'sendMessage', 'logOut'].includes(req._)))
})

test('a limit while restoring saved chats keeps the verified account and resumes without duplicates', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const opened = []
  const saved = () => [{ chatId: 201 }, { chatId: 202 }]
  const { session } = await connect(saved, undefined, {}, invoke => async req => {
    if (req._ === 'createPrivateChat') {
      opened.push(req.user_id)
      if (opened.length === 2) throw Object.assign(new Error('Too Many Requests'), { code: 429 })
    }
    return invoke(req)
  })
  t.after(() => session.close())
  assert.deepEqual(session.snapshot().dialogs.map(d => d.id), ['201'])
  t.mock.timers.tick(59999)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(opened, [201, 202])
  t.mock.timers.tick(1)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(opened, [201, 202, 202])
  assert.deepEqual(session.snapshot().dialogs.map(d => d.id), ['201', '202'])
  assert.equal(session.snapshot().error, '')
})

test('closing an inbox cancels its pending history retry', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let attempts = 0
  const { session } = await connect(() => [{ chatId: 201 }], undefined, {}, invoke => async req => {
    if (req._ !== 'getChatHistory') return invoke(req)
    attempts++
    throw Object.assign(new Error('Too Many Requests'), { code: 429 })
  })
  await session.close()
  t.mock.timers.tick(120000)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(attempts, 1)
  assert.equal(session.loginState().phase, 'idle')
})

test('a missing configured contact leaves the other inbox chat available on reconnect', async () => {
  const { session } = await connect(() => [], undefined, { emptyInbox:false, contactName:'Несуществующий контакт', inboxPeer:'pavel' })
  try {
    assert.deepEqual(session.snapshot().dialogs.map(row => row.id), ['203'])
    assert.match(session.snapshot().error,/диалоги или сообщения/)
  } finally { await session.close() }
})

test('the sidebar follows only the signed-in user, including avatar changes during a download',async()=>{
  const {client,me,calls,session}=await connect()
  try {
    assert.deepEqual(session.snapshot().self,{id:101,name:'Оператор',avatarId:42,status:{_:'userStatusRecently'}})
    client.emit('update',{_:'updateUserStatus',user_id:201,status:{_:'userStatusEmpty'}})
    assert.equal(session.snapshot().self.status._,'userStatusRecently')
    client.emit('update',{_:'updateUserStatus',user_id:101,status:{_:'userStatusOnline',expires:2000000000}})
    assert.equal(session.snapshot().self.status._,'userStatusOnline')
    assert.equal(await session.media('self','avatar',88),undefined)
    assert.ok(!calls.some(r=>r._==='downloadFile'))
    assert.equal((await session.media('self','avatar',42)).media.id,42)
    const pending=session.media('self','avatar',42)
    client.emit('update',{_:'updateUser',user:{...me,first_name:'Новое имя',profile_photo:null,status:{_:'userStatusEmpty'}}})
    assert.equal(await pending,undefined)
    assert.equal(session.snapshot().self.name,'Новое имя')
    assert.equal(session.snapshot().self.avatarId,0)
    assert.equal(session.snapshot().self.status._,'userStatusEmpty')
  } finally { await session.close() }
  assert.equal(session.snapshot().self,undefined)
})

test('opening an assigned batch restores only its available hidden chats by their saved IDs without sending', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'crm-hidden-batch-'))
  const file = join(directory, 'queue.sqlite')
  let session
  const work = openJobs(file, 'operator', () => session)
  t.after(async () => {
    await session?.close()
    await work.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const profiles = [
    { batch: 36, telegram: '@former_name' },
    { batch: 36, telegram: '@not_a_person' },
  ]
  const fixture = new DatabaseSync(file)
  try {
    fixture.exec("INSERT INTO campaigns(id,batch,account,text,photo,state,created) VALUES(1,36,'operator','test','','done',1)")
    const insert = fixture.prepare("INSERT INTO targets(campaign_id,peer,profile,state,chat_id) VALUES(1,?,?,'sent',?)")
    for (const [i, profile] of profiles.entries()) insert.run(profile.telegram.slice(1), JSON.stringify(profile), 203 + i)
  } finally { fixture.close() }
  work.assign('operator', 36, null)
  for (const id of [202, 203, 204]) work.forgetDialog('operator', id)
  work.forgetDialog('other', 203)
  const store = {
    removedIds: () => work.removedDialogIds('operator'),
    localRemovalCursors: () => work.localRemovalCursors('operator'),
    remember: id => work.rememberContact('operator', id),
  }
  const openSession = () => connect(() => work.savedDialogs('operator'), store)
  const connection = await openSession()
  session = connection.session
  assert.deepEqual(session.snapshot().dialogs, [])
  await assert.rejects(session.prepare('former_name', profiles[0], 203), { code: 'TEST_CHAT_INVALID' })
  const catalog = [{ number: 36, contacts: profiles }]
  const expected = { chatIds: ['203'], unavailable: 1 }
  assert.deepEqual(await work.openBatchChats('operator', 36, catalog), expected)
  assert.deepEqual(await work.openBatchChats('operator', 36, catalog), expected)
  assert.deepEqual(session.snapshot().dialogs.map(chat => [chat.id, chat.messages]), [['203', []]])
  assert.deepEqual([...work.removedDialogIds('operator')].sort(), [202, 204])
  assert.deepEqual([...work.removedDialogIds('other')], [203])
  assert.equal(work.summary().jobs.length, 1)
  assert.equal(connection.calls.some(req => /^send|^delete/.test(req._)), false)
  assert.equal(connection.calls.some(req => req._ === 'searchPublicChat' && req.username === 'former_name'), false)
  await session.close()
  session = (await openSession()).session
  assert.deepEqual(session.snapshot().dialogs.map(chat => chat.id), ['203'])
})

test('the personal operator suppresses old badges and removes chats only from its own CRM inbox', async () => {
  const name = 'izumrudov'
  const work = openJobs(':memory:', name, () => {})
  work.markOldContact(name, 201)
  work.markOldContact('other', 201)
  const store = {
    removedIds: () => work.removedDialogIds(name),
    localRemovalCursors: () => work.localRemovalCursors(name),
    forget: (id, after) => work.forgetDialog(name, id, after),
    remember: id => work.rememberContact(name, id),
    isBatchAuthor: () => false,
    markOld: () => assert.fail('The personal operator must not mark old contacts'),
  }
  const saved = () => work.savedDialogs(name)
  const returning = { id: 90, chat_id: 201, date: 1700000000, is_outgoing: false,
    sender_id: { _: 'messageSenderUser', user_id: 201 }, content: { _: 'messageText', text: { text: 'Ответ' } } }
  const outgoing = id => ({ ...returning, id, is_outgoing: true, sender_id: { _: 'messageSenderUser', user_id: 101 } })
  const history = [returning, outgoing(88)]
  const positions = [{ list: { _: 'chatListMain' }, order: '220', is_pinned: false }]
  const open = () => connect(saved, store, { account: name }, invoke => async req => {
    if (req._ === 'searchChats') return { chat_ids: [201, 203] }
    if (req._ === 'getUser' && req.user_id === 201) return person(201, 'Прежний собеседник', '', false)
    if (req._ === 'getChat' && req.chat_id === 201) return { id: 201, last_message: history[0], positions }
    if (req._ === 'getChatHistory' && req.chat_id === 201) return {
      messages: history.filter(m => !req.from_message_id || m.id <= req.from_message_id).slice(0, req.limit),
    }
    return invoke(req)
  })
  const settled = () => new Promise(resolve => setImmediate(resolve))
  let account = await open()
  try {
    assert.equal(account.session.snapshot().localChatRemoval, true)
    assert.equal(account.session.snapshot().dialogs[0].oldAccount, false)
    history.unshift({ ...returning, id: 91 })
    account.client.emit('update', { _: 'updateNewMessage', message: history[0] })
    assert.equal(account.session.snapshot().dialogs[0].oldAccount, false)
    const before = account.calls.length
    assert.deepEqual(await account.session.chatDeletionScopes('201'), { crm: true, self: false, all: false })
    for (const scope of ['self','all']) {
      await assert.rejects(account.session.deleteChat({ chatId: '201', scope, confirmed: 'yes' }))
    }
    await assert.rejects(account.session.deleteChat({ chatId: '201', scope: 'crm', confirmed: false }))
    assert.equal(account.session.activeDialog('201').id, 201)
    await account.session.deleteChat({ chatId: '201', scope: 'crm', confirmed: 'yes' })
    assert.equal(account.calls.length, before)
    assert.deepEqual(account.session.snapshot().dialogs, [])
    assert.deepEqual([...work.removedDialogIds(name)], [201])
    assert.equal(work.localRemovalCursors(name).get(201), 91)
    assert.deepEqual(work.savedDialogs('other'), [{ chatId: 201, direct: true, oldAccount: true }])
    account.client.emit('update', { _: 'updateNewMessage', message: history[0] })
    history.unshift(outgoing(92))
    account.client.emit('update', { _: 'updateNewChat', chat: { id: 201, last_message: history[0], positions } })
    await settled()
    assert.deepEqual(account.session.snapshot().dialogs, [])
    await account.session.close()
    account = await open()
    await settled()
    assert.deepEqual(account.session.snapshot().dialogs, [])
    const matches = await account.session.searchContacts('Прежний собеседник')
    assert.deepEqual(matches, [{ id: 201, name: 'Прежний собеседник', username: '' }])
    await account.session.openContact(matches[0].id, matches[0].username)
    work.rememberContact(name, 201)
    assert.equal(account.session.activeDialog('201').snapshot().messages.length, 4)
    assert.equal(account.session.snapshot().dialogs[0].oldAccount, false)
    assert.deepEqual([...work.removedDialogIds(name)], [])

    const hide = () => account.session.deleteChat({ chatId: '201', scope: 'crm', confirmed: 'yes' })
    await hide()
    history.unshift({ ...returning, id: 93 })
    account.client.emit('update', { _: 'updateNewMessage', message: history[0] })
    account.client.emit('update', { _: 'updateChatLastMessage', chat_id: 201, last_message: history[0], positions })
    await settled()
    assert.deepEqual(account.session.snapshot().dialogs.map(d => [d.id, d.oldAccount, d.messages.at(-1).id]), [['201', false, 93]])
    assert.equal(work.localRemovalCursors(name).size, 0)

    await hide()
    await account.session.close()
    history.unshift(outgoing(95), { ...returning, id: 94 })
    account = await open()
    await settled()
    assert.equal(account.session.activeDialog('201').snapshot().messages.some(m => m.id === 94), true)
    assert.equal(work.removedDialogIds(name).size, 0)
    assert.ok(account.calls.every(r => !['sendMessage', 'viewMessages', 'deleteChatHistory'].includes(r._)))
  } finally { await account.session.close(); await work.close() }
})

test('personal selection hides locally by default and revokes only with explicit scope, confirmation and current rights', async () => {
  const saved = () => [201, 202].map(chatId => ({ chatId, direct: true }))
  const forgotten = []
  const { session, client } = await connect(saved, { forget: (...args) => forgotten.push(args) }, { account: 'izumrudov' })
  try {
    let canRevoke = true
    const deleted = []
    client.invoke = async req => {
      if (req._ === 'getChat') return { id: req.chat_id, can_be_deleted_for_all_users: canRevoke }
      assert.equal(req._, 'deleteChatHistory')
      deleted.push(req)
      return {}
    }
    assert.deepEqual(await session.chatDeletionScopes('202', true), { crm: true, self: false, all: true })
    const action = { chatId: '202', scope: 'all', selection: true, confirmed: 'yes' }
    await assert.rejects(session.deleteChat({ ...action, selection: false }))
    await assert.rejects(session.deleteChat({ ...action, confirmed: false }))
    await assert.rejects(session.deleteChat({ ...action, scope: 'self' }))
    canRevoke = false
    await assert.rejects(session.deleteChat(action))
    await session.deleteChat({ ...action, chatId: '201', scope: 'crm' })
    assert.deepEqual(deleted, [])
    canRevoke = true
    await session.deleteChat(action)
    assert.deepEqual(deleted, [{ _: 'deleteChatHistory', chat_id: 202, remove_from_chat_list: true, revoke: true }])
    assert.equal(forgotten[0][0], 201)
    assert.equal(forgotten[0].length, 2)
    assert.deepEqual(forgotten[1], [202])
  } finally { await session.close() }
})

test('bulk CRM removal hides only selected chats for the current operator without calling Telegram', async () => {
  const name = 'operator'
  const work = openJobs(':memory:', name, () => {})
  for (const id of [201, 202, 203]) work.rememberContact(name, id)
  work.rememberContact('other', 201)
  const open = () => connect(() => work.savedDialogs(name), {
    removedIds: () => work.removedDialogIds(name),
    localRemovalCursors: () => work.localRemovalCursors(name),
    forget: (id, after) => work.forgetDialog(name, id, after),
    remember: id => work.rememberContact(name, id),
  })
  let account = await open()
  try {
    const params = { scope: 'crm', selection: true, confirmed: 'yes' }
    const before = account.calls.length
    await assert.rejects(account.session.deleteChat({ ...params, chatId: '201', confirmed: false }))
    for (const chatId of ['201', '202']) await account.session.deleteChat({ ...params, chatId })
    assert.equal(account.calls.length, before)
    assert.deepEqual(account.session.snapshot().dialogs.map(d => d.id), ['203'])
    assert.deepEqual([...work.localRemovalCursors(name).keys()].sort(), [201, 202])
    assert.deepEqual(work.savedDialogs('other').map(d => d.chatId), [201])
    await account.session.close()
    account = await open()
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(account.session.snapshot().dialogs.map(d => d.id), ['203'])
    account.client.emit('update', { _: 'updateNewMessage', message: {
      id: 90, chat_id: 201, is_outgoing: false, sender_id: { _: 'messageSenderUser', user_id: 201 },
      content: { _: 'messageText', text: { text: 'Ответ' } },
    } })
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(account.session.snapshot().dialogs.map(d => d.id).sort(), ['201', '203'])
    assert.deepEqual([...work.removedDialogIds(name)], [202])
  } finally { await account.session.close(); await work.close() }
})

test('chat deletion checks current rights and confirmation; a deleted default stays removed on restart', async () => {
  const work = openJobs(':memory:', 'operator', () => {})
  const store = { removedIds: () => work.removedDialogIds('operator'), forget: id => work.forgetDialog('operator', id) }
  const open = () => connect(() => work.savedDialogs('operator'), store, { emptyInbox: false, recipient: 'pavel' })
  work.rememberContact('operator', 203)
  work.rememberContact('other', 203)
  work.setChatStatus('operator', '203', 'interested')
  let { session, client } = await open()
  try {
    const original = client.invoke
    const deleted = []
    let all = true
    let rejectTelegram = false
    client.invoke = async req => {
      if (req._ === 'getChat') return { id: req.chat_id, can_be_deleted_for_all_users: all, can_be_deleted_only_for_self: true }
      if (req._ !== 'deleteChatHistory') return original(req)
      if (rejectTelegram) throw new Error('request failed')
      deleted.push(req)
      return {}
    }
    assert.deepEqual(await session.chatDeletionScopes('203'), { self: true, all: true })
    const args = { chatId: '203', scope: 'all', confirmed: 'yes' }
    assert.equal(session.snapshot().localChatRemoval, false)
    await assert.rejects(session.deleteChat({ ...args, scope: 'crm' }))
    await assert.rejects(session.deleteChat({ ...args, confirmed: false }))
    await assert.rejects(session.deleteChat({ ...args, scope: 'everyone' }))
    await assert.rejects(session.deleteChat({ ...args, chatId: '204' }))
    all = false
    await assert.rejects(session.deleteChat(args))
    rejectTelegram = true
    await assert.rejects(session.deleteChat({ ...args, scope: 'self' }))
    assert.equal(session.activeDialog('203').id, 203)
    assert.deepEqual([...store.removedIds()], [])
    assert.deepEqual(deleted, [])
    rejectTelegram = false
    await session.deleteChat({ ...args, scope: 'self' })
    assert.deepEqual(deleted, [{ _: 'deleteChatHistory', chat_id: 203, remove_from_chat_list: true, revoke: false }])
    assert.deepEqual(session.snapshot().dialogs, [])
    assert.deepEqual(work.savedDialogs('other'), [{ chatId: 203, direct: true }])
    assert.equal(work.chatStatuses('operator').has('203'), false)
    await session.close()
    session = (await open()).session
    assert.deepEqual(session.snapshot().dialogs, [])
    await session.openContact(203, 'pavel')
    work.rememberContact('operator', 203)
    assert.deepEqual([...store.removedIds()], [])
    assert.equal(session.activeDialog('203').id, 203)
  } finally { await session.close(); await work.close() }
})

test('deleting for everyone sends revoke only for the chosen private chat', async () => {
  const { session, client } = await connect(() => [{ chatId: 201, direct: true }, { chatId: 202, direct: true }])
  try {
    const received = []
    client.invoke = async req => {
      received.push(req)
      if (req._ === 'getChat') return { id: req.chat_id, can_be_deleted_for_all_users: true }
      assert.equal(req._, 'deleteChatHistory')
      return {}
    }
    await session.deleteChat({ chatId: '202', scope: 'all', confirmed: 'yes' })
    assert.deepEqual(received.at(-1), { _: 'deleteChatHistory', chat_id: 202, remove_from_chat_list: true, revoke: true })
    assert.deepEqual(session.snapshot().dialogs.map(item => item.id), ['201'])
  } finally { await session.close() }
})

test('cleared history stays hidden until Telegram returns a chat with a new message', async () => {
  const stored = []
  const { session, client, calls } = await connect(() => [], { removedIds: () => new Set([202]), remember: id => stored.push(id) })
  try {
    const original = client.invoke
    const positions = [{ list: { _: 'chatListMain' }, order: '220', is_pinned: false }]
    const message = { chat_id: 202, id: 30, date: 1700000000, is_outgoing: false, content: { _: 'messageText', text: { text: 'Новый ответ' } } }
    let lastMessage = null
    client.invoke = async req => {
      if (req._ === 'getChat') return { id: req.chat_id, positions, last_message: lastMessage }
      if (req._ === 'getChatHistory') return { messages: req.from_message_id ? [] : [message] }
      return original(req)
    }
    const update = { _: 'updateChatLastMessage', chat_id: 202, last_message: message, positions }
    client.emit('update', update)
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(session.snapshot().dialogs, [])
    lastMessage = message
    client.emit('update', update)
    client.emit('update', update)
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(stored, [202])
    assert.deepEqual(session.snapshot().dialogs[0].messages.map(m => m.text), ['Новый ответ'])
    assert.ok(!calls.some(req => ['viewMessages','sendMessage'].includes(req._)))
  } finally { await session.close() }
})

test('search is read-only; selecting a private contact opens one writable chat in the correct account',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'crm-direct-test-'))
  const path=join(directory,'work.sqlite')
  let db=openJobs(path,'operator',()=>{})
  let {session,client,calls}=await connect(()=>db.savedDialogs('operator'))
  try {
    const matches=await session.searchContacts('Аня')
    assert.deepEqual(matches.map(u=>[u.id,u.username]),[[201,'anna'],[202,'']])
    assert.deepEqual((await session.searchContacts('@pavel')).map(u=>u.id),[203])
    assert.deepEqual(await session.searchContacts('@channel'),[])
    assert.deepEqual(await session.searchContacts('@missing'),[])
    assert.deepEqual(await session.searchContacts('Оператор'),[])
    assert.deepEqual(session.snapshot().dialogs,[])
    assert.ok(!calls.some(req=>['createPrivateChat','openChat','getChatHistory','viewMessages','sendMessage'].includes(req._)))
    await assert.rejects(session.openContact(203,''),{code:'TEST_CHAT_INVALID'})
    await assert.rejects(session.openContact(203,'anna'),{code:'TEST_CHAT_INVALID'})
    await assert.rejects(session.openContact(204,'not_a_person'),{code:'TEST_CHAT_INVALID'})
    const [first,second]=await Promise.all([session.openContact(202,''),session.openContact(202,'')])
    assert.equal(first,second)
    assert.equal(first.snapshot().recipient,'Аня')
    assert.equal(session.connectedDialogs().length,1)
    assert.equal(calls.filter(req=>req._==='openChat').length,1)
    db.rememberContact('operator',202)
    db.rememberContact('operator',202)
    assert.deepEqual(db.savedDialogs('operator'),[{chatId:202,direct:true}])
    assert.deepEqual(db.savedDialogs('other'),[])
    assert.ok(!calls.some(req=>req._==='sendMessage' || req._==='viewMessages'))
    await session.send({chatId:'202',text:'Пример',confirmed:'yes'})
    assert.deepEqual(calls.filter(req=>req._==='sendMessage').map(req=>req.chat_id),[202])
    client.emit('update',{_:'updateNewMessage',message:{chat_id:202,id:11,date:1700000000,is_outgoing:false,content:{_:'messageText',text:{text:'Ответ'}}}})
    assert.ok(first.snapshot().messages.some(m=>m.id===11 && !m.outgoing))
    await session.close()
    await db.close()
    db=openJobs(path,'operator',()=>{})
    session=(await connect(()=>db.savedDialogs('operator'))).session
    assert.deepEqual(session.snapshot().dialogs.map(d=>[d.id,d.recipient]),[['202','Аня']])
  } finally { await session.close(); await db.close(); rmSync(directory,{recursive:true,force:true}) }
})

test('channel labels prevent any Telegram lookup in batch opening, assigned sends and refill, including a saved pause', async t => {
  for (const refill of [false,true]) {
    const {session,calls}=await connect()
    const directory=mkdtempSync(join(tmpdir(),'crm-channel-'))
    const file=join(directory,'queue.sqlite')
    const open=()=>openJobs(file,'operator',()=>session,()=>5000)
    let db=open()
    const sql=new DatabaseSync(file)
    t.after(async()=>{sql.close();await db.close();await session.close();rmSync(directory,{recursive:true,force:true})})
    const list={number:82,contacts:[
      {telegram:'@channel',telegramEvidence:'  кАнАл ',instagram:'@same'},
      {telegram:'@public',telegramEvidence:'КАНАЛ · закрытый'},
      {telegram:'@updated',telegramEvidence:'Telegram указан в Instagram'},
      {telegram:'@pavel',telegramEvidence:'ЛИЧНЫЙ + КАНАЛ',instagram:'@same'},
    ]}
    calls.length=0
    if(refill) {
      db.startRefill(['operator'],[list],82,'hello',null,{account:'operator'})
      const id=db.summary().jobs[0].id
      db.control(82,'pause',undefined,id)
      await db.close()
      db=open()
      await db.tick()
      assert.equal(db.summary().jobs[0].skipped,0)
      db.control(82,'resume',undefined,id)
    } else {
      db.assign('operator',82,null)
      assert.deepEqual(await db.openBatchChats('operator',82,[{...list,contacts:list.contacts.slice(0,2)}]),{chatIds:[],unavailable:2})
      db.startAssigned(db.summary().assignments,[list],'hello','',3)
    }
    const refreshed=structuredClone(list)
    refreshed.contacts[2].telegramEvidence='КАНАЛ'
    db.rememberBatches([refreshed])
    for (let i=0;i<3;i++) await db.tick()
    assert.deepEqual(calls,[])
    assert.deepEqual(sql.prepare('SELECT reason FROM targets WHERE state=?').all('skipped').map(r=>r.reason),Array(3).fill('Канал по таблице'))
    assert.equal(sql.prepare('SELECT count(*) AS n FROM telegram_delivery_errors').get().n,0)
    await db.tick()
    assert.deepEqual(calls.map(r=>r._),['searchPublicChat','getUser','sendMessage'])
    assert.equal(db.summary().jobs[0].sent,1)
  }
})

test('batch failures keep their exact lookup, send or confirmation error across restart and retry', async t => {
  let time=10000
  let method='searchPublicChat'
  const {session,client}=await connect(undefined,undefined,{},invoke=>async req=>{
    if(req._===method)throw Object.assign(new Error('Too Many Requests: retry after 60'),{code:429})
    const result=await invoke(req)
    if(req._==='sendMessage' && method==='updateMessageSendFailed')
      client.emit('update',{_:method,old_message_id:result.id,message:result,error:{code:400,message:'USER_PRIVACY_RESTRICTED'}})
    return result
  })
  const directory=mkdtempSync(join(tmpdir(),'crm-errors-'))
  const file=join(directory,'queue.sqlite')
  const open=()=>openJobs(file,'operator',()=>session,()=>time)
  let db=open()
  const sql=new DatabaseSync(file)
  t.after(async()=>{sql.close();await db.close();await session.close();rmSync(directory,{recursive:true,force:true})})
  db.startRefill(['operator'],[{number:73,contacts:[{number:2887,telegram:'@pavel'}]}],73,'hello',null,{account:'operator'})
  const id=db.summary().jobs[0].id
  for(const stage of ['prepare','prepare','send','confirmation']){
    await db.tick()
    const row=sql.prepare('SELECT * FROM telegram_delivery_errors ORDER BY id DESC LIMIT 1').get()
    assert.equal(row.account,'operator')
    assert.equal(row.batch,73)
    assert.equal(row.campaign_id,id)
    assert.equal(row.peer,'pavel')
    assert.equal(row.contact_number,2887)
    assert.equal(row.stage,stage)
    assert.equal(row.method,method)
    assert.equal(row.occurred_at,time)
    if(stage==='confirmation'){
      assert.equal(row.message,'USER_PRIVACY_RESTRICTED')
      assert.equal(row.code,'400')
      break
    }
    assert.equal(row.code,'429')
    assert.equal(row.message,'Too Many Requests: retry after 60')
    assert.equal(row.retry_after_seconds,60)
    assert.equal(db.summary().jobs[0].state,'paused')
    await db.close()
    db=open()
    assert.equal(db.summary().accounts[0].waitUntil,time+60000)
    time+=60001
    method=({searchPublicChat:'getUser',getUser:'sendMessage',sendMessage:'updateMessageSendFailed'})[method]
    db.control(73,'resume',undefined,id)
  }
  assert.equal(sql.prepare('SELECT count(*) AS n FROM telegram_delivery_errors').get().n,4)
  assert.equal(db.summary().jobs[0].skipped,1)
})

test('new batch and refill first messages do not fetch history until the operator opens the chat', async t => {
  for (const refill of [false,true]) {
    const {session,calls,client}=await connect(undefined,undefined,{},invoke=>async req=>{
      const result=await invoke(req)
      if (req._==='searchPublicChat') client.emit('update',{_:'updateUser',user:person(203,'Павел','pavel',false)})
      return result
    })
    const listeners=client.listenerCount('update')
    calls.length=0
    const db=openJobs(':memory:','operator',()=>session)
    t.after(async()=>{await db.close();await session.close()})
    const list={number:55,contacts:[{telegram:'@pavel',instagram:'@ig_pavel'}]}
    if (refill) db.startRefill(['operator'],[list],55,'hello',null,{account:'operator'})
    else db.enqueue('operator',list,'hello','')
    await db.tick()
    assert.equal(db.summary().jobs[0].sent,1)
    assert.deepEqual(calls.map(r=>r._),['searchPublicChat','sendMessage'])
    assert.equal(client.listenerCount('update'),listeners)
    const chat=()=>session.snapshot().dialogs.find(d=>d.id==='203')
    assert.equal(chat().historyDeferred,true)
    assert.equal(chat().messages.at(-1).text,'hello')
    await Promise.all([session.loadDeferredHistory('203'),session.loadDeferredHistory('203')])
    await session.loadDeferredHistory('203')
    assert.equal(calls.filter(r=>r._==='getChatHistory').length,1)
    assert.ok(!chat().historyDeferred)
    assert.equal(chat().messages.at(-1).text,'hello')
  }
})

test('first contact accepts cached people only by exact ID and handle and stops on lookup errors', async t=>{
  let profile=person(203,'Павел','pavel',false)
  let failure
  const {session,client,calls}=await connect(undefined,undefined,{},invoke=>async req=>{
    if (req._==='searchPublicChat' && failure) throw failure
    const result=await invoke(req)
    return req._==='getUser' ? profile : result
  })
  t.after(()=>session.close())
  const prepare=(peer='pavel',id)=>session.prepare(peer,{},id,undefined,{deferHistory:true})
  const listeners=client.listenerCount('update')
  const invalid={code:'TEST_CHAT_INVALID'}
  calls.length=0
  await assert.rejects(prepare('channel'),invalid)
  await assert.rejects(prepare('operator'),invalid)
  await assert.rejects(prepare('pavel',204),invalid)
  assert.deepEqual(calls.map(r=>r._),['searchPublicChat','searchPublicChat'])
  for (profile of [person(203,'Павел','changed'), person(204,'Другой','pavel'),
      {...person(203,'Бот','pavel'),type:{_:'userTypeBot'}}]) {
    await assert.rejects(prepare(),invalid)
  }
  failure=Object.assign(new Error('FLOOD_WAIT_60'),{code:429})
  await assert.rejects(prepare(),failure)
  assert.equal(client.listenerCount('update'),listeners)
  failure=undefined
  profile=person(203,'Павел','pavel',false)
  calls.length=0
  assert.equal((await prepare()).id,203)
  assert.deepEqual(calls.map(r=>r._),['searchPublicChat','getUser'])
})

test('first-contact checks local refusals and confirmed contacts across accounts without fetching history',async t=>{
  for (const status of ['sent','declined']) {
    const {session,calls}=await connect()
    const db=openJobs(':memory:','operator',()=>session)
    t.after(async()=>{await db.close();await session.close()})
    db.addAccount('second')
    if (status==='sent') db.recordFirst('second',203,999,'already sent')
    else db.setChatStatus('second','203','declined')
    db.enqueue('operator',{number:55,contacts:[{telegram:'@pavel'}]},'hello','')
    await db.tick()
    assert.equal(db.summary().jobs[0].skipped,1,status)
    assert.ok(!calls.some(r=>['getChatHistory','sendMessage'].includes(r._)))
  }
})

test('history errors on manual open keep the confirmed message and allow a retry', async t=>{
  let failed=false
  const {session,calls}=await connect(undefined,undefined,{},invoke=>async req=>{
    if(req._==='getChatHistory' && !failed) {failed=true;throw Error('history not available')}
    return invoke(req)
  })
  const db=openJobs(':memory:','operator',()=>session)
  t.after(async()=>{await db.close();await session.close()})
  db.enqueue('operator',{number:55,contacts:[{telegram:'@pavel'}]},'hello','')
  await db.tick()
  assert.equal(db.summary().jobs[0].sent,1)
  assert.equal(failed,false)
  await assert.rejects(session.loadDeferredHistory('203'),/history not available/)
  assert.equal(session.activeDialog('203').snapshot().messages[0].text,'hello')
  await session.loadDeferredHistory('203')
  assert.equal(calls.filter(r=>r._==='sendMessage').length,1)
  assert.ok(!session.snapshot().dialogs[0].historyDeferred)
})
