import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { createTestSession } from '../server/telegram/session.mjs'
import { createStageFolders } from '../server/telegram/stage-folders.mjs'

const list = id => ({ _: 'chatListFolder', chat_folder_id: id })
const info = (id, text) => ({ id, name: { text: { text } } })
const person = id => ({ id, first_name: String(id), type: { _: 'userTypeRegular' }, usernames: { active_usernames: [] } })
const tick = () => new Promise(resolve => setImmediate(resolve))

async function fixture(t, firstFolderId, dialogStore) {
  const client = new EventEmitter()
  const calls = []
  const stages = new Map([[21, [firstFolderId]], [22, []], [24, [firstFolderId]]])
  const chat = id => ({ id, type: { _: 'chatTypePrivate', user_id: id }, chat_lists: (stages.get(id) ?? []).map(list) })
  const folders = [info(firstFolderId, '1 ЭТАП'), info(2, '2 этап'), info(5, 'дубль')]
  client.isClosed = () => false
  client.close = async () => {}
  client.invoke = async req => {
    calls.push(req._)
    switch (req._) {
      case 'getAuthorizationState': return { _: 'authorizationStateReady' }
      case 'getMe': return person(100)
      case 'getUser': return person(req.user_id)
      case 'createPrivateChat': return chat(req.user_id)
      case 'getChat': return chat(req.chat_id)
      case 'getCurrentState': return { updates: [
        { _: 'updateNewChat', chat: chat(21) }, { _: 'updateNewChat', chat: chat(22) },
        { _: 'updateChatFolders', chat_folders: folders },
      ] }
      case 'getChatFolder': return { included_chat_ids: req.chat_folder_id === firstFolderId ? [21, 24] : [], pinned_chat_ids: [] }
      case 'loadChats': throw Object.assign(new Error('loaded'), { code: 404 })
      case 'openChat': return {}
      case 'getChatHistory': return { messages: [] }
      default: throw Error('Unexpected TDLib request ' + req._)
    }
  }
  const session = createTestSession({ ready: true, emptyInbox: true, accountId: 100 }, () => [{ chatId: 22 }], undefined, undefined, undefined, async () => ({ client }), dialogStore)
  await session.connect()
  t.after(() => session.close())
  for (let i = 0; i < 10 && session.snapshot().stageFolders[0]?.status !== 'ready'; i++) await tick()
  return { session, client, stages, calls, folders }
}

test('account folders load explicit private chats and follow overlapping memberships, moves and renamed folders', async t => {
  const a = await fixture(t, 7), b = await fixture(t, 9)
  a.folders.push(info(8, 'Другая папка'))
  assert.deepEqual((await a.session.readChatFolderCatalog()).folders, [
    { id: 7, title: '1 ЭТАП' }, { id: 2, title: '2 этап' }, { id: 5, title: 'дубль' }, { id: 8, title: 'Другая папка' },
  ])
  const folderIds = (s, id) => s.snapshot().dialogs.find(chat => chat.id === String(id)).folderIds
  assert.deepEqual(a.session.snapshot().stageFolders.map(({ label, id, status }) => [label, id, status]),
    [['1 ЭТАП', 7, 'ready'], ['2 этап', 2, 'ready'], ['3 этап', null, 'missing'], ['дубль', 5, 'ready']])
  assert.deepEqual(folderIds(a.session, 24), [7])
  assert.deepEqual(folderIds(a.session, 22), [])
  const change = (type, id) => a.client.emit('update', { _: type, chat_id: 21, chat_list: list(id) })
  change('updateChatAddedToList', 2)
  assert.deepEqual(folderIds(a.session, 21), [7, 2])
  change('updateChatRemovedFromList', 7)
  assert.deepEqual(folderIds(a.session, 21), [2])
  assert.deepEqual(folderIds(b.session, 21), [9])
  a.client.emit('update', { _: 'updateChatFolders', chat_folders: [info(2, '3 этап')] })
  assert.equal(a.session.snapshot().stageFolders.find(f => f.id === 2).label, '3 этап')
  assert.deepEqual(folderIds(a.session, 24), [])
})

test('renaming a folder publishes its Telegram title and keeps the same ID, members and account', async t => {
  let updates = 0
  const a = await fixture(t, 7, { identityChanged: () => updates++ })
  const b = await fixture(t, 7)
  updates = 0
  const rename = title => a.client.emit('update', { _: 'updateChatFolders', chat_folders: [info(7, title), ...a.folders.slice(1)] })
  const tab = s => s.snapshot().stageFolders.find(folder => folder.id === 7)
  for (const name of ['Биохимия', 'Согласование 🔬', 'Все']) {
    rename(name)
    assert.equal(tab(a.session)?.label, name)
    assert.equal(tab(a.session).status, 'ready')
    assert.ok(a.session.snapshot().dialogs.find(chat => chat.id === '21').folderIds.includes(7))
  }
  assert.equal(updates, 3)
  assert.equal(tab(b.session).label, '1 ЭТАП')
  assert.equal(a.calls.includes('sendMessage'), false)
})

test('a partial catalog retries without an update and restores a folder with its real members', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  const { session, folders, stages, calls } = await fixture(t, 7)
  const missing = () => session.snapshot().stageFolders[2]
  assert.equal(missing().status, 'missing')
  const reads = () => calls.filter(call => call === 'getCurrentState').length
  assert.equal(reads(), 1)
  folders.push(info(14, 'Актив'))
  stages.set(22, [14])
  t.mock.timers.tick(60000)
  for (let i = 0; i < 5; i++) { missing(); await tick() }
  assert.equal(reads(), 2)
  assert.deepEqual([missing().id, missing().status], [14, 'ready'])
  assert.deepEqual(session.snapshot().dialogs.find(chat => chat.id === '22').folderIds, [14])
  t.mock.timers.tick(60000)
  missing()
  assert.equal(reads(), 2)
})

test('a chat list can recover a missing work folder only after Telegram confirms its name', async () => {
  const folders = [info(11, 'Чекап выбор'), info(12, 'Актив'), info(13, 'дубль')]
  const members = []
  const client = { invoke: async req => {
    if (req._ === 'getCurrentState') return { updates: [
      { _: 'updateNewChat', chat: { id: 24, chat_lists: [list(14), list(15)] } },
      { _: 'updateChatFolders', chat_folders: folders },
    ] }
    if (req._ === 'getChatFolder') return {
      name: info(0, req.chat_folder_id === 14 ? 'Биохимия' : 'Личные').name, included_chat_ids: [], pinned_chat_ids: [],
    }
    if (req._ === 'loadChats') throw Object.assign(new Error('loaded'), { code: 404 })
    assert.fail(req._)
  } }
  const index = createStageFolders(client, () => true, async id => { members.push(id) })
  index.update({ _: 'updateChatFolders', chat_folders: folders })
  await tick()
  assert.deepEqual(index.snapshot().map(f => f.id), [14, 11, 12, 13])
  assert.deepEqual(index.idsFor(24), [14])
  assert.ok(members.includes(24))
  assert.equal(index.validate({ chat_lists: [list(15)] }, [14], '1 этап'), false)
})

test('live folder moves and deletions win over a delayed catalog read', async () => {
  let finish
  const client = { invoke: async req => {
    if (req._ === 'getCurrentState') return new Promise(resolve => { finish = resolve })
    if (req._ === 'getChatFolder') return { included_chat_ids: [], pinned_chat_ids: [] }
    if (req._ === 'loadChats') throw Object.assign(new Error('loaded'), { code: 404 })
    assert.fail(req._)
  } }
  const catalog = { _: 'updateChatFolders', chat_folders: [info(11, 'Актив')] }
  const index = createStageFolders(client, () => true, async () => {})
  index.update(catalog)
  index.update({ _: 'updateChatRemovedFromList', chat_list: list(11), chat_id: 24 })
  finish({ updates: [catalog, { _: 'updateNewChat', chat: { id: 24, chat_lists: [list(11)] } }] })
  await tick()
  assert.deepEqual(index.idsFor(24), [])
  const other = createStageFolders(client, () => true, async () => {})
  other.update(catalog)
  other.update({ _: 'updateChatFolders', chat_folders: [] })
  finish({ updates: [catalog] })
  await tick()
  assert.ok(other.snapshot().every(folder => folder.id === null))
})

test('a member moved in Telegram just before send is skipped without contacting the recipient', async t => {
  const { session, stages, calls } = await fixture(t, 7)
  stages.set(21, [2])
  const result = await session.send({ confirmed: 'yes', chatId: '21', folderId: 7, folderLabel: '1 этап', text: 'test' })
  assert.equal(result.skippedFolderRecipient, true)
  assert.equal(calls.includes('sendMessage'), false)
  assert.equal(calls.includes('viewMessages'), false)
})

test('alternate stage numerals share a tab while similarly named unrelated folders stay separate', () => {
  const index = createStageFolders(null, () => false, () => assert.fail('no live transport'))
  const folders = [
    info(11, '1 этап'), info(12, ' I  ЭТАП '), info(13, 'Этап № 01'), info(14, '1-й этап'),
    info(21, 'II этап'), info(22, 'этап ２'), info(31, 'Ⅲ этап'), info(32, '3️⃣ этап'), info(40, ' ДУБЛЬ '),
    info(51, 'IV этап'), info(52, '11 этап'), info(53, '1 этап архив'), info(54, 'Мой дубль'),
  ]
  index.update({ _: 'updateChatFolders', chat_folders: folders })
  const [first, second, third, duplicate] = index.snapshot()
  assert.deepEqual([first.ids, second.ids, third.ids, duplicate.ids], [[11, 12, 13, 14], [21, 22], [31, 32], [40]])
  const member = { chat_lists: [list(12)] }
  assert.equal(index.validate(member, first.ids, first.label), true)
  assert.equal(index.validate(member, first.ids, second.label), false)
  assert.equal(index.validate(member, first.id, first.label), false)
  index.update({ _: 'updateChatFolders', chat_folders: [info(11, '1 этап'), info(12, 'Этап II')] })
  assert.equal(index.validate(member, [12], first.slot), true)
  assert.equal(index.validate(member, [12], second.slot), false)
})

test('work folder matching ignores case and retains the Telegram spelling and membership', () => {
  const names = ['Биохимия', 'Чекап выбор', 'Актив', 'Дубль']
  for (const titles of [names.map(s => s.toLowerCase()), names.map(s => s.toUpperCase()), ['биоХимия', 'чекап Выбор', 'аКтив', 'дУбль']]) {
    const index = createStageFolders(null, () => false, () => assert.fail('no live transport'))
    const catalog = labels => index.update({ _: 'updateChatFolders', chat_folders: labels.map((label, i) => info(11 + i, label)) })
    catalog(titles)
    assert.deepEqual(index.snapshot().map(f => f.label), titles)
    index.update({ _: 'updateNewChat', chat: { id: 24, chat_lists: [list(11), list(14)] } })
    catalog(names)
    assert.deepEqual(index.snapshot().map(f => [f.id, f.label]), names.map((label, i) => [11 + i, label]))
    assert.deepEqual(index.idsFor(24), [11, 14])
  }
})

test('working folder IDs survive reconnect and arbitrary names; personal and deleted IDs stay outside', () => {
  const create = () => createStageFolders(null, () => false, () => assert.fail('no live transport'))
  const catalog = (index, entries) => index.update({ _: 'updateChatFolders', chat_folders: entries.map(([id, label]) => info(id, label)) })
  let saved = []
  const first = create()
  first.bindAccount(saved, entries => { saved = entries })
  catalog(first, [[17, 'Биохимия'], [18, 'Чекап выбор'], [19, 'Актив'], [20, 'дубль'], [21, 'Личные']])
  assert.deepEqual(saved.map(([id]) => id), [17, 18, 19, 20])
  const restarted = create()
  catalog(restarted, [[17, 'Новый заголовок'], [21, 'Личные']])
  restarted.bindAccount(saved, entries => { saved = entries })
  assert.equal(restarted.snapshot().find(f => f.id === 17).label, 'Новый заголовок')
  assert.equal(restarted.snapshot().some(f => f.id === 21), false)
  assert.deepEqual(saved, [[17, '1 этап']])
  catalog(restarted, [])
  catalog(restarted, [[17, 'Семья']])
  assert.deepEqual(saved, [])
  assert.ok(restarted.snapshot().every(f => f.id === null))
})

test('a Telegram folder added later appears on the same account and a chat in two first-stage folders counts once', async t => {
  const { session, client, stages, calls } = await fixture(t, 7)
  client.emit('update', { _: 'updateChatFolders', chat_folders: [info(7, '1 этап'), info(8, 'I этап'), info(2, 'Ⅱ этап')] })
  for (const id of [21, 22]) {
    stages.get(id).push(8)
    client.emit('update', { _: 'updateChatAddedToList', chat_id: id, chat_list: list(8) })
  }
  await tick()
  const state = session.snapshot()
  const first = state.stageFolders[0]
  assert.equal(first.status, 'ready')
  const selected = state.dialogs.filter(chat => chat.folderIds.some(id => first.ids.includes(id)))
  assert.deepEqual(selected.map(chat => chat.id).sort(), ['21', '22', '24'])
  stages.set(22, [2])
  const response = await session.send({ confirmed: 'yes', folderIds: first.ids, folderLabel: first.label, chatId: '22', text: 'test' })
  assert.equal(response.skippedFolderRecipient, true)
  assert.equal(calls.includes('sendMessage'), false)
})
