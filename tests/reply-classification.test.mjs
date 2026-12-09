import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { classifyHistory } from '../server/telegram/classification.mjs'
import { openJobs } from '../server/telegram/jobs.mjs'

const offer = 'Вас интересует сотрудничество?'
function msg(id, text, outgoing = false, kind = 'messageText') {
  return { id, chat_id: 71, is_outgoing: outgoing, content: { _: kind, text: { text } } }
}
function history(items, calls = []) {
  return { async invoke(req) {
    assert.equal(req.chat_id, 71)
    calls.push(req)
    if (req._ === 'getChat') return { last_message: items.at(-1) }
    assert.equal(req._, 'getChatHistory')
    assert.ok(req.from_message_id > 0 && req.offset < 0)
    const newer = items.filter(item => item.id > req.from_message_id).slice(0, 3)
    const boundary = items.find(item => item.id === req.from_message_id)
    return { messages: newer.reverse().concat(boundary ? [boundary] : []) }
  } }
}
function checkpoint(first_id) { return { first_id, last_id:first_id, automatic:'waiting', question_offer:1, opted_out:0 } }
async function read(items, state = checkpoint(1), calls = []) {
  await classifyHistory(history(items, calls), 71, state, new AbortController().signal, page => {
    assert.equal(page.previous, state.last_id)
    Object.assign(state, { last_id:page.cursor, automatic:page.automatic, question_offer:page.question, opted_out:page.optedOut })
  })
  return state.automatic
}
test('first confirmed CRM message and durable cursor bound every history request', async () => {
  const state = checkpoint(20)
  const turns = [msg(1, 'Больше не пишите'), msg(2, offer, true), msg(20, offer, true), msg(21,'Расскажите')]
  for (let id = 22; id <= 65; id++) turns.push(msg(id,'Спасибо!'))
  const calls = []
  assert.equal(await read(turns,state,calls), 'interested')
  assert.equal(state.last_id, 65)
  assert.equal(calls[1].from_message_id,20)
  assert.ok(calls.slice(1).every(req => req.from_message_id >= 20))
  calls.length = 0
  await read(turns,state,calls)
  assert.deepEqual(calls.map(req => req._), ['getChat'])
  calls.length = 0
  turns.push(msg(70,'Не интересно'))
  assert.equal(await read(turns,state,calls), 'declined')
  assert.deepEqual(calls.slice(1).map(req => req.from_message_id), [65])
  await classifyHistory({ invoke() { assert.fail('untracked chat was read') } },71,null,new AbortController().signal,assert.fail)
})
test('retains intent and question context across pages and runs', async () => {
  assert.equal(await read([msg(1, offer, true), msg(2, '', false, 'messageVoiceNote')]), 'review')
  assert.equal(await read([msg(1, offer, true), msg(2, 'Нет, спасибо')]), 'declined')
  assert.equal(await read([msg(1, offer, true), msg(2, 'Да!')]), 'interested')
  assert.equal(await read([msg(1, offer, true), msg(2, 'Нет бартера, но пришлите бриф')]), 'review')
  assert.equal(await read([msg(1, offer, true), msg(2, 'Работаете по бартеру?', true), msg(3, 'нет')]), 'review')
  for (const text of ['Не готова обсудить сотрудничество', 'Не присылайте бриф', 'Ваш проект меня не интересует']) {
    assert.equal(await read([msg(1, offer, true), msg(2, text)]), 'declined')
  }
  assert.equal(await read([msg(1, offer, true), msg(2, 'Не интересует бартер')]), 'review')
  assert.equal(await read([msg(1, offer, true), msg(2, 'Позже, больше не пишите'), msg(3, '', false, 'messageSticker')]), 'declined')
  const state = checkpoint(1)
  const turns = [msg(1,offer,true),msg(2,'Какой бюджет?',true)]
  await read(turns,state)
  assert.equal(await read([...turns,msg(3,'Да')],state),'review')
})
test('legacy rows, manual choices and checkpoints survive restart and remain account scoped', async () => {
  const directory = mkdtempSync(join(tmpdir(),'crm-cursor-'))
  const path = join(directory,'jobs.sqlite')
  const legacy = new DatabaseSync(path)
  legacy.exec("CREATE TABLE chat_statuses(account TEXT, chat_id TEXT, automatic TEXT, manual TEXT, PRIMARY KEY(account, chat_id)); INSERT INTO chat_statuses VALUES ('alpha','71','declined',null)")
  legacy.close()
  const calls = []
  const turns = [msg(10,offer,true),msg(20,'Расскажите')]
  const session = name => ({ isReady: () => name !== 'offline', connectedDialogs: () => [{ id:71,
    classifyReplies: (row,signal,save) => classifyHistory(history(turns,calls),71,row,signal,save) }] })
  let db = openJobs(path,'alpha',session)
  try {
    db.addAccount('bravo')
    db.addAccount('offline')
    const untracked = await db.distributeReplies()
    assert.equal(untracked.untracked,2)
    assert.deepEqual(calls,[])
    assert.equal(db.chatStatuses('alpha').get('71').automatic,null)
    db.recordFirst('alpha',71,10,offer)
    const first = await db.distributeReplies({'alpha/71':'review'})
    assert.equal(first.replies,1)
    assert.deepEqual(first.offline,['offline'])
    assert.deepEqual(db.chatStatuses('alpha').get('71'), {firstId:10,automatic:'interested',manual:'review'})
    assert.equal(db.chatStatuses('bravo').size,0)
    await db.close()
    db = openJobs(path,'alpha',session)
    db.setChatStatus('alpha','71',null)
    db.recordFirst('alpha',71,30,'второе исходящее')
    calls.length = 0
    const repeat = await db.distributeReplies({'alpha/71':'review'})
    assert.equal(repeat.replies,0)
    assert.deepEqual(calls.map(req => req._),['getChat'])
    assert.deepEqual(db.chatStatuses('alpha').get('71'), {firstId:10,automatic:'interested',manual:null})
  } finally { await db.close(); rmSync(directory,{recursive:true,force:true}) }
})
test('stop interrupts an in-flight read; resume starts after the last committed page', async () => {
  let blocked, unblock
  const reached = new Promise(resolve => { blocked = resolve })
  const pending = new Promise(resolve => { unblock = resolve })
  const calls = []
  let stall = true
  const client = { async invoke(req) {
    if (req._ === 'getChat') return {last_message:{id:30}}
    calls.push(req.from_message_id)
    if (req.from_message_id === 10) return {messages:[msg(20,'Расскажите')]}
    if (stall) { blocked(); await pending }
    return {messages:[msg(30,'Не интересно')]}
  } }
  const dialog = { id:71, classifyReplies: (row,signal,save) => classifyHistory(client,71,row,signal,save) }
  const db = openJobs(':memory:','alpha',() => ({ isReady:()=>true,connectedDialogs:()=>[dialog] }))
  try {
    db.recordFirst('alpha',71,10,offer)
    const first = db.startDistribution()
    assert.equal(first.id,db.startDistribution().id)
    const finished = db.distributeReplies()
    await reached
    assert.equal(db.stopDistribution(first.id).running,false)
    assert.equal((await finished).stopped,true)
    assert.equal(first.result.replies,1)
    assert.equal(db.chatStatuses('alpha').get('71').automatic,'interested')
    stall = false
    const next = db.startDistribution()
    assert.notEqual(next.id,first.id)
    assert.equal(db.stopDistribution(first.id).running,true)
    const resumed = await db.distributeReplies()
    unblock()
    assert.equal(resumed.replies,1)
    assert.deepEqual(calls,[10,20,20])
    assert.equal(db.chatStatuses('alpha').get('71').automatic,'declined')
  } finally { unblock(); await db.close() }
})

test('live mode classifies the first new reply for its account without loading history', async () => {
  const db = openJobs(':memory:', 'alpha', () => assert.fail('live mode must not load history'))
  const status = (account = 'alpha') => db.chatStatuses(account).get('71')
  try {
    db.addAccount('bravo')
    for (const account of ['alpha','bravo']) db.recordFirst(account, 71, 10, offer)
    db.classifyLiveMessage('alpha', msg(11, 'Интересно'))
    assert.equal(status().automatic, 'waiting')
    db.setAutoDistribution('alpha', true)
    assert.deepEqual(db.summary().accounts.map(item => item.autoDistribute), [true, false])
    db.classifyLiveMessage('bravo', msg(20, 'Не интересно'))
    db.classifyLiveMessage('alpha', msg(2, 'Не интересно'))
    db.classifyLiveMessage('alpha', msg(12, '', false, 'messagePinMessage'))
    db.classifyLiveMessage('alpha', { ...msg(13, 'Не интересно'), chat_id: 72 })
    assert.equal(db.chatStatuses('alpha').has('72'), false)
    assert.equal(status('bravo').automatic, 'waiting')
    assert.equal(status().automatic, 'waiting')
    db.setChatStatus('alpha', '71', 'review')
    db.classifyLiveMessage('alpha', msg(14, 'Не интересно'))
    assert.equal(status().automatic, 'waiting')
    assert.equal(status().manual, 'review')
    db.setChatStatus('alpha', '71', null)
    db.setAutoDistribution('alpha', false)
    db.classifyLiveMessage('alpha', msg(15, 'Не интересно'))
    assert.equal(status().automatic, 'waiting')
    db.setAutoDistribution('alpha', true)
    db.classifyLiveMessage('alpha', msg(16, 'Расскажите'))
    db.classifyLiveMessage('alpha', msg(16, 'Расскажите'))
    db.classifyLiveMessage('alpha', msg(17, 'Не интересно'))
    assert.equal(status().automatic, 'interested')
    assert.throws(() => db.setAutoDistribution('missing', true))
    assert.throws(() => db.setAutoDistribution('bravo', 'true'))
  } finally { await db.close() }
})
