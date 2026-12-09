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
