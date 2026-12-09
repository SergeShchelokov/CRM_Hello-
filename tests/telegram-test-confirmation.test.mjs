import assert from 'node:assert/strict'
import test from 'node:test'
import { confirmDialogSend, createTestSession } from '../server/telegram/session.mjs'

test('a send request without confirmation is rejected before reaching Telegram', async () => {
  const session = createTestSession({ ready: false, account: 'crm_operator', recipient: 'crm_test_peer' })
  await assert.rejects(session.send({ text: 'Проверка CRM' }), { code: 'TEST_CONFIRMATION_REQUIRED' })
  await assert.rejects(session.forwardMessage({ chatId: '11', messageId: 1, targetChatId: '12' }), { code: 'TEST_CONFIRMATION_REQUIRED' })
})

test('deletion requires explicit confirmation and a connected chat', async () => {
  const session = createTestSession({ ready: false })
  const target = { chatId: '110', messageId: 22 }
  await assert.rejects(session.deleteMessage(target), { code: 'TEST_CONFIRMATION_REQUIRED' })
  await assert.rejects(session.deleteMessage({ ...target, confirmed: 'yes' }), { code: 'TEST_INPUT' })
})

test('records only confirmed CRM sends, using final IDs even when confirmation arrives before submit returns', async () => {
  const confirmations = new Set()
  const sent = []
  const dialog = { id:71, snapshot:()=>({ messages:[] }) }
  const success = (old_message_id,id) => ({ _:'updateMessageSendSucceeded',old_message_id,
    message:{ id,chat_id:71,content:{_:'messageText',text:{text:'Здравствуйте'}} } })
  await confirmDialogSend(dialog,async () => {
    for (const fn of confirmations) {
      fn(success(91,500))
      fn(success(2,200))
      fn(success(1,100))
    }
    return [1,2]
  }, confirmations, (...args) => sent.push(args))
  assert.deepEqual(sent,[[71,100,'Здравствуйте'],[71,200,'Здравствуйте']])
  assert.equal(confirmations.size,0)
  await assert.rejects(confirmDialogSend(dialog,async () => {
    for (const fn of confirmations) {
      fn({ _:'updateMessageSendFailed',old_message_id:3,message:{chat_id:71},error:{message:'FAILED'} })
      fn(success(4,400))
    }
    return [3,4]
  },confirmations, (...args) => sent.push(args)), { message: 'FAILED', confirmedIndexes: [1] })
  assert.deepEqual(sent.at(-1), [71,400,'Здравствуйте'])
})
