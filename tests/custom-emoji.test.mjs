import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { desktopEmojiRanges } from '../server/telegram/paste-emojis.mjs'
import { writeDraft, readDraft, formatDraft, telegramEmojis, richParts } from '../src/telegram/text-links.mjs'

const id = '5458673944523459878'
const next = '5458461154663747695'
test('custom emoji keep independent 64-bit IDs through links, quick replies and formatted text', () => {
  const visible = '💙 A 😊😊 B'
  const links = [{ offset:3, length:8, url:'https://example.org/' }]
  const emojis = [{ offset:5,length:2,id }, { offset:7,length:2,id:next }]
  const draft = writeDraft(visible, links, emojis)
  assert.deepEqual(readDraft(draft), { text:visible, links, emojis })
  const formatted = formatDraft(draft)
  assert.deepEqual(telegramEmojis(formatted), emojis)
  assert.equal(formatted.text, visible)
  assert.deepEqual(richParts(visible,links,emojis)[1].pieces.filter(x => x.id).map(x => x.id), [id,next])
  assert.deepEqual(formatDraft('😊 💙').entities, [])
})

test('Windows desktop clipboard tags are bounded and preserve combined formatting and exact IDs', () => {
  const tag = Buffer.from('**\\custom-emoji://' + id + '?22', 'utf16le').swap16()
  const header = Buffer.alloc(16)
  ;[1,3,2,tag.length].forEach((item, i) => header.writeInt32BE(item, i * 4))
  const bytes = Buffer.concat([header, tag])
  assert.deepEqual(desktopEmojiRanges(bytes, 7), [{ offset:3,length:2,id }])
  assert.deepEqual(desktopEmojiRanges(bytes, 3), [])
  assert.deepEqual(desktopEmojiRanges(bytes.subarray(0, 17), 7), [])
})

test('every emoji in the bundled SMI#1 set has a WebM original and a WebP poster', async () => {
  const manifest = JSON.parse(await readFile(new URL('../src/telegram/one-smi.json', import.meta.url), 'utf8'))
  assert.equal(new Set(manifest.map(([id]) => id)).size, 75)
  for (const [id,alt] of manifest) {
    assert.match(id, /^[1-9]\d{18}$/)
    assert.ok(alt)
    const root = '../public/emoji/one_smi/' + id
    const webm = await readFile(new URL(root + '.webm', import.meta.url))
    const webp = await readFile(new URL(root + '.webp', import.meta.url))
    assert.equal(webm.subarray(0,4).toString('hex'), '1a45dfa3')
    assert.equal(webp.subarray(8,12).toString('ascii'), 'WEBP')
  }
})
