import assert from 'node:assert/strict'
import test from 'node:test'
import { readyBatches } from '../server/workbook-batches.mjs'
import { batchProgress, canSendFirst, makeLead } from '../src/demo.ts'

const header = { values: ['Instagram', 'Личный Telegram', '', '', '', '', '', '', '', 'Пачка'] }
function contact(number, batch) {
  return {
    number,
    values: [`@author${number}`, `@contact${number}`, 'Пермь', 'Порог достигнут', 'От 1 000',
      'Подтверждено', 'Город в био', 'Материнство', '46000', String(batch)],
    formulas: [],
  }
}

test('only complete verified workbook batches are shown in sheet order', () => {
  const full = Array.from({ length: 40 }, (_, n) => contact(n + 1, 42))
  const partial = [contact(41, 43)]
  const incompleteProof = Array.from({ length: 40 }, (_, n) => contact(n + 42, 44))
  incompleteProof[12].values[5] = ''
  const batches = readyBatches([header, ...full.toReversed(), ...partial, ...incompleteProof])
  assert.deepEqual(batches.map(batch => batch.number), [42])
  assert.deepEqual(batches[0].contacts.map(author => author.number), full.map(author => author.number))
})

test('only a first message or an explicit exclusion resolves an author', () => {
  const [batch] = readyBatches([header, ...Array.from({ length: 40 }, (_, n) => contact(n + 1, 42))])
  const leads = batch.contacts.map(makeLead)
  assert.deepEqual(batchProgress(leads), { sent: 0, excluded: 0, pending: 40 })

  leads[0].messages.push({ direction: 'out', text: 'Тест', time: '10:00' })
  assert.equal(canSendFirst(leads[0]), false)
  leads[1].status = 'declined'
  assert.equal(canSendFirst(leads[1]), false)
  assert.deepEqual(batchProgress(leads), { sent: 1, excluded: 0, pending: 39 })

  for (const lead of leads.slice(1)) lead.excluded = true
  assert.deepEqual(batchProgress(leads), { sent: 1, excluded: 39, pending: 0 })
  assert.equal(canSendFirst(leads[1]), false)
})
