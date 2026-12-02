import assert from 'node:assert/strict'
import test from 'node:test'
import { openTestDialog } from '../server/telegram/conversation.mjs'

const operator = {
  _: 'user', id: 110, usernames: { _: 'usernames', active_usernames: ['crm_operator'] },
  type: { _: 'userTypeRegular' },
}

function message(chatId, id, text, sendingState = null) {
  return {
    _: 'message', chat_id: chatId, id, date: Math.floor(Date.now() / 1000), is_outgoing: true,
    content: { _: 'messageText', text: { _: 'formattedText', text, entities: [] } },
    sending_state: sendingState,
  }
}

test('wrong Telegram account cannot open a test conversation', async () => {
  const requests = []
  const client = { invoke: async request => { requests.push(request._); return operator } }

  await assert.rejects(openTestDialog(client, 'different_operator'), { code: 'UNEXPECTED_ACCOUNT' })
  assert.deepEqual(requests, ['getMe'])
})

test('manual send and live updates are scoped to Saved Messages', async () => {
  const sent = []
  const client = {
    async invoke(request) {
      switch (request._) {
        case 'getMe': return operator
        case 'createPrivateChat':
          assert.equal(request.user_id, 110)
          return { _: 'chat', id: 110, type: { _: 'chatTypePrivate', user_id: 110 } }
        case 'sendMessage':
          sent.push(request)
          return message(110, 22, 'Проверка CRM', { _: 'messageSendingStatePending' })
        default: assert.fail(`Unexpected TDLib request ${request._}`)
      }
    },
  }
  const dialog = await openTestDialog(client, 'CRM_OPERATOR')
  await dialog.sendText('Проверка CRM')
  assert.equal(sent.length, 1)
  assert.equal(sent[0].chat_id, 110)
  assert.equal(dialog.snapshot().messages[0].state, 'sending')

  dialog.update({ _: 'updateNewMessage', message: message(220, 10, 'Другой чат') })
  dialog.update({ _: 'updateMessageSendSucceeded', old_message_id: 22, message: message(110, 25, 'Проверка CRM') })
  assert.deepEqual(dialog.snapshot().messages.map(({ id, text, state }) => [id, text, state]), [
    [25, 'Проверка CRM', 'sent'],
  ])
})
