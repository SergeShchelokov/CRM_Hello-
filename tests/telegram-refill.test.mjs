import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openJobs } from '../server/telegram/jobs.mjs'

const batch = (number, count, start = 1) => ({ number, contacts: Array.from({ length: count }, (_, i) =>
  ({ number: i + start, instagram: '@ig' + (i + start), telegram: '@peer' + (i + start) })) })
const template = { files: [{ path: 'mock.jpg' }], mode: 'grouped' }
function fixture(t, { fail = () => {}, resolve = id => id, disk = false, ready = () => true } = {}) {
  let time = 10000
  const dir = disk && mkdtempSync(join(tmpdir(), 'refill-test-'))
  const calls = []
  const open = () => openJobs(dir ? join(dir, 'test.sqlite') : ':memory:', 'izumrudov', account => ({
    isReady: ready,
    prepare: async (peer, profile) => ({ id: resolve(Number(peer.slice(4))), peer, profile }),
    sendFirst: async (dialog, text, photo, files) => {
      calls.push({ account, ...dialog, time, text, files })
      fail(dialog.id)
    },
  }), () => time)
  let db = open()
  db.addAccount('second')
  db.saveIdentity('tg-123', { usernames: ['skolkovo_tmd'], label: '@skolkovo_tmd', id: 123 })
  const names = ['tg-123', 'second']
  t.after(async () => { await db.close(); if (dir) rmSync(dir, { recursive:true, force:true }) })
  return {
    get db() { return db }, calls, names,
    start: (catalog, accounts = names) => db.startRefill(accounts, catalog, 50, 'template', template),
    async tick(ms = 3000) { time += ms; await db.tick() },
    async restart() { await db.close(); db = open() },
  }
}

test('refill counts confirmations across numbered batches, rests at 20 and transfers the actual next row at 40', async t => {
  const f = fixture(t, { disk:true, fail(id) {
    if (id <= 13 || [41, 44, 49].includes(id)) throw new Error('USER_PRIVACY_RESTRICTED')
  } })
  const catalog = [batch(53,40,81), batch(49,40,301), batch(50,40), batch(51,40,41), { ...batch(52,40,201), name:'service' }]
  assert.throws(() => f.start(catalog, ['izumrudov', 'second']), /аккаунт/)
  f.start(catalog)
  assert.equal(f.calls.length, 0)
  await Promise.all([f.db.tick(), f.db.tick()])
  await f.tick(2999)
  assert.equal(f.calls.length, 1)
  await f.tick(1)
  for(let i=2;i<33;i++) await f.tick()
  assert.equal(f.db.summary().refill.accounts[0].sent,20)
  await f.restart()
  await f.tick(1800000-1)
  assert.equal(f.calls.length,33)
  await f.tick(1)
  for(let i=34;i<56;i++) await f.tick()
  assert.equal(f.db.summary().refill.accounts[0].sent,40)
  assert.equal(f.calls.at(-1).id,56)
  await f.tick(2999)
  assert.equal(f.calls.length,56)
  await f.tick(1)
  assert.equal(f.calls.at(-1).account,'second')
  assert.equal(f.calls.at(-1).id,57)
  for(let i=1;i<=19;i++) await f.tick()
  await f.tick(1800000)
  for(let i=1;i<=21;i++) await f.tick()
  assert.equal(f.calls.length,96)
  assert.deepEqual(f.calls.map(c=>c.id),Array.from({length:96},(_,i)=>i+1))
  assert(f.calls.every((c,i)=>c.account===(i<56?'tg-123':'second') && c.text==='template' && c.files.mode==='grouped'))
  assert.deepEqual(f.db.summary().refill.accounts.map(a=>a.sent),[40,40])
  assert.equal(f.db.summary().refill.state,'done')
  assert.equal(f.db.profiles('second').find(row=>row.chatId===81).profile.batch,53)
})

test('refill excludes prior contacts, refusals, duplicates and sender identities; stops on depletion', async t => {
  const f = fixture(t, { resolve: id => id === 4 ? 1 : id })
  f.db.assign('second',49,null)
  f.db.startAssigned(f.db.summary().assignments,[batch(49,1)],'previous','',3)
  await f.tick()
  f.db.setChatStatus('second','3','declined')
  const source = batch(50,8)
  source.contacts[1].instagram = 'https://www.instagram.com/IG1/'
  source.contacts[4].telegram = '@IZUMRUDOV'
  source.contacts[5].telegram = '@peer7'
  source.contacts[7].telegram = '@skolkovo_tmd'
  f.start([source])
  for(let i=0;i<10;i++) await f.tick()
  assert.deepEqual(f.calls.map(c=>c.id),[1,7])
  assert.equal(f.db.summary().refill.state,'exhausted')
  assert.deepEqual(f.db.summary().refill.accounts.map(a=>a.sent),[1,0])
})

test('uncertain delivery, stop and a Telegram restriction cannot trigger automatic replacement sends', async t => {
  const f = fixture(t,{fail(id){ if(id===1) throw new Error('timeout'); if(id===2) throw new Error('PEER_FLOOD') }})
  f.start([batch(50,1),batch(51,10,2)])
  await f.tick()
  await f.tick()
  assert.equal(f.calls.length,1)
  assert.throws(()=>f.db.control(50,'resume'),/проверьте/)
  f.db.control(50,'sent','peer1')
  assert.equal(f.db.summary().refill.accounts[0].sent,1)
  await f.tick()
  assert.equal(f.calls.length,1)
  f.db.control(51,'resume')
  await f.tick()
  await f.tick()
  assert.equal(f.db.summary().refill.state,'paused')
  assert.equal(f.calls.length,2)
  f.db.stopAll(f.db.summary().jobs.map(j=>j.id),[])
  await f.tick(3600000)
  assert.equal(f.calls.length,2)
  assert.equal(f.db.summary().refill.state,'stopped')
})

test('stopping clears queue occupancy but preserves Telegram restrictions and never starts a send', async t => {
  const f = fixture(t, {fail() { throw new Error('FLOOD_WAIT_90') }})
  const list = [batch(50, 2)]
  f.start(list)
  await f.tick()
  assert.deepEqual(f.db.summary().queuedBatches, [50])
  const before = f.db.summary().accounts.find(a => a.name === 'tg-123')
  f.db.control(50, 'stop')
  assert.deepEqual(f.db.summary().queuedBatches, [])
  assert.deepEqual(f.db.summary().reservedBatches, [50])
  assert.throws(() => f.db.assign('second', 50, null), /занята/)
  assert.deepEqual(f.db.summary().accounts.find(a => a.name === 'tg-123'), before)
  await f.tick(91000)
  assert.deepEqual(f.db.summary().reservedBatches, [])
  assert.equal(f.calls.length, 1)
})

test('a Telegram pause reserves only its batch; manual work and the resumed refill stay disjoint', async t => {
  let limited = true
  const f = fixture(t, { fail(id) {
    if (id === 1 && limited) throw new Error('FLOOD_WAIT_35')
  } })
  const catalog = [batch(50,2), batch(51,2,3), batch(52,1,5)]
  f.start(catalog)
  await f.tick()
  const paused = f.db.summary().jobs[0]
  assert.equal(paused.state, 'paused')
  assert.deepEqual(f.db.summary().reservedBatches, [50])
  assert.throws(() => f.db.assign('second', 50, null), /занята/)
  assert.throws(() => f.db.assign('tg-123', 51, null), /очереди/)
  assert.throws(() => f.db.enqueue('second', catalog[0], 'other', ''), /занята/)
  f.db.addAccount('third')
  const stale = f.db.assign('second', 51, null, null)
  f.db.assign('third', 51, null, 'second')
  assert.throws(() => f.db.startAssigned(stale, catalog, 'other', '', 3), /изменился/)
  const assigned = f.db.summary().assignments
  f.db.startAssigned(assigned, catalog, 'other', '', 3)
  await f.tick()
  assert.equal(f.calls.at(-1).account,'third')
  assert.equal(f.calls.at(-1).id,3)
  assert.equal(f.calls.at(-1).text,'other')
  assert.equal(f.db.summary().refill.state, 'paused')
  assert.throws(() => f.db.control(50,'resume'), /предупреждение/)
  const ids = f.db.summary().jobs.map(job => job.id)
  f.db.stopAll(ids, [], { pauseOnly:true })
  await f.tick(40000)
  assert.equal(f.calls.length,2)
  assert(f.db.summary().jobs.every(job => job.state === 'paused'))
  f.db.control(51, 'resume')
  await f.tick()
  assert.deepEqual(f.db.summary().jobs.find(job => job.batch === 50), paused)
  limited = false
  f.db.control(50, 'resume')
  for (let i=0; i<6; i++) await f.tick()
  assert.deepEqual(f.calls.slice(1).map(c => [c.account,c.id]), [
    ['third',3],['third',4],['tg-123',1],['tg-123',2],['tg-123',5],
  ])
  assert.deepEqual(f.db.summary().refill.accounts.map(a=>a.sent), [3,0])
})

test('independent queues protect reserved contacts, including the unprocessed part of the paused batch', async t => {
  const f = fixture(t, { resolve: id => id === 10 ? 3 : id })
  f.start([batch(50,2),batch(51,1,3),batch(52,1,4)])
  f.db.control(50,'pause')
  const manual = batch(60,2)
  manual.contacts.push({telegram:'@peer9',instagram:'@IG2'}, ...batch(60,1,10).contacts)
  f.db.assign('second',60,null)
  f.db.startAssigned(f.db.summary().assignments,[manual],'manual','',3)
  for(let i=0;i<4;i++) await f.tick()
  assert.deepEqual(f.calls.map(c => c.peer), ['peer10'])
  f.db.control(50,'resume')
  for(let i=0;i<6;i++) await f.tick()
  assert.deepEqual(f.calls.map(c => c.id), [3,1,2,4])
})

test('assignments on offline accounts are retained and an unavailable head cannot stall the next queue', async t => {
  const offline = new Set(['offline'])
  const sent = []
  const db = openJobs(':memory:', 'first', account => ({
    isReady: () => !offline.has(account), prepare: async peer => ({ id:Number(peer.slice(4)), peer }),
    sendFirst: async ({peer}) => sent.push([account,peer]),
  }))
  t.after(() => db.close())
  db.addAccount('second')
  db.addAccount('offline')
  db.assign('first',50,null)
  db.assign('second',51,null)
  db.assign('offline',52,null)
  const rows = db.summary().assignments
  db.startAssigned(rows.slice(0,2),[batch(50,1), batch(51,1,2)],'test','',3)
  offline.add('first')
  await db.tick()
  assert.deepEqual(sent,[['second','peer2']])
  assert.deepEqual(db.summary().assignments,rows.slice(2))
})

test('refill leaves a draft alone and a standalone queue runs during the pause', async t => {
  const f = fixture(t)
  f.start([batch(50,1),batch(51,1,2),batch(52,1,3)])
  f.db.control(50,'pause')
  f.db.assign('second',51,null)
  f.db.addAccount('third')
  f.db.enqueue('third',batch(60,1,7),'standalone','')
  await f.tick()
  assert.deepEqual(f.calls.map(c=>c.id),[7])
  f.db.control(50,'resume')
  await f.tick()
  await f.tick()
  assert.deepEqual(f.calls.map(c=>c.id),[7,1,3])
  assert.deepEqual(f.db.summary().assignments.map(row=>row.batch),[51])
})

test('a Telegram restriction survives stop-all and cannot be bypassed via another account', async t => {
  const f = fixture(t, { fail() { throw new Error('PEER_FLOOD') } })
  f.start([batch(50,2)])
  await f.tick()
  const [job] = f.db.summary().jobs
  f.db.stopAll([job.id],[])
  assert.throws(() => f.db.assign('second',50,null), /занята/)
  assert.throws(() => f.db.enqueue('second',batch(60,1,2),'other',''), /нет новых/)
  await f.tick()
  assert.equal(f.calls.length,1)
})

test('one card refills to exactly 40 without touching a paused shared run, even after restart', async t => {
  const f = fixture(t, { disk: true, fail(id) { if (id === 12) throw Error('USER_PRIVACY_RESTRICTED') } })
  const catalog = [batch(50,2),batch(56,12,3),batch(57,40,15)]
  f.start(catalog)
  f.db.control(50, 'pause')
  const paused = f.db.summary().jobs[0]
  const start = (name, n) => f.db.startRefill([name],catalog,n,'new',template,{account:name})
  assert.throws(()=>start('second',50),/занята/)
  assert.throws(()=>start('tg-123',56))
  assert.throws(()=>start('izumrudov',56))
  assert.throws(()=>start('',56))
  const runId = start('second',56)
  assert.equal(runId,2)
  assert.throws(()=>start('second',57))
  await f.tick()
  await f.tick(2999)
  assert.equal(f.calls.length,1)
  await f.tick(1)
  for (let i=2;i<21;i++) await f.tick()
  assert.equal(f.db.summary().refill.accounts[0].sent,20)
  await f.restart()
  await f.tick(1799999)
  assert.equal(f.calls.length,21)
  await f.tick(1)
  for (let i=0;i<24;i++) await f.tick()
  const result = f.db.summary()
  assert.deepEqual(result.jobs.find(job=>job.id===paused.id),paused)
  assert.equal(result.refills.find(run=>run.id===1).state,'paused')
  assert.equal(result.refill.state,'done')
  assert.deepEqual(result.refill.accounts,[{account:'second', sent:40, skipped:1, lastSent:'peer43'}])
  assert.deepEqual(f.calls.map(c=>c.id),Array.from({length:41},(_,i)=>i+3))
  assert(f.calls.every(c=>c.account==='second' && c.text==='new' && c.files.mode==='grouped'))
  f.db.control(50,'resume')
  await f.tick()
  await f.tick()
  await f.tick()
  assert.deepEqual(f.calls.slice(-3).map(c=>c.id),[1,2,44])
})

test('independent refills protect other queues and historical skips; a warning never switches senders',async t=>{
  const f = fixture(t)
  f.db.addAccount('third')
  f.db.enqueue('second',batch(46,1,7),'initial','')
  f.db.control(46,'pause')
  f.db.assign('third',51,null)
  const list=[batch(50,2),batch(51,2,3),batch(52,3,5),batch(53,1,8)]
  const launch=(name,start)=>f.db.startRefill([name],list,start,'single',null,{account:name})
  assert.throws(()=>launch('third',51))
  assert.throws(()=>launch('second',52))
  launch('tg-123',50)
  f.db.assign('third',null,51)
  list[2].contacts.unshift({telegram:'@peer2',instagram:'@duplicate'}, {telegram:'@peer30',instagram:'@ig1'})
  launch('third',52)
  await f.tick()
  f.db.recordAccountNotice('tg-123',{kind:'spam'})
  await f.tick()
  await f.tick()
  await f.tick()
  assert.deepEqual(f.calls.map(c=>[c.account,c.id]),[['tg-123',1],['third',5],['third',6],['third',8]])
  assert.equal(f.db.summary().jobs.find(j=>j.batch===50).state,'paused')
  assert.throws(()=>f.db.control(50,'resume'),/предупреждение/)
  assert.deepEqual(f.db.summary().reservedBatches.sort(),[46,50])
})

test('individual refill skips previously unavailable rows, aliases, refusals and confirmed recipients', async t=>{
  const f = fixture(t,{resolve:id=>id===4?1:id,fail(id){if(id===2)throw Error('USER_PRIVACY_RESTRICTED')}})
  f.db.assign('second',49,null)
  f.db.startAssigned(f.db.summary().assignments,[batch(49,2)],'initial','',3)
  await f.tick()
  await f.tick()
  await f.tick()
  f.db.setChatStatus('second','3','declined')
  f.db.startRefill(['second'],[batch(56,4),batch(57,1,5)],56,'one',null,{account:'second'})
  for(let i=0;i<7;i++)await f.tick()
  assert.deepEqual(f.calls.map(c=>c.id),[1,2,5])
  assert.equal(f.db.summary().refill.accounts[0].sent,1)
  assert.equal(f.db.summary().refill.state,'exhausted')
})

test('two separate queues recheck shared future rows and existing outgoing history before dispatch', async t => {
  let time = 5000
  const sent = []
  const db = openJobs(':memory:','first',account=>({
    isReady:()=>true,
    prepare:async peer=>({id:Number(peer.slice(4)),peer,snapshot:()=>({messages:peer==='peer3'?[{outgoing:true}]:[]})}),
    sendFirst:async ({peer})=>sent.push([account,peer]),
  }),()=>time)
  t.after(()=>db.close())
  db.addAccount('second')
  const list = [batch(56,1,1),batch(57,1,2),batch(58,2,3)]
  db.startRefill(['first'],list,56,'one',null,{account:'first'})
  db.startRefill(['second'],list,57,'two',null,{account:'second'})
  db.control(56,'pause')
  for(let i=0;i<4;i++){time+=3000;await db.tick()}
  assert.deepEqual(sent,[['second','peer2'],['second','peer4']])
  db.control(56,'resume')
  for(let i=0;i<4;i++){time+=3000;await db.tick()}
  assert.deepEqual(sent,[['second','peer2'],['second','peer4'],['first','peer1']])
  assert(db.summary().refills.every(r=>r.state==='exhausted'))
})

test('only the reviewed old badge is tolerated, a new notice pauses and progress goes only to Saved Messages', async t => {
  const reports = [], sends = []
  let time = 10000
  const work = openJobs(':memory:', 'izumrudov', account => ({
    isReady: () => true,
    prepare: async peer => ({ id:Number(peer.slice(4)), peer }),
    sendFirst: async ({peer}) => sends.push([account,peer]),
    sendSavedNote: async text => reports.push([account,text]),
  }), () => time)
  t.after(() => work.close())
  work.addAccount('skolkovo_tmd')
  work.saveIdentity('pr', { id:984, usernames:['pr_skolkovo'], label:'@pr_skolkovo' })
  work.recordAccountNotice('pr', {kind:'spam'})
  work.startRefill(['skolkovo_tmd','pr'], [batch(50,46)], 50, 'draft', null, { notifySelf:true, knownWarning:'@pr_skolkovo' })
  async function tick(ms = 3000) { time += ms; await work.tick() }
  for (let i=0;i<20;i++) await tick()
  await tick()
  assert.equal(sends.length,20)
  assert.match(reports.at(-1)[1],/Пауза/)
  await tick(1800000)
  for (let i=0;i<20;i++) await tick()
  assert.deepEqual(sends.at(-1),['pr','peer41'])
  work.recordAccountNotice('pr', {kind:'spam'})
  await tick()
  await tick()
  assert.equal(sends.length,41)
  assert.equal(work.summary().refill.state,'paused')
  assert.match(reports.at(-1)[1],/предупреждение/)
  assert(reports.every(([account])=>account==='izumrudov'))
  assert.throws(()=>work.control(50,'resume'),/предупреждение/)
})


test('one-time continuation survives restart and finishes only the remaining three or six distinct recipients', async t => {
  for (const sent of [37,34]) {
    let limited = true
    let connected = true
    const f = fixture(t, { disk:true, ready: () => connected, fail(id) {
      if (limited && id === sent+1) throw new Error('FLOOD_WAIT_45')
      if (id === sent+2) throw new Error('USER_PRIVACY_RESTRICTED')
    } })
    const name = 'second'
    f.db.startRefill([name], [batch(62,sent+2),batch(63,40,sent+3)],62,'first',null,{account:name})
    for (let i=0;i<=sent;i++) await f.tick(i===20 ? 1800000 : 3000)
    const job = f.db.summary().jobs[0]
    assert.equal(job.state,'paused')
    assert.equal(f.db.summary().refill.accounts[0].sent,sent)
    const deadline = f.db.accounts().find(a=>a.name===name).waitUntil
    assert.ok(deadline>0)
    assert.throws(()=>f.db.control(62,'schedule',undefined,job.id+1),/изменился/)
    f.db.control(62,'schedule',undefined,job.id)
    assert.equal(f.db.summary().jobs[0].resumeAfter,deadline)
    assert.throws(()=>f.db.control(62,'resume'),/предупреждение/)
    limited = false
    await f.restart()
    assert.equal(f.db.summary().jobs[0].resumeAfter,deadline)
    await f.tick(44999)
    assert.equal(f.calls.length,sent+1)
    assert.equal(f.db.summary().jobs[0].state,'paused')
    connected = false
    await f.tick(1)
    assert.equal(f.calls.length,sent+1)
    assert.equal(f.db.summary().jobs[0].resumeAfter,deadline)
    connected = true
    await f.tick(1000)
    assert.equal(f.db.summary().jobs[0].resumeAfter,0)
    for (let i=0;i<10;i++) await f.tick()
    const end = f.db.summary().refill
    assert.equal(end.state,'done')
    assert.equal(end.accounts[0].sent,40)
    assert.equal(end.accounts[0].skipped,1)
    const ok=f.calls.filter((c,i)=>i!==sent && c.id!==sent+2)
    assert.equal(ok.length,40)
    assert.equal(new Set(ok.map(m=>m.id)).size,40)
    assert.ok(ok.every(m=>m.account===name && m.text==='first'))
    assert.ok(ok.slice(1).every((m,i)=>m.time-ok[i].time>=3000))
  }
})

test('manual pauses, global pause, stop and fresh warnings cancel scheduled continuation',async t=>{
  for(const cancel of ['pause','stop','all','spam','new-wait','no-opt-in']){
    const f=fixture(t)
    f.db.startRefill(['second'],[batch(62,4)],62,'first',null,{account:'second'})
    f.db.recordAccountNotice('second',{kind:'warning',seconds:60})
    const job=f.db.summary().jobs[0]
    if(cancel!=='no-opt-in')f.db.control(62,'schedule',undefined,job.id)
    if(cancel==='all')f.db.stopAll([job.id],[],{pauseOnly:true})
    if(cancel==='spam')f.db.recordAccountNotice('second',{kind:'spam'})
    if(cancel==='new-wait')f.db.recordAccountNotice('second',{kind:'warning',seconds:90})
    if(cancel==='stop'||cancel==='pause')f.db.control(62,cancel,undefined,job.id)
    await f.tick(100000)
    assert.equal(f.calls.length,0,cancel)
    assert.equal(f.db.summary().jobs[0].resumeAfter,0,cancel)
  }
})

test('a different paused account stays paused, and an early clear never shortens the wait',async t=>{
  const f=fixture(t)
  f.db.startRefill(f.names,[batch(55,3)],55,'other')
  f.db.recordAccountNotice('tg-123',{kind:'warning',seconds:30})
  assert.throws(()=>f.db.control(55,'schedule',undefined,f.db.summary().jobs[0].id))
  f.db.startRefill(['second'],[batch(62,5,10)],62,'first',null,{account:'second'})
  f.db.recordAccountNotice('second',{kind:'warning',seconds:60})
  const job=f.db.summary().jobs.find(j=>j.batch===62)
  f.db.control(62,'schedule',undefined,job.id)
  f.db.recordAccountNotice('second',{kind:'cleared'})
  await f.tick(59999)
  assert.equal(f.calls.length,0)
  await f.tick(1)
  assert.deepEqual(f.calls.map(c=>c.account),['second'])
  assert.equal(f.db.summary().jobs.find(j=>j.batch===55).state,'paused')
})

test('no automatic continuation for indefinite restrictions or an uncertain previous delivery', async t=>{
  for (const uncertain of [false,true]){
    const f=fixture(t,{fail(){throw new Error('connection lost')}})
    f.db.startRefill(['second'],[batch(63,1)],63,'first',null,{account:'second'})
    if (uncertain) await f.tick()
    f.db.recordAccountNotice('second',uncertain?{kind:'warning',seconds:30}:{kind:'spam'})
    assert.throws(()=>f.db.control(63,'schedule',undefined,f.db.summary().jobs[0].id))
    await f.tick(40000)
    assert.equal(f.calls.length,Number(uncertain))
  }
})

test('a stopped group stays stopped when its sender schedules a separate refill after a timed wait', async t => {
  const f = fixture(t,{disk:true, fail(id){ if(id===1) throw Error('USER_PRIVACY_RESTRICTED') }})
  const catalog = [batch(55,3),batch(56,1),batch(57,3,4),batch(69,50,7)]
  f.db.rememberBatches(catalog)
  f.db.enqueue('second',batch(46,1),'before','')
  await f.tick()
  await f.tick(10000)
  f.db.startRefill(f.names,catalog,55,'first',template)
  const old = f.db.summary().jobs[0]
  f.db.recordAccountNotice('tg-123',{kind:'warning',seconds:60})
  const schedule = () => f.db.control(55,'scheduleRefill',undefined,old.id)
  assert.throws(schedule)
  f.db.control(55,'stop',undefined,old.id)
  f.db.startRefill(['second'],catalog,57,'other',null,{account:'second'})
  f.db.recordAccountNotice('second',{kind:'warning',seconds:3600})
  const separate = f.db.summary().jobs[0]
  f.db.control(57,'schedule',undefined,separate.id)
  assert.throws(()=>f.db.control(55,'scheduleRefill'))
  assert.throws(()=>f.db.control(55,'scheduleRefill',undefined,old.id+1))
  assert.deepEqual(f.db.refillAccounts('tg-123'),[])
  schedule()
  assert.throws(schedule)
  const waiting=f.db.summary()
  assert.equal(waiting.refills.length,3)
  assert.equal(waiting.refill.batch,69)
  assert.deepEqual(waiting.refill.accounts.map(row=>row.account),['tg-123'])
  const job=waiting.jobs[0]
  assert.equal(job.state,'paused')
  assert.equal(job.resumeAfter,f.db.accounts().find(row=>row.name==='tg-123').waitUntil)
  assert.throws(()=>f.db.control(69,'resume',undefined,job.id))
  await f.restart()
  await f.tick(59999)
  assert.equal(f.calls.length,1)
  for(let i=0;i<21;i++) await f.tick()
  assert.equal(f.calls.length,21)
  await f.tick(1800000)
  for(let i=0;i<25;i++) await f.tick()
  const after=f.db.summary()
  assert.equal(after.refill.state,'done')
  assert.equal(after.refill.accounts[0].sent,40)
  assert.equal(after.refills.find(r=>r.id===1).state,'stopped')
  assert.deepEqual(after.jobs.find(j=>j.id===separate.id),waiting.jobs.find(j=>j.id===separate.id))
  assert.deepEqual(f.calls.slice(1).map(c=>c.id),Array.from({length:40},(_,i)=>i+7))
  assert.ok(f.calls.slice(1).every(c=>c.account==='tg-123' && c.text==='first' && c.files.mode==='grouped'))
})

test('a separate deferred refill requires a timed warning, no ambiguous delivery and no previous success', async t=>{
  for (const reason of ['spam','expired','sent','unknown','empty']) {
    const f=fixture(t,{fail(){if(reason==='unknown')throw Error('connection lost')}})
    const list=reason==='empty'?[batch(55,1)]:[batch(55,2),batch(69,5,3)]
    f.db.rememberBatches(list)
    f.db.startRefill(f.names,list,55,'first')
    if(reason==='sent'||reason==='unknown')await f.tick()
    const old=f.db.summary().jobs[0]
    f.db.recordAccountNotice('tg-123',reason==='spam'?{kind:'spam'}:{kind:'warning',seconds:60})
    f.db.control(55,'stop',undefined,old.id)
    if(reason==='expired')await f.tick(61000)
    assert.throws(()=>f.db.control(55,'scheduleRefill',undefined,old.id),undefined,reason)
    assert.equal(f.db.summary().refills.length,1)
    assert.equal(f.db.summary().jobs[0].state,'stopped')
  }
})

test('legacy timed refills keep their mode across migration, restart and batch handoff; new refills defer history',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'crm-history-'))
  const file=join(dir,'db.sqlite')
  let now=10000
  const calls=[]
  const open=()=>openJobs(file,'first',account=>({
    isReady:()=>true,
    prepare:async(peer,profile,id,reopen,options)=>{
      calls.push([account,peer,!!options?.deferHistory])
      return {id:Number(peer.slice(4))}
    },
    sendFirst:async()=>{},
  }),()=>now)
  let db=open()
  t.after(async()=>{await db.close();rmSync(dir,{recursive:true,force:true})})
  const start=(account,n)=>db.startRefill([account],[batch(n,1,n),batch(n+1,1,n+1)],n,'hello',null,{account})
  start('first',62)
  db.recordAccountNotice('first',{kind:'warning',seconds:60})
  const old=db.summary().jobs[0]
  db.control(62,'schedule',undefined,old.id)
  const before=db.summary().jobs[0]
  await db.close()
  const previous=new DatabaseSync(file)
  previous.exec('ALTER TABLE campaigns DROP COLUMN defer_history')
  previous.close()
  db=open()
  assert.deepEqual(db.summary().jobs[0],before)
  db.addAccount('second')
  start('second',68)
  db.recordAccountNotice('second',{kind:'warning',seconds:120})
  db.control(68,'schedule',undefined,db.summary().jobs[0].id)
  await db.close()
  db=open()
  now+=59999;await db.tick()
  assert.equal(calls.length,0)
  now+=1;await db.tick();now+=3000;await db.tick()
  now+=57000;await db.tick();now+=3000;await db.tick()
  assert.deepEqual(calls,[['first','peer62',false],['first','peer63',false],['second','peer68',true],['second','peer69',true]])
})

test('a matching Instagram in the same batch is skipped before another Telegram lookup', async t=>{
  const seen=[]
  let now=10000
  const db=openJobs(':memory:','first',account=>({
    isReady:()=>true,
    prepare:async peer=>{seen.push([account,peer]);return {id:202}},
    sendFirst:async()=>{},
  }),()=>now)
  t.after(()=>db.close())
  db.enqueue('first',{number:52,contacts:[{telegram:'@alan',instagram:'@ig_alan'}, {telegram:'@alan2',instagram:'https://instagram.com/IG_ALAN/'}]},'hello','')
  await db.tick()
  now+=10000
  await db.tick()
  assert.equal(db.summary().jobs[0].skipped,1)
  assert.deepEqual(seen,[['first','alan']])
})
