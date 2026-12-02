import assert from 'node:assert/strict'
import test from 'node:test'
import { createTestSession } from '../server/telegram/session.mjs'

test('a send request without confirmation is rejected before reaching Telegram', async () => {
  const session = createTestSession({ ready: false, account: 'crm_operator', recipient: 'crm_test_peer' })
  await assert.rejects(session.send({ text: 'Проверка CRM' }), { code: 'TEST_CONFIRMATION_REQUIRED' })
})
