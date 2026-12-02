import assert from 'node:assert/strict'
import test from 'node:test'
import { applyBoardAction, checkedState, visibleOnBoard } from '../src/boardState.ts'

test('частичный выбор и выбор всей пачки', () => {
  const contacts = [{ number: 10 }, { number: 11 }]
  assert.equal(checkedState(contacts, new Set([99])), false)
  assert.equal(checkedState(contacts, new Set([99, 10])), 'indeterminate')
  assert.equal(checkedState(contacts, new Set([10, 11])), true)
})

test('избранное, архив и удаление действуют только на выбранных авторов', () => {
  let marks = applyBoardAction({}, [10, 11], 'favorite')
  marks = applyBoardAction(marks, [11], 'archive')
  assert.equal(visibleOnBoard(marks, 10, 'favorites'), true)
  assert.equal(visibleOnBoard(marks, 11, 'favorites'), false)
  assert.equal(visibleOnBoard(marks, 11, 'archive'), true)
  marks = applyBoardAction(marks, [11], 'restore')
  assert.equal(visibleOnBoard(marks, 11, 'favorites'), true)
  marks = applyBoardAction(marks, [11], 'unfavorite')
  assert.equal(visibleOnBoard(marks, 11, 'board'), true)
  assert.equal(visibleOnBoard(marks, 11, 'favorites'), false)
  marks = applyBoardAction(marks, [10], 'delete')
  for (const view of ['board', 'favorites', 'archive']) assert.equal(visibleOnBoard(marks, 10, view), false)
  assert.equal(visibleOnBoard(marks, 11, 'board'), true)
})

test('общий чекбокс учитывает только видимые пачки своей колонки', () => {
  const visible = [{ number: 10 }, { number: 11 }, { number: 20 }]
  assert.equal(checkedState(visible, new Set([99])), false)
  assert.equal(checkedState(visible, new Set([10, 11, 99])), 'indeterminate')
  assert.equal(checkedState(visible, new Set([10, 11, 20, 99])), true)
  assert.equal(checkedState([], new Set([99])), false)
})
