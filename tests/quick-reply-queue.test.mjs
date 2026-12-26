import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

test('personal chat quick replies', async t => {
  const vite = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  })
  t.after(() => vite.close())
  const { useReplySelection, sendReplyQueue, queueIssue } = await vite.ssrLoadModule('/src/telegram/quick-reply-queue.ts')
  const items = Array.from({ length: 7 }, (_, i) => ({ shortcut: 'Шаблон ' + i, text: 'Привет ' + i, images: [] }))
  const target = { operator: 'demo', chatId: '501', replyToId: 141 }
  const signal = new AbortController().signal
  const calls = []
  let failAt = 0
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, '/api/telegram-test/send?account=demo')
    const body = JSON.parse(options.body)
    assert.equal(body.chatId, target.chatId)
    assert.equal(body.confirmed, 'yes')
    calls.push(body)
    if (failAt === calls.length) return Response.json({ error: 'Прервано', sentAttachmentIndexes: [0] }, { status: 400 })
    return Response.json({ phase: 'ready' })
  })

  await t.test('a two-second left hold consumes the release click, short clicks insert and cancelled holds do nothing', t => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const { startHold, cancelHold, select, selected, reset } = useReplySelection()
    const left = { button: 0, isPrimary: true }
    const click = { detail: 1 }
    startHold(items[0], { ...left, button: 2 })
    t.mock.timers.tick(2100)
    assert.deepEqual(selected.value, [])
    startHold(items[0], left)
    t.mock.timers.tick(1999)
    assert.equal(select(items[0], click), false)
    startHold(items[1], left)
    cancelHold()
    t.mock.timers.tick(3000)
    assert.deepEqual(selected.value, [])
    startHold(items[2], left)
    t.mock.timers.tick(2000)
    assert.deepEqual(selected.value, [items[2]])
    cancelHold()
    assert.equal(select(items[2], click), true)
    assert.deepEqual(selected.value, [items[2]])
    for (const i of [0, 6, 1, 4, 3, 5]) { startHold(items[i], left); select(items[i], click) }
    assert.deepEqual(selected.value, [2, 0, 6, 1, 4, 3].map(i => items[i]))
    select(items[0], click)
    select(items[5], click)
    assert.deepEqual(selected.value, [2, 6, 1, 4, 3, 5].map(i => items[i]))
    reset()
    select(items[4], { detail: 0, shiftKey: true })
    assert.deepEqual(selected.value, [items[4]])
    assert.equal(calls.length, 0)
  })

  await t.test('sends six in selection order, waits for each confirmation, keeps attachments separate and quotes once', async t => {
    const original = globalThis.FileReader
    t.after(() => { if (original) globalThis.FileReader = original; else delete globalThis.FileReader })
    globalThis.FileReader = class {
      readAsDataURL() { this.result = 'data:image/png;base64,QQ=='; this.onload() }
    }
    const file = new File(['A'], 'photo.png', {type: 'image/png'})
    const queue = [items[2], { ...items[0], images: [file, file], attachmentMode: 'separate' },
      { ...items[6], images: [file], attachmentMode: 'grouped' }, items[1], items[4], items[3]]
    let count = 0
    await sendReplyQueue(queue, target, signal, async () => {
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(calls.length, ++count)
    })
    assert.equal(count, 6)
    assert.deepEqual(calls.map(c => c.text), queue.map(item => item.text))
    assert.deepEqual(calls.map(c => c.files.length), [0, 2, 1, 0, 0, 0])
    assert.equal(calls[1].attachmentMode, 'separate')
    assert.equal(calls[2].attachmentMode, 'grouped')
    assert.deepEqual(calls.filter(c => c.replyToId).map(c => c.replyToId), [141])
  })

  await t.test('invalid later replies prevent all requests and an error or cancellation stops the queue', async () => {
    calls.length = 0
    assert.ok(queueIssue(items))
    await assert.rejects(sendReplyQueue([items[0], {...items[2],text:'a'.repeat(4097)}], target, signal, async () => {}))
    assert.equal(calls.length, 0)
    failAt = 2
    let count = 0
    await assert.rejects(sendReplyQueue(items.slice(0, 3), target, signal, async () => { count++ }), /Прервано/)
    assert.equal(count, 1)
    assert.equal(calls.length, 2)
    const abort = new AbortController()
    await assert.rejects(sendReplyQueue(items.slice(0, 2), target, abort.signal, async () => abort.abort()), { name: 'AbortError' })
    assert.equal(calls.length, 3)
  })
})
