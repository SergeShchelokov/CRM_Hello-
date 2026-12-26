import assert from 'node:assert/strict'
import test from 'node:test'
import { openTestDialog, operatorProfile, toMessage } from '../server/telegram/conversation.mjs'
import { sections, sectionIssue } from '../src/telegram/sections.mjs'

const source = '🎁 [Hello, Doc!](https://hellodoc.app/)\n\nДоход?\n2 000 → 500\n4 000 → 1 000\n8 000 → 2 000\n\nБонусы?\nПо ссылке\n20 000 вместо 5 000\nДо 30%\n\nКак вам удобнее?'
const files = ['one.png', 'two.png'].map(path => ({ photo: true, path }))
async function fixture(reject = false) {
  const calls = []
  const chat = await openTestDialog({ async invoke(q) {
    if (q._ === 'getMe') return { id: 10, usernames: { active_usernames: ['operator'] }, type: { _: 'userTypeRegular' } }
    if (q._ === 'createPrivateChat') return { id: 10, type: { _: 'chatTypePrivate', user_id: 10 } }
    calls.push(q)
    if (reject) throw new Error('PREMIUM_ACCOUNT_REQUIRED')
    const msg = { id: 15, chat_id: 10, date: 1, content: { _: 'messageText', text: { text: '' } } }
    return q._ === 'sendMessageAlbum' ? { messages: [msg, { ...msg, id: 16 }] } : msg
  } }, 'operator')
  return { calls, chat }
}

test('Premium sends one native slideshow with closed sections, no document or HTML', async () => {
  const { calls, chat } = await fixture()
  assert.equal(operatorProfile({ id: 33, is_premium: true }).premium, true)
  assert.deepEqual(await chat.sendInteractive(files, source, undefined, true), [15])
  assert.equal(calls.length, 1)
  assert.equal(calls[0]._, 'sendMessage')
  const content = calls[0].input_message_content
  assert.equal(content._, 'inputMessageRichMessage')
  assert.equal(content.message.source._, 'richMessageSourceBlocks')
  const [album, intro, one, two, end] = content.message.source.blocks
  assert.equal(album._, 'inputPageBlockSlideshow')
  assert.deepEqual(album.blocks.map(b => b.photo.photo.path), ['one.png', 'two.png'])
  assert.equal(intro.text.texts[1].url, 'https://hellodoc.app/')
  assert.equal(one._, 'inputPageBlockDetails')
  assert.equal(one.is_open, false)
  assert.equal(one.header.text, 'Доход?')
  assert.match(two.blocks[0].text.text, /20 000/)
  assert.equal(end.text.text, 'Как вам удобнее?')
})

test('regular accounts use collapsible Telegram captions or text with UTF-16 offsets', async () => {
  for (const photos of [files, []]) {
    const { calls, chat } = await fixture()
    await chat.sendInteractive(photos, source, undefined, false)
    assert.equal(calls.length, 1)
    const { text, entities } = photos.length ? calls[0].input_message_contents[0].caption : calls[0].input_message_content.text
    const quotes = entities.filter(e => e.type._ === 'textEntityTypeExpandableBlockQuote')
    assert.equal(quotes.length, 2)
    assert.deepEqual(quotes.map(q => text.slice(q.offset, q.offset + q.length)), source.split('\n\n').slice(1,3))
    assert.equal(entities[0].type.url, 'https://hellodoc.app/')
  }
})

test('no retry on Telegram rejection', async () => {
  const { calls, chat } = await fixture(true)
  await assert.rejects(chat.sendInteractive(files, source, undefined, true), /PREMIUM_ACCOUNT_REQUIRED/)
  assert.equal(calls.length, 1)
})

test('preview and history show the same section and preserve photo access', () => {
  assert.ok(sectionIssue('текст', true))
  assert.ok(sectionIssue(source, false))
  assert.equal(sectionIssue(source, true), '')
  const message = toMessage({ id: 5, content: { _: 'messageRichMessage', message: { is_full: true, blocks: [
    { _: 'pageBlockSlideshow', blocks: [{ _: 'pageBlockPhoto', photo: { sizes: [{ width: 600, height: 800, photo: { id: 73 } }] } }] },
    { _: 'pageBlockDetails', header: { _: 'richTextPlain', text: 'Кто?' }, blocks: [{ _: 'pageBlockParagraph', text: { _: 'richTextPlain', text: 'Автор' } }] },
  ] } } })
  assert.equal(message.photos[0].id, 73)
  assert.equal(message.text, 'Кто?\nАвтор')
  assert.deepEqual(message.sections, sections(message.text).map(({ title, text }) => ({ title, text })))
})
