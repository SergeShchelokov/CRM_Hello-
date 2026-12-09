import assert from 'node:assert/strict'
import test from 'node:test'
import { createMessageActions } from '../server/telegram/message-actions.mjs'

test('album menu checks permissions for every attachment and keeps grouped actions separate from individual actions', async () => {
  const items = new Map([1, 2, 3, 4].map(id => [id, {
    id, state: 'sent', albumId: id === 4 ? 'other' : 'album', outgoing: false,
    text: id === 2 ? 'Подпись' : '', media: { id }, pinned: id === 3,
  }]))
  const calls = []
  let restricted = true
  const client = { async invoke(request) {
    if (request._ === 'getMessageProperties') return {
      can_be_saved: true, can_be_replied: true, can_be_pinned: request.message_id === 3,
      can_be_forwarded: !restricted || request.message_id !== 1,
      can_be_deleted_for_all_users: !restricted || request.message_id !== 1, can_be_deleted_only_for_self: true,
    }
    calls.push(request)
    if (request._ === 'forwardMessages') return { messages: request.message_ids.map(id => ({ id: id + 10, chat_id: 55 })) }
    assert.equal(request._, 'deleteMessages')
  } }
  const actions = createMessageActions(client, 10, id => items.get(id), () => {}, id => items.delete(id), false)
  const album = [1, 2, 3]
  const options = await actions.messageOptions(2, album)
  assert.equal(options.reply && options.copy && options.pin && options.quickReply && options.deleteSelf, true)
  assert.equal(options.forward, false)
  assert.equal(options.deleteAll, false)
  assert.equal((await actions.messageOptions(2)).forward, true)
  const target = { id: 55, update() {} }
  await assert.rejects(actions.forwardTo(2, target, () => {}, album), { code: 'TEST_MESSAGE_PERMISSION' })
  await assert.rejects(actions.deleteMessage(2, 'all', album), { code: 'TEST_REVOKE_UNAVAILABLE' })
  await assert.rejects(actions.deleteMessage(2, 'self', [2, 4]), { code: 'TEST_MESSAGE_UNAVAILABLE' })
  assert.deepEqual(calls, [])

  restricted = false
  assert.deepEqual(await actions.forwardTo(2, target, () => {}, album), [11, 12, 13])
  assert.deepEqual(calls[0].message_ids, album)
  await actions.deleteMessage(2, 'self', album)
  assert.deepEqual(calls[1], { _: 'deleteMessages', chat_id: 10, message_ids: album, revoke: false })
  assert.deepEqual([...items.keys()], [4])
})
