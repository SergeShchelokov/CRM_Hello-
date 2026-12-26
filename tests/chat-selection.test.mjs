import assert from 'node:assert/strict'
import test from 'node:test'
import { draftKey, reconcileSelection } from '../src/telegram/useChatSelection.ts'

test('batch selection survives polling and only checked private handles become recipients', () => {
  const chats = [{ id: '10', username: 'existing' }]
  const drafts = Array.from({ length: 35 }, (_, i) => ({ peer: 'peer_' + i, channel: i >= 27 }))
  const all = new Set(['10', ...drafts.map(row => draftKey(row.peer))])
  const selection = reconcileSelection(all, chats, drafts)
  assert.deepEqual(selection, all)
  assert.equal(selection.size, 36)
  assert.equal(chats.filter(c => selection.has(c.id)).length, 1)
  selection.delete(draftKey('peer_1'))
  const next = reconcileSelection(selection, [
    ...chats, { id: '11', username: 'PEER_0' }, { id: '12', username: 'peer_1' },
    { id: '-2', username: 'peer_2', group: true }, { id: '13', username: 'peer_27' },
  ], drafts.slice(27), drafts.slice(0, 27).map(row => row.peer))
  assert.deepEqual([...next], ['10', '11', ...drafts.slice(27).map(row => draftKey(row.peer))])
  assert.equal(reconcileSelection(next, [], []).size, 0)
})
