import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { createServer } from 'vite'
import { fileURLToPath } from 'node:url'

test('chat sends share the batch interval per account and stop before the next request', async t => {
  const vite = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  })
  t.after(() => vite.close())
  const { telegramTestRequest: request, sendIntervalSeconds: seconds } = await vite.ssrLoadModule('/src/telegram/api.ts')
  const { sendReplyQueue } = await vite.ssrLoadModule('/src/telegram/quick-reply-queue.ts')
  const calls = []
  let now = 0
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.mock.method(performance, 'now', () => now)
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const { chatId } = JSON.parse(options.body)
    calls.push([chatId, now])
    return Response.json({ skippedFolderRecipient: chatId === 'skip' })
  })
  function tick(ms) { now += ms; t.mock.timers.tick(ms) }
  const send = (chatId, account = 'demo', signal) => request('send', { chatId }, account, signal)
  assert.equal(seconds.value, 0)
  await send('one')
  await send('two')
  seconds.value = 3
  tick(1200)
  const next = send('three')
  await send('other', 'second')
  await request('archive', { chatId: 'archived' }, 'demo')
  tick(1799)
  await setImmediate()
  assert.deepEqual(calls, [['one', 0], ['two', 0], ['other', 1200], ['archived', 1200]])
  tick(1)
  await next
  assert.deepEqual(calls.at(-1), ['three', 3000])

  const stop = new AbortController()
  const pending = send('cancelled', 'demo', stop.signal)
  tick(1000)
  stop.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  tick(2000)
  await send('skip')
  seconds.value = 1
  const items = ['a', 'b'].map(text => ({ text, shortcut: text, images: [] }))
  const queue = sendReplyQueue(items, { operator: 'demo', chatId: 'quick' }, new AbortController().signal, async () => {})
  await setImmediate()
  tick(999)
  assert.deepEqual(calls.slice(5), [['skip', 6000], ['quick', 6000]])
  tick(1)
  await queue
  assert.deepEqual(calls.at(-1), ['quick', 7000])
})
