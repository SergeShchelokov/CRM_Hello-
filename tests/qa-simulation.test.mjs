import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openJobs } from '../server/telegram/jobs.mjs'
import { openSimulation } from '../server/qa-simulation.mjs'
import { telegramTestPlugin } from '../server/telegram/vite-plugin.mjs'
import { Readable } from 'node:stream'

const cards = ['first', 'second'].map((account, i) => ({ account, label: '@' + account, name: 'QA ' + i, id: i+1, avatarId: 0 }))
const catalog = cards.map(({account}, i) => ({ number: 35+i, contacts: Array.from({length:40}, (_, j) =>
  ({batch:35+i, telegram: '@' + account + '_' + j})) }))

test('QA reuses the scheduler, keeps each album in its simulated chat and resumes after the break', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'crm-qa-simulation-'))
  function start() {
    const sim = openSimulation(dir, cards)
    function session(account) {
      return sim.session({ account }, () => work.savedDialogs(account), () => work.chatStatuses(account),
        (id, message, text) => work.recordFirst(account, id, message, text))
    }
    const work = openJobs(join(dir,'queues.sqlite'), 'first', session, sim.now)
    work.rememberBatches(catalog)
    return { work, sim, session, async close() { await work.close(); sim.close() } }
  }
  let run = start()
  try {
    for (const [i, card] of cards.entries()) { run.work.addAccount(card.account); run.work.assign(card.account, 35+i, null) }
    const first = await run.work.openBatchChats('first', 35, catalog)
    assert.equal(first.chatIds.length, 40)
    assert.ok(run.session('first').snapshot().dialogs.every(chat => chat.messages.length === 0))
    const files = ['one.jpg','two.jpg'].map(name => ({ name, photo:true, path:join(dir,name) }))
    run.work.startAssigned(run.work.summary().assignments, catalog, 'QA', '', 0, {files,mode:'grouped'})
    for (let i=0; i<40; i++) await run.work.tick()
    let jobs = run.work.summary().jobs
    assert.deepEqual(jobs.map(job=>job.sent), [20,20])
    assert.ok(jobs.every(job => job.cooldownUntil > Date.now()+29*60_000))
    const chat = run.session('first').snapshot().dialogs.find(row=>row.id===first.chatIds[0])
    assert.deepEqual(chat.messages.map(row=>row.media.name), ['one.jpg','two.jpg'])
    assert.equal(chat.messages[0].albumId,chat.messages[1].albumId)
    assert.equal(chat.messages[0].text,'QA')
    assert.equal(run.session('second').snapshot().dialogs.some(row=>row.id===chat.id), false)
    await run.close()
    run = start()
    for (let i=0; i<2; i++) {
      jobs = run.work.summary().jobs
      if (jobs.some(job=>job.cooldownUntil>run.sim.now())) run.sim.skipRest(jobs)
      for (let j=0; j<40; j++) await run.work.tick()
    }
    assert.deepEqual(run.work.summary().jobs.map(job => [job.sent,job.skipped,job.state,job.uncertain]), [[40,0,'done',[]],[40,0,'done',[]]])
    assert.equal(run.session('second').snapshot().dialogs.length,40)
    assert.ok(run.session('second').snapshot().dialogs.every(row=>row.messages[0].text==='QA'))
  } finally {
    await run.close()
    await rm(dir,{recursive:true,force:true})
  }
})

test('QA HTTP uses public card data and never constructs a live Telegram session or pairs an account', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'crm-qa-http-'))
  const plugin = telegramTestPlugin({}, () => assert.fail('Real Telegram transport constructed'),
    { accounts:cards, open:()=>openSimulation(dir,cards) })
  let middleware
  plugin.configurePreviewServer({ middlewares: { use(fn) { middleware=fn } } })
  async function request(path, body) {
    const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : [])
    Object.assign(req,{url:'/api/telegram-test'+path,method:body?'POST':'GET', headers:{
      host:'127.0.0.1:5196', origin:'http://127.0.0.1:5196', 'content-type':'application/json' }})
    const res = {setHeader(){}, end(data){ this.json=JSON.parse(data) }}
    await middleware(req,res,()=>assert.fail('Unknown route'))
    return res
  }
  try {
    const workspace = (await request('/workspace')).json
    assert.equal(workspace.simulationOffset,0)
    assert.deepEqual(workspace.accounts.map(card=>[card.name,card.profile.name,card.ready]),[['first','QA 0',true],['second','QA 1',true]])
    assert.equal((await request('/pair-account',{ action:'start' })).statusCode,403)
    assert.equal((await request('/change-account',{})).statusCode,403)
    const state = (await request('?account=second')).json
    assert.equal(state.phase, 'ready')
    assert.deepEqual(state.stageFolders.map(tab => [tab.label, tab.status]),
      ['1 этап', '2 этап', '3 этап', 'Дубль'].map(label => [label, 'missing']))
    assert.deepEqual((await request('/chat-folders?account=second')).json, { accountId: 2, folders: [] })
    assert.deepEqual(workspace.jobs,[])
  } finally { await plugin.closePreviewServer(); await rm(dir,{recursive:true,force:true}) }
})

test('QA keeps sections and their photos in one simulated chat message', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'crm-qa-reply-'))
  const sim = openSimulation(dir, cards)
  try {
    const chat = sim.session(cards[0], () => [{chatId: 123}], () => new Map(), () => {})
    const draft = { confirmed: 'yes', chatId: 123, attachmentMode: 'interactive', text: 'Intro\n\nQuestion\nAnswer' }
    const photo = { name: 'one.png', data: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' }
    await chat.send({ ...draft, files: [photo, { ...photo, name: 'two.png' }] })
    await chat.send({ ...draft, files: [] })
    const { messages } = chat.snapshot().dialogs[0]
    assert.equal(messages.length, 2)
    assert.equal(messages[0].sections[1].title, 'Question')
    assert.equal(messages[1].sections[1].text, 'Answer')
    assert.equal(messages[0].photos.length, 2)
    assert.equal(chat.media(123, messages[0].id, 2).media.name, 'two.png')
    assert.equal(chat.media(123, messages[1].id, 1), undefined)
  } finally {
    sim.close()
    await rm(dir, { recursive: true, force: true })
  }
})
