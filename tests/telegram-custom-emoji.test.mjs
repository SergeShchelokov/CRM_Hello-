import assert from 'node:assert/strict'
import test from 'node:test'
import { createAccountEmoji } from '../server/telegram/custom-emoji.mjs'

const first = '5458673944523459878'
const second = '5458673944523459899'
const setId = '6145000000000000023'
const set = {id:setId, title:'Личные', name:'my_test_pack', size:2, sticker_type:{_:'stickerTypeCustomEmoji'}}
function sticker(id, fileId, format = 'stickerFormatTgs') {
  return { emoji:'😊', format:{_:format}, full_type:{_:'stickerFullTypeCustomEmoji', custom_emoji_id:id},
    thumbnail:{ format:{_:'thumbnailFormatWebp'}, file:{id:fileId + 100} }, sticker:{id:fileId} }
}
function reply(id) {
  return { content:{_:'messageText',text:{text:'Hi 😊',entities:[{offset:3,length:2,type:{_:'textEntityTypeCustomEmoji',custom_emoji_id:id}}]}} }
}

test('catalog gets account-installed custom packs and native quick replies including extra messages', async () => {
  const requests = []
  const api = createAccountEmoji({async invoke(req) {
    requests.push(req._)
    if (req._ === 'getInstalledStickerSets') {
      assert.equal(req.sticker_type._,'stickerTypeCustomEmoji')
      return {sets:[set,{...set, id:'12',is_archived:true}]}
    }
    if (req._ === 'loadQuickReplyShortcuts') {
      setTimeout(() => {
        api.update({ _:'updateQuickReplyShortcut', shortcut:{id:2,message_count:2,first_message:reply(first)} })
        api.update({ _:'updateQuickReplyShortcuts', shortcut_ids:[2] })
      },1)
      return {}
    }
    if (req._ === 'loadQuickReplyShortcutMessages') {
      assert.equal(req.shortcut_id,2)
      setTimeout(() => api.update({ _:'updateQuickReplyShortcutMessages', shortcut_id:2, messages:[reply(first),reply(second)] }),1)
      return {}
    }
    if (req._ === 'getStickerSet') {
      assert.equal(req.set_id,setId)
      return {...set,stickers:[sticker(first,7),sticker(second,8,'stickerFormatWebm')]}
    }
    assert.fail(req._)
  }})
  assert.deepEqual(await api.catalog(),{sets:[{id:setId,title:'Личные',name:'my_test_pack',count:2}],quickReplyIds:[first,second],quickRepliesUnavailable:false})
  assert.deepEqual((await api.set(setId)).emojis.map(e => [e.id,e.format,e.preview]), [[first,'tgs',true],[second,'webm',true]])
  assert.equal((await api.file(first,'original')).mime,'application/x-tgsticker')
  assert.equal((await api.file(second,'original')).mime,'video/webm')
  assert.equal((await api.file(first,'preview')).id,107)
  assert.equal((await api.file(second,'/etc/passwd')),undefined)
  api.update({_:'updateQuickReplyShortcutDeleted',shortcut_id:2})
  assert.deepEqual((await api.catalog()).quickReplyIds,[])
  assert.equal(requests.includes('getCustomEmojiStickers'),false)
})

test('account-specific resolution validates 64-bit IDs, handles missing files and supports unsaved packs', async () => {
  const calls = []
  const create = index => createAccountEmoji({async invoke(req) {
    calls.push(req)
    switch (req._) {
      case 'getCustomEmojiStickers': return {stickers:req.custom_emoji_ids.includes(first) ? [{...sticker(first,index,'stickerFormatWebp'), thumbnail:null}] : []}
      case 'getInstalledStickerSets': return {sets:[]}
      case 'loadQuickReplyShortcuts': throw new Error('not available')
      default: assert.fail(req._)
    }
  }})
  const a=create(20), b=create(32)
  assert.deepEqual(await a.catalog(),{sets:[], quickReplyIds:[],quickRepliesUnavailable:true})
  assert.deepEqual(await a.resolve([second,first,first]),{emojis:[{id:first,alt:'😊',format:'webp',preview:true}]})
  assert.deepEqual(calls.at(-1).custom_emoji_ids,[second,first])
  assert.equal((await a.file(first,'original')).id,20)
  assert.equal((await a.file(first,'preview')).id,20)
  assert.equal(await a.file(second,'original'),undefined)
  assert.equal((await b.file(first,'preview')).id,32)
  await assert.rejects(a.set(setId),{code:'TEST_INPUT'})
  for (const bad of [[Number(first)], [null], ['9223372036854775808'], ['0'], new Array(201).fill(first)])
    await assert.rejects(a.resolve(bad),{code:'TEST_INPUT'})
})

test('uninstall only changes the confirmed installed custom set, coalesces retries and preserves rendered emoji', async () => {
  const writes = []
  let installed = true
  const api = createAccountEmoji({ async invoke(req) {
    if (req._ === 'getInstalledStickerSets') return {sets: installed ? [set] : []}
    if (req._ === 'loadQuickReplyShortcuts') {
      api.update({_: 'updateQuickReplyShortcut', shortcut: { id: 1, message_count: 1, first_message: reply(first) }})
      api.update({_: 'updateQuickReplyShortcuts', shortcut_ids: [1]})
      return {}
    }
    if (req._ === 'getCustomEmojiStickers') return {stickers:[sticker(first,16)]}
    if (req._ === 'changeStickerSet') {
      writes.push(req)
      installed = false
      api.update({_: 'updateInstalledStickerSets', sticker_type:{_:'stickerTypeCustomEmoji'}, sticker_set_ids:[]})
      return {}
    }
    assert.fail(req._)
  }})
  const draft = {id:setId,confirmed:'yes'}
  await assert.rejects(api.remove({id:setId}), {code:'TEST_INPUT'})
  await assert.rejects(api.remove({...draft,id:Number(setId)}), {code:'TEST_INPUT'})
  assert.deepEqual(await api.remove({...draft,id:'13'}), {removed:true})
  assert.deepEqual(writes,[])
  const responses = await Promise.all([api.remove(draft),api.remove(draft)])
  assert.deepEqual(responses,[{removed:true},{removed:true}])
  await api.remove(draft)
  assert.deepEqual(writes,[{_:'changeStickerSet',set_id:setId,is_installed:false,is_archived:false}])
  assert.deepEqual(await api.catalog(),{sets:[],quickReplyIds:[first],quickRepliesUnavailable:false})
  assert.equal((await api.file(first,'original')).id,16)
})
