import test from 'node:test'
import assert from 'node:assert/strict'
import { groupAlbums, albumLayout } from '../src/telegram/photo-albums.mjs'
import { openTestDialog } from '../server/telegram/conversation.mjs'

test('only adjacent photos from the same Telegram album and direction share a bubble', () => {
  const photo = (id, albumId, outgoing = false) => ({ id, kind: 'photo', outgoing, albumId })
  const album = '-9223372036854775707'
  const list = [photo(1, '0'), photo(2), photo(3, album), photo(4, album), photo(5, album, true),
    { id: 6, kind: 'text' }, photo(7, album), photo(8, '93012')]
  assert.deepEqual(groupAlbums(list).map(group => group.map(m => m.id)), [[1],[2],[3,4],[5],[6],[7],[8]])
  assert.deepEqual(groupAlbums(list.filter(m => m.id !== 3))[2].map(m => m.id), [4])
})

test('document and mixed-media Telegram albums retain item order and separate sends stay individual', () => {
  const attached = (id, albumId, kind = 'other') => ({ id, kind, albumId, outgoing: true })
  const messages = [attached(1, '51'), attached(2, '51'), attached(3, '0'), attached(4, '0'),
    attached(5, '52', 'photo'), attached(6, '52'), attached(7, undefined), attached(8, undefined)]
  assert.deepEqual(groupAlbums(messages).map(group => group.map(item => item.id)), [[1, 2], [3], [4], [5, 6], [7], [8]])
})

test('album mosaics keep all two to ten images in order and fill their rows', () => {
  for (let n = 2; n <= 10; n++) {
    const { cells, rows } = albumLayout(n)
    assert.equal(cells.length, n)
    assert.equal(cells.reduce((a,b) => a+b, 0), rows * 6)
  }
  assert.equal(albumLayout(3,[0.6,1,1]).tallFirst, true)
  assert.deepEqual(albumLayout(2,[2.3,2]).cells, [6,6])
})

test('TDLib receives one album with one formatted caption, caches incoming groups across the history boundary', async () => {
  const album = '-9147000000000001040'
  const custom = '5458673944523459878'
  const photo = (id, grouped) => ({ id, chat_id: 10, date: id, is_outgoing: false, media_album_id: grouped ? album : '0',
    content: { _: 'messagePhoto', photo: { sizes: [{ width:640, height:480, photo:{ id:300 + id } }, { width:2000, height:1500, photo:{ id:600 + id } }] },
      caption: { _: 'formattedText', text:'', entities:[] } } })
  const recent = Array.from({ length:30 }, (_,i) => photo(60-i, i >= 28))
  const calls = []
  const client = { async invoke(req) {
    calls.push(req)
    switch (req._) {
      case 'getMe': return { id:10, usernames:{ active_usernames:['testcrm'] }, type:{ _:'userTypeRegular' } }
      case 'createPrivateChat': return { id:10, type:{ _:'chatTypePrivate', user_id:10 } }
      case 'openChat': case 'getChat': return {}
      case 'getChatHistory': return { messages: req.from_message_id ? [photo(31,true),photo(30,true),photo(29,false)] : recent }
      case 'sendMessageAlbum': return { messages: [photo(61,true), photo(62,true)] }
      default: assert.fail(req._)
    }
  } }
  const chat = await openTestDialog(client, 'testcrm')
  await chat.loadHistory()
  const history = chat.snapshot().messages
  assert.deepEqual(groupAlbums(history)[0].map(m => m.id), [30,31,32])
  assert.equal(history[0].albumId, album)
  assert.equal(history[0].media.width, 2000)
  assert.equal(history[0].preview.width, 640)
  await chat.sendAttachments([{ photo:true,path:'a' }, { photo:true,path:'b' }], '<tg-emoji emoji-id="' + custom + '">😊</tg-emoji> [Сайт](https://example.org)')
  const req = calls.find(call => call._ === 'sendMessageAlbum')
  assert.deepEqual(req.input_message_contents.map(part => part.caption.text), ['😊 Сайт',''])
  assert.deepEqual(req.input_message_contents[0].caption.entities.map(entity => entity.type._), ['textEntityTypeCustomEmoji','textEntityTypeTextUrl'])
  assert.equal(req.input_message_contents[0].caption.entities[0].type.custom_emoji_id, custom)
  assert.equal(calls.filter(call => call._ === 'sendMessageAlbum').length, 1)
  assert.equal(calls.some(call => call._ === 'sendMessage'), false)
})
