import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { openJobs } from '../server/telegram/jobs.mjs'
import { openTestDialog, operatorIdentity } from '../server/telegram/conversation.mjs'
import { createTestSession } from '../server/telegram/session.mjs'
import { createAccountPairing, registerPairedAccount } from '../server/telegram/pairing.mjs'
import { telegramTestPlugin } from '../server/telegram/vite-plugin.mjs'

for (const [configure, stop] of [['configureServer', 'closeServer'], ['configurePreviewServer', 'closePreviewServer']]) {
  test(stop + ' waits for all twelve accounts to finish saving', async () => {
    const saves = []
    const plugin = telegramTestPlugin({}, () => ({
      snapshot: () => ({}),
      close: () => new Promise(resolve => saves.push(resolve)),
    }))
    let handle
    plugin[configure]({ middlewares: { use(handler) { handle = handler } } })
    for (let account = 1; account <= 12; account++) {
      await handle({ method: 'GET', url: '/api/telegram-test?account=test' + account, headers: { host: 'localhost:5186' } },
        { setHeader() {}, end() {} })
    }
    let finished = false
    const stopping = plugin[stop]().then(() => { finished = true })
    assert.equal(saves.length, 12)
    for (const save of saves.slice(1)) save()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(finished, false)
    saves[0]()
    await stopping
    assert.equal(finished, true)
  })
}

test('identity stream notifies local clients for the originating accounts and closes on shutdown', async t => {
  const stores = new Map()
  const plugin = telegramTestPlugin({}, (config, saved, statuses, sent, identity, driver, store) => {
    stores.set(config.account, store)
    return { snapshot: () => ({}), close() {} }
  })
  let handle
  plugin.configurePreviewServer({ middlewares: { use(fn) { handle = fn } } })
  t.after(() => plugin.closePreviewServer())
  const get = (path, res, extra = {}) => handle({ method: 'GET', url: '/api/telegram-test' + path,
    headers: { host: 'localhost:5186', ...extra } }, res)
  function response() {
    const res = new EventEmitter()
    return Object.assign(res, { setHeader() {}, writeHead() {}, flushHeaders() {}, end() { res.emit('close') },
      write(line) { res.emit('line', line); return true } })
  }
  const denied = response()
  await get('/identity-events', denied, { origin: 'https://example.org' })
  assert.equal(denied.statusCode, 403)
  const stream = response()
  await get('/identity-events', stream)
  await get('?account=first', response())
  await get('?account=second', response())
  const event = new Promise(resolve => stream.once('line', line => resolve(JSON.parse(line.slice(6)))))
  stores.get('first').identityChanged()
  stores.get('first').identityChanged()
  stores.get('second').identityChanged()
  assert.deepEqual(await event, ['first', 'second'])
})

test('shutdown during startup waits for the newly created Telegram client to close', async () => {
  const client = fakeDriver()
  let open, saved
  const session = createTestSession({ ready: true }, undefined, undefined, undefined, undefined,
    () => new Promise(resolve => { open = () => resolve({ client }) }))
  client.close = () => new Promise(resolve => { saved = resolve })
  const starting = session.connect()
  await new Promise(resolve => setImmediate(resolve))
  let finished = false
  const stopping = session.close().then(() => { finished = true })
  open()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(finished, false)
  saved()
  await Promise.all([starting, stopping])
  assert.equal(finished, true)
})

test('shutdown waits for a replaced account even after its QR dialog has closed', async () => {
  let saved
  const previous = { verifiedUserId: () => undefined, close: () => new Promise(resolve => { saved = resolve }) }
  const sessions = new Map([['original', previous]])
  let scan
  const pairing = createAccountPairing((key, verified) => {
    const config = { sessionKey: key }
    scan = () => verified(config, { id: 123, label: 'Test' })
    return { connect: async () => {}, loginState: () => ({ phase: 'qr' }) }
  }, (config, session, user) => registerPairedAccount({ findAccount: () => 'original', saveIdentity() {} },
    sessions, () => ({}), config, session, user), async () => {})
  const id = randomUUID()
  await pairing.handle({ id, action: 'start' })
  scan()
  await pairing.handle({ id, action: 'cancel' })
  let finished = false
  const stopping = pairing.close().then(() => { finished = true })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(finished, false)
  saved()
  await stopping
})

function fakeDriver() {
  const client = new EventEmitter()
  let state = { _: 'authorizationStateWaitPhoneNumber' }
  let closed = false
  const requests = []
  const change = next => {
    state = next
    client.emit('update', { _: 'updateAuthorizationState', authorization_state: next })
  }
  Object.assign(client, {
    requests,
    isClosed: () => closed,
    close: async () => { closed = true },
    scan(user, password = false) {
      client.me = user
      change({ _: password ? 'authorizationStateWaitPassword' : 'authorizationStateReady' })
    },
    async invoke(req) {
      requests.push(req._)
      switch (req._) {
        case 'getAuthorizationState': return state
        case 'requestQrCodeAuthentication':
          change({ _: 'authorizationStateWaitOtherDeviceConfirmation', link: 'tg://login?token=test' })
          return
        case 'checkAuthenticationPassword':
          if (req.password !== 'demo') throw Error('PASSWORD_HASH_INVALID')
          change({ _: 'authorizationStateReady' })
          return
        case 'getMe': return client.me
        case 'logOut': return
        default: assert.fail('Unexpected TDLib action ' + req._)
      }
    },
  })
  return client
}

async function until(fn) {
  for (let count = 0; count < 100; count++) {
    const result = await fn()
    if (result) return result
    await new Promise(resolve => setTimeout(resolve, 8))
  }
  assert.fail('Timed out waiting for login state')
}

test('twelve saved accounts recover independently and wait for login when Telegram requires it', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const settle = () => new Promise(resolve => setImmediate(resolve))
  const accounts = Array.from({ length: 12 }, (_, index) => {
    const id = 100 + index
    const clients = []
    const session = createTestSession({ ready: true, account: 'user' + id, accountId: id, emptyInbox: true },
      undefined, undefined, undefined, undefined, async () => {
        const client = fakeDriver()
        client.scan({ id }, index === 1 && clients.length > 0)
        clients.push(client)
        return { client }
      })
    return { clients, session }
  })
  t.after(() => Promise.all(accounts.map(({ session }) => session.close())))
  await Promise.all(accounts.map(({ session }) => session.connect()))
  assert.ok(accounts.every(({ session }) => session.isReady()))
  for (const { clients, session } of accounts.slice(0, 3)) {
    const [client] = clients
    client.emit('update', { _: 'updateAuthorizationState', authorization_state: { _: 'authorizationStateClosing' } })
    assert.equal(session.isReady(), false)
    assert.equal(session.ownProfile(), undefined)
    await client.close()
    client.emit('close')
    client.emit('update', { _: 'updateAuthorizationState', authorization_state: { _: 'authorizationStateClosed' } })
  }
  await accounts[2].session.close()
  t.mock.timers.tick(2000)
  await settle()
  assert.equal(accounts[0].session.isReady(), true)
  assert.equal(accounts[1].session.loginState().phase, 'password')
  assert.equal(accounts[2].session.loginState().phase, 'idle')
  t.mock.timers.tick(120000)
  await settle()
  assert.deepEqual(accounts.map(({ clients }) => clients.length), [2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1])
  assert.ok(accounts.slice(3).every(({ session }) => session.isReady()))
  await accounts[1].session.password('demo')
  await settle()
  assert.equal(accounts[1].session.isReady(), true)
})

test('a transient failure while reconnecting retries, and an old client cannot invalidate the new session', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const settle = () => new Promise(resolve => setImmediate(resolve))
  const clients = []
  let attempts = 0
  const session = createTestSession({ ready: true, accountId: 76, emptyInbox: true }, undefined, undefined,
    undefined, undefined, async () => {
      if (++attempts === 2) throw Object.assign(new Error('connect'), { code: 'ECONNRESET' })
      const client = fakeDriver()
      client.scan({ id: 76 })
      clients.push(client)
      return { client }
    })
  t.after(() => session.close())
  await session.connect()
  await clients[0].close()
  clients[0].emit('close')
  assert.equal(session.isReady(), false)
  t.mock.timers.tick(2000)
  await settle()
  assert.equal(attempts, 2)
  t.mock.timers.tick(3999)
  assert.equal(attempts, 2)
  t.mock.timers.tick(1)
  await settle()
  clients[0].emit('close')
  assert.equal(session.isReady(), true)
  assert.equal(attempts, 3)
})

test('QR registration follows the verified user, including 2FA, cancellation and repeat scans', async () => {
  const sessions = new Map(), clients = [], removed = []
  const db = openJobs(':memory:', 'original', name => sessions.get(name))
  const configFor = name => ({ account:name, emptyInbox:true, sessionKey:db.identityFor(name)?.session_key })
  const pairing = createAccountPairing((key, verified) => {
    const config = { ready:true, pairing:true, emptyInbox:true, account:'', sessionKey:key }
    const client = fakeDriver()
    clients.push(client)
    return createTestSession(config, undefined, undefined, undefined, user => verified(config, user), async () => ({client}))
  }, (config, session, user) => registerPairedAccount(db, sessions, configFor, config, session, user), async key => { removed.push(key) })
  const user = { id:123, first_name:'Лена', last_name:'Тестовая' }
  async function begin() {
    const id = randomUUID()
    await pairing.handle({id,action:'start'})
    const qr = await until(async () => { const next = await pairing.handle({id,action:'status'}); return next.qrImage && next })
    assert.equal(qr.phase,'qr')
    assert.match(qr.qrImage,/^data:image\/png;base64,/)
    return { id, client: clients.at(-1) }
  }
  try {
    const abandoned = await begin()
    await pairing.handle({id:abandoned.id,action:'cancel'})
    abandoned.client.scan(user)
    assert.equal(db.accounts().length,1)
    assert.equal(abandoned.client.isClosed(),true)

    const first = await begin()
    first.client.scan(user,true)
    assert.equal((await pairing.handle({id:first.id,action:'status'})).phase,'password')
    await assert.rejects(pairing.handle({id:first.id,action:'password',password:'bad'}),/Неверный облачный пароль/)
    assert.equal(db.accounts().length,1)
    await pairing.handle({id:first.id,action:'password',password:'demo'})
    const done=await until(async () => { const state=await pairing.handle({id:first.id,action:'status'});return state.phase==='done' && state })
    assert.deepEqual(done,{phase:'done',name:'tg-123',label:'Лена Тестовая',existing:false})
    const saved = db.identityFor(done.name)
    assert.match(saved.session_key,/^qr-/)
    assert.equal(saved.user_id,123)
    assert.equal(sessions.get(done.name).isReady(),true)
    await pairing.handle({id:first.id,action:'cancel'})
    assert.equal(first.client.isClosed(),false)
    assert.ok(!removed.includes(saved.session_key))

    const repeated = await begin()
    repeated.client.scan({...user,usernames:{active_usernames:['new_name']}})
    const again = await until(async () => { const state=await pairing.handle({id:repeated.id,action:'status'});return state.phase==='done' && state })
    assert.equal(again.existing,true)
    assert.equal(again.name,done.name)
    await pairing.handle({id:repeated.id,action:'cancel'})
    assert.ok(repeated.client.requests.includes('logOut'))
    assert.equal(db.identityFor(done.name).session_key,saved.session_key)
    assert.equal(db.accounts().length,2)
    assert.ok(!first.client.requests.includes('logOut'))
    assert.equal(removed.length,2)
    assert.ok(clients.every(client=>client.requests.every(method=>!method.startsWith('send'))))
    assert.throws(()=>db.enqueue(done.name,{number:1,contacts:[{telegram:'new_name'}]},'demo',''),/нет новых получателей/)
  } finally { await pairing.close(); await Promise.all([...sessions.values()].map(session=>session.close())); await db.close() }
})

test('matches an old nickname entry once, then pins the numeric ID even if the username is reassigned', async () => {
  const directory = mkdtempSync(join(tmpdir(),'crm-qr-'))
  const path = join(directory,'queues.sqlite')
  let db = openJobs(path,'primary',()=>{})
  try {
    db.addAccount('old_handle')
    const original = operatorIdentity({id:31,usernames:{active_usernames:['alias','old_handle']}})
    assert.equal(db.findAccount(original),'old_handle')
    db.saveIdentity('old_handle',original,'qr-preserved')
    await db.close()
    db = openJobs(path,'primary',()=>{})
    const renamed = operatorIdentity({id:31,first_name:'Анна'})
    assert.equal(db.findAccount(renamed),'old_handle')
    db.saveIdentity('old_handle',renamed)
    assert.equal(db.identityFor('old_handle').session_key,'qr-preserved')
    const another = operatorIdentity({id:99,usernames:{active_usernames:['old_handle']}})
    assert.equal(db.findAccount(another),undefined)
    assert.throws(()=>db.saveIdentity('old_handle',another),/другим пользователем/)
    await assert.rejects(openTestDialog({invoke:async()=>({id:99})},31),{code:'UNEXPECTED_ACCOUNT'})
  } finally { await db.close(); rmSync(directory, { recursive:true, force:true }) }
})
