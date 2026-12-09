import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { writeDraft } from '../src/telegram/text-links.mjs'

test('quick reply titles can contain punctuation and can be found from the composer', async t => {
  const vite = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  })
  t.after(() => vite.close())
  const { quickReplyName, quickReplyCommand } = await vite.ssrLoadModule('/src/quickReplies.ts')
  const title = 'Что дальше\\ это после того как задали вопрос'
  for (const name of [title, 'Цена / сроки? (этап №2) 💬', '«Готово!»', '答え', '[Сайт](https://example.org)']) {
    const shortcut = quickReplyName('  ' + name + '  ')
    assert.equal(shortcut, name)
    const replies = [{ shortcut, text: 'Текст', images: [] }]
    assert.equal(quickReplyCommand(writeDraft('/' + name), replies), name.toLowerCase())
  }
  assert.equal(quickReplyCommand('/ЧТО ДАЛЬШЕ\\', [{ shortcut: title }]), 'что дальше\\')
  assert.equal(quickReplyName('  Что\u00a0 дальше?  '), 'Что дальше?')
  assert.equal(quickReplyName(' \t '), '')
  assert.equal(quickReplyCommand('/', []), '')
  assert.equal(quickReplyCommand('/БРИФ', []), 'бриф')
  assert.equal(quickReplyCommand('/путь/к/файлу', []), undefined)
  assert.equal(quickReplyCommand('/Что\nдальше?', [{ shortcut: 'Что дальше?' }]), undefined)
})
