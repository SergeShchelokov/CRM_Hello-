import test from 'node:test'
import assert from 'node:assert/strict'
import { formatDraft, pastedUrl, readDraft, telegramLinks, textParts, webUrl, writeDraft } from '../src/telegram/text-links.mjs'

test('a linked label round trips through a template, TDLib and the chat bubble', () => {
  const url = 'https://example.org/a(b)?x=1&y=2'
  const text = '💙\nHello [Doc] и ещё'
  const links = [{ offset: 3, length: 11, url }, { offset: 17, length: 3, url: 'https://example.net/' }]
  const draft = writeDraft(text, links)
  assert.deepEqual(readDraft(draft), { text, links })
  const formatted = formatDraft(draft)
  assert.equal(formatted.text, text)
  assert.deepEqual(telegramLinks(formatted), links)
  assert.deepEqual(textParts(text, links).map(part => part.text), ['💙\n', 'Hello [Doc]', ' и ', 'ещё'])
})

test('plain text, disallowed schemes and unrelated formatting stay text', () => {
  for (const source of ['Обычный [текст]\nс \\\\ и 💙', '[имя](javascript:void(0))', '[сайт](https://user:pwd@example.org/)'])
    assert.deepEqual(formatDraft(source), { _: 'formattedText', text: source, entities: [] })
  assert.equal(webUrl('https://good.example\\@other.example'), '')
  const text = 'Сайт example.org'
  const links = telegramLinks({ text, entities: [
    { offset: 0, length: 4, type: { _: 'textEntityTypeBold' } },
    { offset: 5, length: 11, type: { _: 'textEntityTypeUrl' } },
    { offset: 50, length: 4, type: { _: 'textEntityTypeTextUrl', url: 'https://example.org/' } },
  ] })
  assert.deepEqual(links, [{ offset: 5, length: 11, url: 'https://example.org/', bare: true }])
  assert.equal(writeDraft(text, links), text)
  assert.equal(textParts(text, [{ offset: 0, length: 4, url: 'javascript:alert(1)' }])[0].text, text)
})

test('paste accepts one web address and treats other clipboard text as ordinary text', () => {
  assert.equal(pastedUrl(' instagram.com/example '), 'https://instagram.com/example')
  assert.equal(pastedUrl('https://example.org/p?q=x'), 'https://example.org/p?q=x')
  for (const other of ['две строки', 'https://example.org/\nдальше', 'Здравствуйте!', 'javascript:abc', 'someone@example.org'])
    assert.equal(pastedUrl(other), '')
})

test('editing a linked draft preserves literal Markdown and backslashes next to a link', () => {
  const text = '[пример](https://example.org) и \\[ещё](https://example.org) \\Имя'
  const links = [{ offset: text.indexOf('Имя'), length: 3, url: 'https://example.net/' }]
  assert.deepEqual(readDraft(writeDraft(text, links)), { text, links })
})
