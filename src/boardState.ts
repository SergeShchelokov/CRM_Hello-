import type { Profile } from './demo'

export type BoardView = 'board' | 'favorites' | 'archive'
export type BoardAction = 'favorite' | 'unfavorite' | 'archive' | 'restore' | 'delete'
export type BoardMarks = Record<number, { favorite?: boolean; status?: 'archived' | 'deleted' }>

export function visibleOnBoard(marks: BoardMarks, id: number, view: BoardView) {
  const mark = marks[id]
  if (view === 'archive') return mark?.status === 'archived'
  return !mark?.status && (view === 'board' || mark?.favorite === true)
}

export function applyBoardAction(marks: BoardMarks, ids: number[], action: BoardAction): BoardMarks {
  const next = { ...marks }
  for (const id of ids) {
    const mark = { ...next[id] }
    if (mark.status === 'deleted') continue
    if (action === 'delete') next[id] = { status: 'deleted' }
    else {
      if (action === 'favorite') mark.favorite = true
      if (action === 'unfavorite') delete mark.favorite
      if (action === 'archive') mark.status = 'archived'
      if (action === 'restore') delete mark.status
      if (mark.favorite || mark.status) next[id] = mark
      else delete next[id]
    }
  }
  return next
}

export function checkedState(contacts: Pick<Profile, 'number'>[], selected: Set<number>) {
  const count = contacts.filter(author => selected.has(author.number)).length
  if (!count) return false
  return count === contacts.length ? true : 'indeterminate'
}
