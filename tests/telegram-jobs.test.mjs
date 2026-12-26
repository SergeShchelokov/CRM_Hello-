import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { openJobs } from '../server/telegram/jobs.mjs'
import { saveAttachments, validateAttachmentDraft } from '../server/telegram/session.mjs'

function batch(number, ...names) { return { number,contacts:names.map(telegram => ({telegram})) } }
test('CRM keeps past outreach out of New after a hidden dialog is opened again', async () => {
  const work = openJobs(':memory:', 'operator', () => {})
  try {
    work.rememberContact('operator', 71)
    work.recordFirst('operator', 71, 111, 'test')
    work.forgetDialog('operator', 71)
    assert.equal(work.chatStatuses('operator').has('71'), false)
    work.rememberContact('operator', 71)
    assert.equal(work.chatStatuses('operator').get('71').previousContact, true)
    assert.equal(work.chatStatuses('other').has('71'), false)
    work.rememberContact('operator', 72)
    work.forgetDialog('operator', 72)
    work.rememberContact('operator', 72)
    assert.equal(work.chatStatuses('operator').get('72')?.previousContact, undefined)
  } finally { await work.close() }
})

test('folder-only contacts block duplicate opens, while another account can reserve a free contact after release', async () => {
  const sessions = new Map([['a',{ connectedDialogs: () => [{id:71,usernames:['New_Name']}] }]])
  const work = openJobs(':memory:', 'a', () => {}, Date.now, sessions)
  try {
    assert.throws(() => work.reserveContact('b',71,'old_name'),/другом аккаунте/)
    assert.throws(() => work.reserveContact('b',99,'@new_name'),/другом аккаунте/)
    const first = work.reserveContact('a',72,'free')
    assert.throws(() => work.reserveContact('b',72),/другом аккаунте/)
    first.release()
    work.reserveContact('b',72,'free').release()
  } finally { await work.close() }
})
test('opening batches protects empty chats, aliases and Instagram across accounts, even during lookup', async () => {
  const started = deferred(), resume = deferred()
  const attached = []
  const work = openJobs(':memory:', 'a', account => ({
    connectedDialogs: () => [],
    prepare: async (peer, profile, saved, reopen, options) => {
      const id = peer === 'free' ? 72 : 71
      options.beforeAttach(id)
      if (account === 'a') { started.resolve(); await resume.promise }
      attached.push([account, peer])
      return { id }
    },
  }))
  const source = {number:35, contacts:[{telegram:'@one', instagram:'@Author'}]}
  const other = batch(36,'@ONE','two','renamed','free')
  other.contacts[1].instagram = 'https://www.instagram.com/author/'
  try {
    work.addAccount('b')
    work.assign('a',35,null)
    work.assign('b',36,null)
    const opening = work.openBatchChats('a',35,[source])
    await started.promise
    const expected = { chatIds:['72'], unavailable:0, duplicates:3 }
    assert.deepEqual(await work.openBatchChats('b',36,[other]),expected)
    resume.resolve()
    await opening
    assert.deepEqual(attached,[['b','free'],['a','one']])
    assert.deepEqual(await work.openBatchChats('b',36,[other]),expected)
    assert.throws(() => work.reserveContact('b',71),/другом аккаунте/)
    work.recordAccountNotice('b',{kind:'warning',seconds:60})
    const restricted = await work.openBatchChats('b',36,[other])
    assert.equal(restricted.duplicates,2)
    assert.deepEqual(restricted.drafts.map(d => d.peer), ['renamed','free'])
    work.recordFirst('a',71,111,'test')
    work.forgetDialog('a',71)
    assert.throws(() => work.reserveContact('b',71),/другом аккаунте/)
    assert.throws(() => work.reserveContact('b',99,'one'),/другом аккаунте/)
    assert.throws(() => work.reserveContact('b',99,'other',{instagram:'@author'}),/другом аккаунте/)
    assert.deepEqual(work.savedDialogs('a'),[])
  } finally { resume.resolve(); await work.close() }
})

test('a renamed duplicate is skipped before attach and the next recipient can proceed', async () => {
  const sent = []
  let now = 1000
  const work = openJobs(':memory:', 'a', () => ({
    isReady: () => true,
    prepare: async (peer, p, saved, reopen, options) => {
      const id = peer === 'alias' ? 71 : 72
      options.beforeAttach(id)
      return {id}
    },
    sendFirst: async d => sent.push(d.id),
  }), () => now)
  try {
    work.addAccount('b')
    work.rememberContact('a',71)
    work.assign('b',35,null)
    work.startAssigned(work.summary().assignments,[batch(35,'alias','free')],'test','',1)
    await work.tick()
    now+=5000
    await work.tick()
    assert.deepEqual(sent,[72])
    assert.equal(work.summary().jobs[0].skipped,1)
    assert.deepEqual(work.savedDialogs('b').map(d=>d.chatId),[72])
  } finally { await work.close() }
})
test('picker attributes confirmed chat sends to the source row and matching saved lists only', async () => {
  const work = openJobs(':memory:', 'operator', () => ({
    connectedDialogs: () => [], prepare: async () => ({ id: 71 }),
  }))
  try {
    const row = { number: 1330, batch: 35, telegram: '@first_author' }
    const source = { number: 35, contacts: [row] }
    work.rememberBatches([source,
      { number: -1, contacts: [{ ...row, telegram: '@FIRST_AUTHOR' }, { ...row, number: 1331 }] },
      { number: -2, contacts: [{ ...row, number: 1331 }] },
      { number: -3, contacts: [{ ...row, telegram: '@changed' }] },
    ])
    work.assign('operator', 35, null)
    await work.openBatchChats('operator', 35, [source])
    work.recordFirst('other', 71, 100, 'test')
    assert.deepEqual(work.summary().directSentBatches, [])
    work.recordFirst('operator', 71, 101, 'test')
    const result = work.summary()
    assert.deepEqual(new Set(result.directSentBatches), new Set([35, -1]))
    assert.deepEqual(result.sentBatches, [])
    assert.deepEqual(result.jobs, [])
  } finally { await work.close() }
})

test('local copies show only the chosen sent targets and disappear when the chat is removed', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'crm-local-copies-'))
  const file = join(directory, 'queue.sqlite')
  const jobs = openJobs(file, 'first', () => assert.fail('Local copies must not access Telegram'))
  const fixture = new DatabaseSync(file)
  try {
    fixture.exec(`INSERT INTO campaigns(id,batch,account,text,photo,state,created)
      VALUES (1,36,'first','Исходный текст','','done',2000),(2,37,'second','Другой текст','','done',3000);
      INSERT INTO targets(campaign_id,peer,profile,state,chat_id,local_copy) VALUES
      (1,'selected','{}','sent',101,1),(1,'other','{}','sent',102,0),(1,'failed','{}','skipped',103,1),
      (2,'another','{}','sent',101,1);`)
    const copies = jobs.localBatchCopies('first')
    assert.deepEqual([...copies.keys()], [101])
    assert.deepEqual(copies.get(101), [{ campaignId: 1, batchStartedAt: 2, label: 'Копия из пачки №36', text: 'Исходный текст', links: [] }])
    jobs.forgetDialog('first', 101)
    assert.equal(jobs.localBatchCopies('first').size, 0)
    assert.equal(jobs.localBatchCopies('second').get(101)[0].text, 'Другой текст')
    assert.equal(fixture.prepare('SELECT state FROM targets WHERE peer=?').get('selected').state, 'sent')
  } finally {
    fixture.close()
    await jobs.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('daily count uses unique confirmed recipients and rolls over at midnight in Yekaterinburg', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'crm-daily-count-'))
  const file = join(dir, 'queue.sqlite')
  let time = Date.parse('2026-12-10T18:59:59Z')
  const jobs = openJobs(file, 'first', () => assert.fail('Daily count does not access Telegram'), () => time)
  const fixture = new DatabaseSync(file)
  try {
    const addJob = fixture.prepare("INSERT INTO campaigns(id,batch,account,text,photo,state,created) VALUES (?,?,?,'','','paused',?)")
    addJob.run(1, 35, 'first', time)
    addJob.run(2, 36, 'second', time)
    fixture.exec(`INSERT INTO targets(campaign_id,peer,profile,state,chat_id) VALUES
      (1,'old_handle','{}','sent',101), (2,'new_handle','{}','sent',101),
      (1,'no_id','{}','sent',NULL), (1,'pending','{}','pending',102),
      (1,'skipped','{}','skipped',103), (2,'late','{}','uncertain',104)`)
    assert.equal(jobs.summary().dailySent, 2)
    time += 1000
    assert.equal(jobs.summary().dailySent, 0)
    jobs.control(36, 'sent', 'late', 2)
    assert.equal(jobs.summary().dailySent, 1)
    time += 24 * 60 * 60 * 1000
    assert.equal(jobs.summary().dailySent, 0)
  } finally {
    fixture.close()
    await jobs.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

function deferred() { let resolve; const promise=new Promise(r=>{resolve=r}); return {promise,resolve} }

test('attachment drafts validate both modes and clean up partial uploads', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'batch-draft-'))
  const document = { name:'бриф.pdf', data:'data:application/pdf;base64,YWJj' }
  try {
    for (const mode of ['grouped','separate']) validateAttachmentDraft([document],mode,'Подпись')
    assert.throws(() => validateAttachmentDraft([document],'other',''), {code:'TEST_INPUT'})
    assert.throws(() => validateAttachmentDraft([document],'grouped','a'.repeat(1025)), {code:'TEST_INPUT'})
    const upload = await saveAttachments(directory, [document,document])
    try {
      assert.equal(upload.files.length,2)
      assert.equal(upload.files[0].name,'бриф.pdf')
      assert.equal(upload.files[0].photo,false)
      assert.notEqual(upload.files[0].path,upload.files[1].path)
      assert.equal(readFileSync(upload.files[0].path,'utf8'),'abc')
    } finally { await upload.discard() }
    await assert.rejects(saveAttachments(directory,[document,{...document,data:'invalid'}]), {code:'TEST_INPUT'})
    assert.deepEqual(readdirSync(directory),[])
  } finally { rmdirSync(directory) }
})

test('opening a paused PDF uses its whole list, respects search limits and leaves the queue untouched', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'crm-paused-chats-'))
  const file = join(dir, 'queue.sqlite')
  const prepared = []
  const session = {
    connectedDialogs: () => [{ id: 71, usernames: ['Existing'] }],
    prepare: async peer => {
      prepared.push(peer)
      if (peer === 'limited') throw Object.assign(new Error('Too Many Requests: retry after 60'), { code: 429 })
      return { id: 72 }
    },
    sendFirst: () => assert.fail('Opening chats must never send'),
  }
  let time = 10000
  const jobs = openJobs(file, 'operator', () => session, () => time)
  const fixture = new DatabaseSync(file)
  try {
    fixture.exec(`INSERT INTO campaigns(id,batch,account,text,photo,state,created)
      VALUES(1,-4,'operator','do not send','','paused',1);
      INSERT INTO targets(campaign_id,peer,profile,state) VALUES(1,'limited','{}','pending')`)
    const list = batch(-4, '@existing', '@limited', '@other_name', '@OTHER_NAME')
    list.contacts.push({ telegram: '@review', telegramEvidence: 'КАНАЛ', pdfSource: 'source.pdf', pdfStatus: 'только совпадение ника' })
    jobs.recordAccountNotice('operator', { kind: 'warning', seconds: 60 })
    const before = jobs.summary()
    await assert.rejects(jobs.openBatchChats('other', -4, [list]), /Назначение/)
    const expected = { chatIds: ['71'], unavailable: 0, drafts: [
      { peer: 'limited', channel: false }, { peer: 'other_name', channel: false }, { peer: 'review', channel: true },
    ] }
    assert.deepEqual(await jobs.openBatchChats('operator', -4, [list]), expected)
    assert.deepEqual(prepared, [])
    assert.deepEqual(jobs.summary(), before)
    time += 61000
    const partial = await jobs.openBatchChats('operator', -4, [list])
    assert.deepEqual(partial.drafts, expected.drafts)
    assert.equal(prepared.at(-1), 'limited')
    assert.deepEqual(jobs.summary().jobs, before.jobs)
    assert.equal(fixture.prepare('SELECT state FROM targets').get().state, 'pending')
  } finally {
    fixture.close()
    await jobs.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('opening an assigned batch persists its chats without creating a queue or sending', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'crm-batch-chats-'))
  const file = join(dir, 'queue.sqlite')
  const prepared = []
  const attached = new Map([['operator', new Set()], ['other', new Set()]])
  const session = account => ({
    connectedDialogs: () => [...attached.get(account)].map(id => ({ id })),
    prepare: async peer => {
      prepared.push(peer)
      if (peer === 'missing') throw Object.assign(new Error('USERNAME_NOT_OCCUPIED'), { code: 400 })
      const id = peer === 'first' ? 71 : 72
      attached.get(account).add(id)
      return { id }
    },
    sendFirst: () => assert.fail('Opening chats must never send'),
  })
  const source = batch(35, '@first', '@MISSING', '@FIRST', '@second', '@operator')
  for (const profile of source.contacts) profile.batch = source.number
  let db = openJobs(file, 'operator', session)
  try {
    db.addAccount('other')
    db.assign('operator', 35, null)
    await assert.rejects(db.openBatchChats('other', 35, [source]), /Назначение/)
    await assert.rejects(db.openBatchChats('operator', 36, [source]), /Назначение/)
    assert.deepEqual(await db.openBatchChats('operator', 35, [source]), { unavailable: 1, chatIds: ['71', '72'] })
    assert.deepEqual(prepared, ['first', 'missing', 'second'])
    await db.tick()
    assert.deepEqual(db.summary().jobs, [])
    assert.equal(db.summary().assignments[0].batch, 35)
    await db.close()
    db = openJobs(file, 'operator', session)
    attached.get('operator').delete(72)
    assert.deepEqual(await db.openBatchChats('operator', 35, [source]), { unavailable: 1, chatIds: ['71', '72'] })
    assert.deepEqual(prepared, ['first', 'missing', 'second', 'missing', 'second'])
    assert.deepEqual(db.savedDialogs('operator').map(row => [row.chatId, row.profile.batch]), [[71, 35], [72, 35]])
    assert.deepEqual(db.savedDialogs('other'), [])
    const next = batch(36, '@second', '@other')
    assert.deepEqual(db.assign('other', 36, null).map(row => ({ ...row })), [
      { account: 'operator', batch: 35 }, { account: 'other', batch: 36 },
    ])
    assert.deepEqual(await db.openBatchChats('other', 36, [next]), { unavailable: 0, duplicates: 1, chatIds: [] })
    assert.deepEqual(db.savedDialogs('other'), [])
    assert.equal(prepared.length, 5)
    await db.tick()
    assert.deepEqual(db.summary().jobs, [])
  } finally {
    await db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('assigned queue follows card order, drains each batch and spaces consecutive accounts',async()=>{
  let time = 1000
  const events = []
  const ids = new Map()
  const db = openJobs(':memory:', 'empty', account => ({
    isReady: () => true,
    prepare: async peer => { if (!ids.has(peer)) ids.set(peer, ids.size+1); return { id: ids.get(peer), peer } },
    sendFirst: async ({peer}) => { events.push([account,peer,time]) },
  }), () => time)
  try {
    db.addAccount('first')
    db.addAccount('unused')
    db.addAccount('second')
    db.assign('second',35,null)
    db.assign('first',42,null)
    assert.throws(() => db.assign('unused',35,null,null), /уже изменилось/)
    db.assign('unused',35,null,'second')
    assert.deepEqual(db.summary().assignments.map(row=>row.account),['first','unused'])
    db.assign('second',35,null,'unused')
    assert.deepEqual(db.summary().assignments.map(row=>row.account),['first','second'])
    await db.tick()
    assert.equal(events.length,0)
    const rows = db.summary().assignments
    const catalog = [batch(35,'@third_user'),batch(42,'@first_user','@next_user')]
    assert.throws(() => db.startAssigned([...rows].reverse(),catalog,'hello','',2),/изменился/)
    assert.throws(() => db.startAssigned(rows,[catalog[1]],'hello','',2),/отсутствует/)
    assert.equal(db.summary().jobs.length,0)
    db.startAssigned(rows,catalog,'hello','',2)
    assert.equal(db.summary().assignments.length,0)
    await Promise.all([db.tick(),db.tick()])
    time=2999; await db.tick()
    assert.equal(events.length,1)
    db.control(42,'pause'); time=3000; await db.tick()
    assert.equal(events.length,2)
    assert.equal(db.summary().jobs.find(job => job.batch===42).lastSent,'first_user')
    db.control(42,'resume'); await db.tick()
    time=4999; await db.tick()
    assert.equal(events.length,2)
    time=5000; await db.tick()
    assert.deepEqual(events,[['first','first_user',1000],['second','third_user',3000],['first','next_user',5000]])
    db.assign('unused',42,null)
    assert.equal(db.summary().assignments[0].batch,42)
  } finally { await db.close() }
})

test('assigned batches send 20 in card order and keep separate half-hour deadlines across a restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'crm-batch-turns-'))
  const file = join(dir, 'queues.sqlite')
  const peers = prefix => Array.from({ length: 40 }, (_, i) => prefix + (i + 1))
  const catalog = [batch(35, ...peers('alpha')), batch(36, ...peers('beta'))]
  const sent = []
  let time = 1000
  const session = account => ({
    isReady: () => true,
    prepare: async peer => ({ peer, id: Number(peer.replace(/\D/g, '')) + (account === 'first' ? 100 : 200) }),
    sendFirst: async dialog => { sent.push(dialog.peer) },
  })
  let work = openJobs(file, 'first', session, () => time)
  const job = account => work.summary().jobs.find(item => item.account === account)
  const sendTurn = async () => { for (let i = 0; i < 20; i++) { await work.tick(); time += 1000 } }
  try {
    work.addAccount('second')
    work.assign('second', 36, null)
    work.assign('first', 35, null)
    work.startAssigned(work.summary().assignments, catalog, 'test', '', 1)
    await sendTurn()
    const firstDeadline = time - 1000 + 30 * 60_000
    assert.equal(job('first').cooldownUntil, firstDeadline)
    assert.equal(job('first').lastSent, 'alpha20')
    assert.equal(job('first').sent, 20)
    assert.equal(job('second').sent, 0)
    await sendTurn()
    const secondDeadline = time - 1000 + 30 * 60_000
    assert.equal(job('second').cooldownUntil, secondDeadline)
    assert.deepEqual(sent, [...peers('alpha').slice(0, 20), ...peers('beta').slice(0, 20)])
    work.control(36, 'pause')
    await work.close()
    work = openJobs(file, 'first', session, () => time)
    work.rememberBatches(catalog)
    assert.equal(job('second').state, 'paused')
    assert.equal(job('first').cooldownUntil, firstDeadline)
    time = firstDeadline - 1
    await work.tick()
    assert.equal(sent.length, 40)
    time++
    await sendTurn()
    assert.equal(job('first').state, 'done')
    assert.equal(job('first').cooldownUntil, 0)
    assert.equal(time, secondDeadline)
    await work.tick()
    assert.equal(sent.length, 60)
    work.control(36, 'resume')
    await sendTurn()
    assert.deepEqual(sent.slice(40), [...peers('alpha').slice(20), ...peers('beta').slice(20)])
    assert.equal(job('second').state, 'done')
    assert.deepEqual(work.summary().assignments, [])
  } finally { await work.close(); rmSync(file); rmdirSync(dir) }
})

test('a ready second half waits for the lower card to finish its first turn', async () => {
  let time = 1000
  const sent = []
  const work = openJobs(':memory:', 'first', account => ({
    isReady: () => true,
    prepare: async peer => ({ id: Number(peer.slice(1)) + (account === 'first' ? 0 : 100), peer }),
    sendFirst: async ({ peer }) => { sent.push(peer) },
  }), () => time)
  try {
    const peers = prefix => Array.from({ length: 21 }, (_, i) => prefix + (i + 1))
    work.addAccount('second')
    work.assign('first', 35, null)
    work.assign('second', 36, null)
    const catalog = [batch(35, ...peers('a')), batch(36, ...peers('b'))]
    work.startAssigned(work.summary().assignments, catalog, 'test', '', 1)
    for (let i = 0; i < 21; i++) { await work.tick(); time += 1000 }
    assert.equal(sent.at(-1), 'b1')
    time += 30 * 60_000
    for (let i = 0; i < 20; i++) { await work.tick(); time += 1000 }
    assert.deepEqual(sent.slice(20), [...peers('b').slice(0, 20), 'a21'])
  } finally { await work.close() }
})

test('stop all clears scheduled breaks and assignments and prevents an in-flight lookup from dispatching', async () => {
  const release = deferred(), sent = []
  let holdLookup = false, entered = false, time = 1000
  const work = openJobs(':memory:', 'first', account => ({
    isReady: () => true,
    prepare: async peer => {
      if (account === 'second' && holdLookup) { entered = true; await release.promise }
      return { id: Number(peer.slice(1)), peer }
    },
    sendFirst: async dialog => { sent.push(dialog.peer) },
  }), () => time)
  try {
    const catalog = [batch(35, ...Array.from({ length: 21 }, (_, i) => 'a' + (i + 1))), batch(36, 'b100')]
    work.addAccount('second')
    work.addAccount('third')
    work.assign('first', 35, null)
    work.assign('second', 36, null)
    work.startAssigned(work.summary().assignments, catalog, 'test', '', 1)
    for (let i = 0; i < 20; i++) { await work.tick(); time += 1000 }
    const active = work.summary().jobs.map(job => job.id)
    holdLookup = true
    const pending = work.tick()
    assert.equal(entered, true)
    work.assign('third', 37, null)
    assert.throws(() => work.stopAll(active, []), /изменилась/)
    assert.throws(() => work.stopAll([], work.summary().assignments), /изменилась/)
    work.stopAll(active, work.summary().assignments)
    release.resolve()
    await pending
    time += 31 * 60_000
    await work.tick()
    assert.deepEqual(work.summary().assignments, [])
    assert.ok(work.summary().jobs.every(job => job.state === 'stopped' && job.cooldownUntil === 0))
    assert.equal(sent.length, 20)
    assert.deepEqual(work.summary().jobs.find(job => job.account === 'first').sent, 20)
    work.assign('first', 35, null)
    await work.tick()
    assert.equal(sent.length, 20)
  } finally { release.resolve(); await work.close() }
})

test('only a confirmed recipient counts towards the break, including reconciliation of the twentieth', async () => {
  let time = 1000
  const work = openJobs(':memory:', 'first', () => ({
    isReady: () => true,
    prepare: async peer => {
      if (peer === 'missing') throw new Error('USER_PRIVACY_RESTRICTED')
      return { id: Number(peer.slice(1)), peer }
    },
    sendFirst: async ({peer}) => { if (peer === 'a20') throw new Error('Unconfirmed') },
  }), () => time)
  try {
    const catalog = [batch(35, 'missing', ...Array.from({length:21}, (_, i) => 'a' + (i + 1)))]
    work.assign('first',35,null)
    work.startAssigned(work.summary().assignments, catalog, 'test', '', 1)
    for (let i = 0; i < 21; i++) { await work.tick(); time += 1000 }
    const current = () => work.summary().jobs[0]
    assert.equal(current().sent, 19)
    assert.equal(current().skipped, 1)
    assert.equal(current().lastSent, 'a19')
    assert.equal(current().cooldownUntil, 0)
    work.control(35, 'sent', 'a20')
    const until = time + 30 * 60_000
    assert.equal(current().cooldownUntil, until)
    work.control(35, 'resume')
    time = until - 1
    await work.tick()
    assert.equal(current().sent, 20)
    time++
    await work.tick()
    assert.equal(current().lastSent, 'a21')
  } finally { await work.close() }
})

test('zero interval advances after acknowledgement without waiting for the scheduler heartbeat', async () => {
  const contacts = batch(36, 'alpha', 'beta')
  const first = deferred()
  const events = []
  const work = openJobs(':memory:', 'tester', () => ({
    isReady: () => true,
    prepare: async peer => ({ id: peer === 'alpha' ? 1 : 2, peer }),
    sendFirst: async ({ peer }) => {
      events.push(peer)
      if (peer === 'alpha') await first.promise
    },
  }), () => 1000)
  try {
    work.assign('tester', 36, null)
    const start = seconds => work.startAssigned(work.summary().assignments, [contacts], 'draft', '', seconds)
    assert.throws(() => start(5), /интервал/)
    start(0)
    const pending = work.tick()
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(events, ['alpha'])
    first.resolve()
    await pending
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(events, ['alpha', 'beta'])
    assert.equal(work.summary().jobs[0].state, 'done')
  } finally { first.resolve(); await work.close() }
})

test('a completed mailing keeps its sent marker when assigned to another account', async () => {
  let time = 1000
  const deliveries = []
  const store = openJobs(':memory:', 'first', account => ({
    isReady: () => true,
    prepare: async peer => ({ id: peer === 'one' ? 1 : 2, peer }),
    sendFirst: async ({ peer }) => { deliveries.push([account, peer]) },
  }), () => time)
  try {
    store.addAccount('second')
    store.addAccount('third')
    store.assign('first', 35, null)
    const catalog = [batch(35, 'one', 'two')]
    store.startAssigned(store.summary().assignments, catalog, 'test', '', 2)
    assert.throws(() => store.assign('second', 35, null), /занята/)
    await store.tick()
    store.control(35, 'pause')
    assert.throws(() => store.assign('third', 35, null), /занята/)
    store.assign('second', 36, null)
    assert.equal(store.summary().jobs[0].sent, 1)
    assert.throws(() => store.startAssigned(store.summary().assignments, catalog, 'another', '', 2), /отсутствует в каталоге/)
    store.control(35, 'resume')
    time += 5000
    await store.tick()
    assert.deepEqual(deliveries, [['first','one'],['first','two']])
    assert.equal(store.summary().jobs[0].state, 'done')
    assert.deepEqual(store.summary().assignments.map(row => [row.account,row.batch]), [['second',36]])
    store.assign('third',35,null)
    assert.deepEqual(store.summary().sentBatches, [35])
    assert.equal(store.summary().assignments.find(row => row.account === 'third').batch, 35)
  } finally { await store.close() }
})

test('manual repeat stays on the original account and resumes just its remaining recipients', async () => {
  const catalog = [batch(36, 'one', 'two', '@ONE')]
  const deliveries = []
  let time = 1000
  const work = openJobs(':memory:', 'first', account => ({
    isReady: () => true,
    prepare: async (peer, _profile, knownId) => {
      const id = peer === 'one' ? 11 : 22
      if (deliveries.length >= 2) assert.equal(knownId, id)
      return { id, peer }
    },
    sendFirst: async dialog => { deliveries.push([account, dialog.peer]) },
  }), () => time)
  const start = () => work.startAssigned(work.summary().assignments, catalog, 'test', '', 1)
  const next = async () => { time += 5000; await work.tick() }
  try {
    work.addAccount('second')
    work.assign('first', 36, null)
    start()
    await next()
    await next()
    const original = work.summary().jobs[0]
    assert.equal(original.state, 'done')
    work.assign('second', 36, null)
    await next()
    assert.equal(deliveries.length, 2)
    assert.throws(start, /другом аккаунте/)
    work.assign('first', 36, null)
    start()
    assert.throws(start, /изменился/)
    await next()
    work.control(36, 'stop')
    work.assign('first', 36, null)
    start()
    await next()
    assert.deepEqual(deliveries, [['first','one'], ['first','two'], ['first','one'], ['first','two']])
    assert.deepEqual(work.summary().jobs.map(job => [job.state,job.sent]), [['done',1],['stopped',1],['done',2]])
    work.assign('first', 36, null)
    start()
    await next()
    await next()
    assert.deepEqual(deliveries.slice(4), [['first','one'], ['first','two']])
    assert.equal(work.savedDialogs('first').length, 2)
    assert.deepEqual(work.summary().sentBatches, [36])
  } finally { await work.close() }
})

test('a saved batch can resume only the stopped source recipients and never starts on assignment', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'crm-saved-batch-'))
  const file = join(dir, 'queue.sqlite')
  const delivered = []
  let time = 1000
  const session = () => ({ isReady: () => true,
    prepare: async peer => ({ id: { one: 1, two: 2, three: 3 }[peer], peer }),
    sendFirst: async dialog => { delivered.push(dialog.peer) },
  })
  const work = openJobs(file, 'first', session, () => time)
  try {
    const source = batch(35, 'one', 'two', 'three')
    work.assign('first', 35, null)
    work.startAssigned(work.summary().assignments, [source], 'message', '', 1)
    await work.tick()
    work.control(35, 'stop')
    const raw = new DatabaseSync(file)
    try {
      raw.prepare('INSERT INTO saved_batches(number,name,source_batch,source_round,contacts) VALUES(-1,?,35,0,?)')
        .run('Непопавшие в очередь', JSON.stringify(source.contacts.slice(1)))
    } finally { raw.close() }
    const catalog = [...work.savedBatches(), source]
    assert.equal(catalog[0].contacts.length, 2)
    assert.throws(() => work.assign('first', -12, null))
    work.addAccount('second')
    work.assign('second', -1, null)
    await work.tick()
    assert.deepEqual(delivered, ['one'])
    work.startAssigned(work.summary().assignments, catalog, 'message', '', 1)
    for (let i = 0; i < 2; i++) { time += 2000; await work.tick() }
    assert.deepEqual(delivered, ['one', 'two', 'three'])
    assert.equal(work.summary().jobs[0].state, 'done')
  } finally { await work.close(); rmSync(dir, { recursive: true }) }
})

test('a run with no confirmed delivery leaves the batch available for another account', async () => {
  const deliveries = []
  const store = openJobs(':memory:', 'first', account => ({
    isReady: () => true,
    prepare: async peer => {
      if (account === 'first') throw Object.assign(new Error('USER_PRIVACY_RESTRICTED'), { code: 400 })
      return { id: 1, peer }
    },
    sendFirst: async ({ peer }) => { deliveries.push([account,peer]) },
  }))
  try {
    store.addAccount('second')
    const catalog = [batch(35,'one')]
    store.assign('first',35,null)
    store.startAssigned(store.summary().assignments,catalog,'test','',2)
    await store.tick()
    assert.equal(store.summary().jobs[0].state, 'stopped')
    store.assign('second',35,null)
    store.startAssigned(store.summary().assignments,catalog,'test','',2)
    await store.tick()
    assert.deepEqual(deliveries,[['second','one']])
    store.assign('first',35,null)
    assert.deepEqual(store.summary().sentBatches, [35])
  } finally { await store.close() }
})

test('the historical sent marker requires confirmation for every catalog recipient, including after restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'crm-partial-batch-'))
  const file = join(dir, 'queues.sqlite')
  const catalog = [batch(36,'one','two')]
  const sent = []
  let time = 1
  const session = account => ({
    isReady: () => true,
    prepare: async peer => {
      if (peer === 'two' && account === 'first') throw new Error('USER_IS_BLOCKED')
      return { peer, id: peer === 'one' ? 1 : 2 }
    },
    sendFirst: async dialog => { sent.push([account,dialog.peer]) },
  })
  let work = openJobs(file, 'first', session, () => time)
  try {
    work.addAccount('second')
    work.assign('first',36,null)
    work.startAssigned(work.summary().assignments,catalog,'test','',2)
    await work.tick()
    time += 5000
    await work.tick()
    assert.equal(work.summary().jobs[0].state, 'stopped')
    assert.deepEqual(work.summary().sentBatches, [])
    await work.close()
    const legacy = new DatabaseSync(file)
    legacy.exec("UPDATE campaigns SET state='done' WHERE batch=36")
    legacy.close()
    work = openJobs(file,'first',session,() => time)
    work.rememberBatches(catalog)
    assert.deepEqual(work.summary().sentBatches, [])
    work.assign('second',36,null)
    assert.equal(work.summary().assignments[0].batch,36)
    work.startAssigned(work.summary().assignments,catalog,'test','',2)
    time += 5000
    await work.tick()
    assert.deepEqual(sent,[['first','one'],['second','two']])
    assert.deepEqual(work.summary().sentBatches,[36])
    work.assign('first',36,null)
    assert.equal(work.summary().assignments[0].batch,36)
  } finally { await work.close(); rmSync(file); rmdirSync(dir) }
})

test('a contact reserved by another batch counts only after its confirmed delivery', async () => {
  const ids = new Map([['one',1],['two',2]])
  const work = openJobs(':memory:','first',()=>({
    isReady: () => true, prepare: async peer => ({id:ids.get(peer)}), sendFirst: async () => {},
  }))
  try {
    work.addAccount('second')
    work.enqueue('first',batch(35,'one'),'test','')
    work.control(35,'pause')
    work.enqueue('second',batch(36,'one','two'),'test','')
    await work.tick()
    assert.deepEqual(work.summary().sentBatches,[])
    work.assign('second',36,null)
    work.control(35,'resume')
    await work.tick()
    assert.deepEqual(work.summary().sentBatches.sort(),[35,36])
    assert.deepEqual(work.summary().assignments.map(row => [row.account,row.batch]),[['second',36]])
    work.assign('second',37,36)
  } finally { await work.close() }
})

test('stopping a paused batch advances the assigned queue and persists across restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'crm-queue-stop-'))
  const file = join(dir, 'queue.sqlite')
  let time = 1000
  const events = []
  const session = () => ({
    isReady: () => true,
    prepare: async peer => ({ id: events.length + 1, peer }),
    sendFirst: async dialog => { events.push(dialog.peer) },
  })
  let work = openJobs(file, 'first', session, () => time)
  try {
    work.addAccount('second')
    work.assign('first',35,null)
    work.assign('second',36,null)
    work.startAssigned(work.summary().assignments, [batch(35,'one','two'),batch(36,'three')], 'text','',2)
    await work.tick()
    work.control(35,'pause')
    work.control(35,'stop')
    work.control(35,'stop')
    assert.throws(() => work.control(35,'resume'))
    await work.tick()
    assert.deepEqual(events,['one'])
    time += 5000
    await work.tick()
    assert.deepEqual(events,['one','three'])
    await work.close()
    work = openJobs(file, 'first', session, () => time)
    const stopped = work.summary().jobs.find(job => job.batch === 35)
    assert.equal(stopped.state,'stopped')
    assert.equal(stopped.sent,1)
    assert.equal(work.profiles('first').length,1)
    work.assign('first',37,null)
    work.startAssigned(work.summary().assignments,[batch(37,'four')],'new','',2)
    time += 5000
    await work.tick()
    assert.deepEqual(events,['one','three','four'])
  } finally { await work.close(); rmSync(file); rmdirSync(dir) }
})

test('reassigning a stopped batch cannot transfer contacts already opened by another account', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'crm-reassign-'))
  const file = join(dir, 'queue.sqlite')
  const legacy = new DatabaseSync(file)
  legacy.exec(`CREATE TABLE campaigns(batch INTEGER PRIMARY KEY, account TEXT NOT NULL, text TEXT NOT NULL,
    photo TEXT NOT NULL, state TEXT NOT NULL, created INTEGER NOT NULL);
    CREATE TABLE targets(batch INTEGER NOT NULL, peer TEXT NOT NULL COLLATE NOCASE UNIQUE, profile TEXT NOT NULL,
      state TEXT NOT NULL, chat_id INTEGER, reason TEXT NOT NULL DEFAULT '');
    INSERT INTO campaigns VALUES(35,'first','old','','stopped',1);
    INSERT INTO targets VALUES
      (35,'delivered','{}','sent',11,''),
      (35,'unknown','{}','uncertain',12,''),
      (35,'remaining','{}','pending',13,'');`)
  legacy.close()
  const sent = []
  const work = openJobs(file, 'first', account => ({
    isReady: () => true,
    prepare: async (peer, _profile, id) => ({ peer, id }),
    sendFirst: async (dialog, text) => { sent.push([account, dialog.peer, text]) },
  }))
  try {
    work.addAccount('second')
    work.assign('second', 35, null)
    work.assign('second', 35, 35)
    const assignments = work.summary().assignments
    await work.tick()
    assert.deepEqual(sent, [])
    assert.throws(() => work.startAssigned(assignments, [batch(35,'delivered','unknown','remaining')], 'new', '', 2), /другом аккаунте/)
    await work.tick()
    assert.deepEqual(sent, [])
    assert.deepEqual(work.savedDialogs('first').map(row => row.chatId).sort(), [11,12,13])
    assert.deepEqual(work.savedDialogs('second'), [])
    assert.deepEqual(work.summary().sentBatches, []) // The old unconfirmed recipient still counts.
    work.assign('first', 35, null)
  } finally { await work.close(); rmSync(file); rmdirSync(dir) }
})

test('a stop before dispatch or during a send cannot revive the batch', async () => {
  for (const phase of ['prepare','sent','error','attachment-gap']) {
    const entered = deferred(), release = deferred()
    const delivered = []
    const work = openJobs(':memory:', 'first', () => ({
      isReady: () => true,
      prepare: async () => {
        if (phase === 'prepare') { entered.resolve(); await release.promise }
        return { id: 1 }
      },
      sendFirst: async (_dialog, _text, _photo, _attachments, beforeNextGroup) => {
        entered.resolve()
        if (phase === 'attachment-gap') {
          delivered.push('first')
          try { await beforeNextGroup() }
          catch (error) { error.sentAttachmentIndexes = [0]; throw error }
          delivered.push('second')
        } else {
          await release.promise
          if (phase === 'error') throw new Error('missing confirmation')
          delivered.push('sent')
        }
      },
    }))
    try {
      work.assign('first',35,null)
      work.startAssigned(work.summary().assignments,[batch(35,'one')],'text','',2,
        phase === 'attachment-gap' ? { mode:'separate', files:[{},{}] } : null)
      const tick = work.tick()
      await entered.promise
      work.control(35,'stop')
      work.assign('first',35,null)
      assert.throws(() => work.startAssigned(work.summary().assignments,[batch(35,'one')],'retry','',2), /ещё завершается/)
      release.resolve()
      await tick
      await work.tick()
      assert.equal(work.summary().jobs[0].state,'stopped',phase)
      assert.deepEqual(delivered,phase === 'sent' ? ['sent'] : phase === 'attachment-gap' ? ['first'] : [],phase)
    } finally { release.resolve(); await work.close() }
  }
})

test('parallel accounts, sequential recipients, ten-second spacing, dedupe and pause',async()=>{
  let time=1000
  const gate=deferred(), started=deferred(), events=[]
  const ids=new Map()
  const sessions=name=>({
    isReady:()=>true,
    prepare:async(peer)=>{if(!ids.has(peer)) ids.set(peer,ids.size+1); return {id:ids.get(peer),peer}},
    sendFirst:async(dialog,text,photo)=>{events.push([name,dialog.peer,text,photo]); if(events.length===2) started.resolve(); await gate.promise},
  })
  const work=openJobs(':memory:','alpha',sessions,()=>time)
  try {
    work.addAccount('@beta')
    work.enqueue('alpha',batch(1,'@one','@two'),'hello','')
    work.enqueue('beta',batch(2,'@three','@one'),'photo','test.jpg')
    const tick=work.tick()
    await started.promise
    assert.deepEqual(events.map(e=>e[1]).sort(),['one','three'])
    assert.equal(work.summary().jobs.find(j=>j.batch===1).current,'one')
    const sameTick=work.tick()
    gate.resolve()
    await Promise.all([tick,sameTick])
    assert.equal(work.summary().jobs.find(j=>j.batch===2).total,1)
    assert.deepEqual(events[1],['beta','three','photo','test.jpg'])
    time+=9999;await work.tick();assert.equal(events.length,2)
    work.control(1,'pause');time++;await work.tick();assert.equal(events.length,2)
    work.control(1,'resume');await work.tick();assert.equal(events.length,3)
    assert.equal(work.summary().jobs.find(j=>j.batch===1).state,'done')
    assert.equal(work.profiles('alpha').length,2)
    work.forgetDialog('alpha', ids.get('one'))
    assert.equal(work.savedDialogs('alpha').length, 1)
    assert.equal(work.summary().jobs.find(j => j.batch === 1).sent, 2)
    work.rememberContact('alpha', ids.get('one'))
    assert.equal(work.savedDialogs('alpha').length, 2)
  } finally {gate.resolve();await work.close()}
})

test('Telegram wait is isolated per account, uncertain sends require reconciliation',async()=>{
  let time=10000
  const log=[]
  let failure=new Error('FLOOD_WAIT_35')
  const work=openJobs(':memory:','alpha',account=>({
    isReady:()=>true,prepare:async()=>({id:account==='alpha'?11:22}),
    sendFirst:async()=>{log.push(account); if(account==='alpha' && failure) throw failure},
  }),()=>time)
  try {
    work.addAccount('beta')
    work.enqueue('alpha',batch(1,'@one'),'a','')
    work.enqueue('beta',batch(2,'@two'),'b','')
    await work.tick()
    assert.equal(work.summary().accounts.find(a=>a.name==='alpha').next_at,45000)
    assert.deepEqual(work.summary().accounts.map(a => a.notice), ['warning', null])
    assert.equal(work.summary().jobs.find(j=>j.batch===2).sent,1)
    time=44999;await work.tick();assert.equal(log.length,2)
    time=45000;failure=new Error('UNKNOWN');await work.tick()
    assert.deepEqual(work.summary().accounts.map(a => a.notice), [null, null])
    assert.equal(work.summary().jobs.find(j=>j.batch===1).uncertain.length,1)
    assert.throws(()=>work.control(1,'resume'))
    work.control(1,'sent','one');work.control(1,'resume');await work.tick()
    assert.equal(work.summary().jobs.find(j=>j.batch===1).sent,1)
    assert.equal(log.length,3)
  }finally{await work.close()}
})

test('restart preserves assignments and pauses an unconfirmed send for manual review',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'crm-queue-check-'))
  const file=join(dir,'check.sqlite')
  const offline=()=>({isReady:()=>false})
  let store=openJobs(file,'alpha',offline)
  try {
    store.addAccount('beta')
    store.enqueue('beta',batch(3,'@member'),'text','')
    await store.close()
    const db=new DatabaseSync(file)
    db.exec("UPDATE targets SET state='sending',chat_id=12345 WHERE peer='member'")
    db.close()
    store=openJobs(file,'alpha',offline)
    assert.equal(store.summary().jobs[0].state,'paused')
    assert.equal(store.summary().jobs[0].uncertain[0].peer,'member')
    assert.equal(store.profiles('beta')[0].chatId,12345)
    assert.deepEqual(store.profiles('alpha'),[])
  } finally { await store.close(); rmSync(file); rmdirSync(dir) }
})
