import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

test('an incoming album becomes one quick reply with its caption and all original files in order', async t => {
  const vite = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  })
  t.after(() => vite.close())
  const { messageQuickReply } = await vite.ssrLoadModule('/src/telegram/message-quick-reply.ts')
  const { attachmentError } = await vite.ssrLoadModule('/src/quickReplies.ts')
  const messages = Array.from({ length: 5 }, (_, i) => ({
    id: i + 1, albumId: '23', text: i === 2 ? 'Подпись альбома' : '',
    media: { id: 101 + i, name: (i + 1) + '.jpg' }, preview: { id: 201 + i },
  }))
  let failedId
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === '/api/telegram-test/message-options?account=demo') {
      const { chatId, messageId } = JSON.parse(options.body)
      assert.equal(chatId, '17')
      assert.ok(messages.some(m => m.id === messageId))
      return Response.json({ quickReply: true })
    }
    const file = messages.find(m => url === '/api/telegram-test/media/17/' + m.id + '/' + m.media.id + '?account=demo')
    assert.ok(file, 'only original album files may be fetched')
    if (file.id === failedId) return new Response(null, { status: 404 })
    const bytes = new Uint8Array(1024 * 1024 + 1)
    bytes[0] = file.id
    return new Response(bytes, { headers: { 'Content-Type': 'image/jpeg' } })
  })
  const prepare = () => messageQuickReply(messages, '17', 'demo', new AbortController().signal)
  const reply = await prepare()
  assert.equal(reply.text, 'Подпись альбома')
  assert.equal(reply.attachmentMode, 'grouped')
  assert.deepEqual(reply.images.map(f => f.name), messages.map(m => m.media.name))
  assert.deepEqual(await Promise.all(reply.images.map(async f => new Uint8Array(await f.slice(0, 1).arrayBuffer())[0])), [1, 2, 3, 4, 5])
  assert.match(attachmentError(reply.images, true), /5 МБ/)
  failedId = 4
  await assert.rejects(prepare, /4\.jpg/)
})
