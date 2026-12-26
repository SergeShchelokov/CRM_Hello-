import { onDeactivated, onUnmounted, ref, type Ref } from 'vue'
import { useEventListener } from '@vueuse/core'
import type { TelegramChat } from './api'

// Draft keys are local selection keys, never Telegram chat IDs.
export const draftKey = (peer: string) => 'draft:' + peer.toLowerCase()

export function reconcileSelection(selected: Set<string>, chats: TelegramChat[], drafts: {peer: string}[], checkedPeers: string[] = []) {
  const next = new Set<string>()
  const checked = new Set(checkedPeers.map(draftKey).filter(key => selected.has(key)))
  for (const chat of chats) {
    if (selected.has(chat.id) || (!chat.group && chat.username && checked.has(draftKey(chat.username)))) next.add(chat.id)
  }
  for (const draft of drafts) {
    const id = draftKey(draft.peer)
    if (selected.has(id)) next.add(id)
  }
  return next
}

export function useChatSelection(list: Ref<HTMLElement | undefined>) {
  const selected = ref(new Set<string>())
  let drag: { pointer: number; touch: boolean; start: number; ids: string[]; initial: Set<string>; add: boolean;
    x: number; startY: number; y: number; held: boolean } | undefined
  let holdTimer: number | undefined
  function visibleIds() {
    return Array.from(list.value?.querySelectorAll<HTMLButtonElement>('[data-select-chat]:enabled') ?? [], el => el.dataset.selectChat!)
  }
  function toggleAll(ids = visibleIds(), initial = selected.value) {
    const next = new Set(initial)
    const remove = ids.every(id => initial.has(id))
    for (const id of ids) { if (remove) next.delete(id); else next.add(id) }
    selected.value = next
  }
  function selectAllKey(event: KeyboardEvent) {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
      event.preventDefault()
      end()
      toggleAll()
    }
  }
  let frame = 0
  let suppressClick = false
  function toggle(id: string, event: MouseEvent) {
    if (suppressClick && event.detail > 0) return
    if (selected.value.has(id)) selected.value.delete(id)
    else selected.value.add(id)
  }
  function paint() {
    if (!drag || drag.held || !list.value) return
    const buttons = list.value.querySelectorAll<HTMLElement>('[data-select-chat]')
    if (!buttons.length) return
    let end = 0
    for (let i=1; i<buttons.length; i++) {
      const box = buttons[i]!.getBoundingClientRect()
      if (drag.y < box.top - 2) break
      end = i
    }
    const next = new Set(drag.initial)
    const range = drag.ids.slice(Math.min(drag.start,end), Math.max(drag.start,end)+1)
    for (const id of range) { if (drag.add) next.add(id); else next.delete(id) }
    selected.value = next
  }
  function scroll() {
    frame = 0
    if (!drag || !list.value) return
    const box = list.value.getBoundingClientRect()
    const direction = drag.y < box.top + 16 ? -1 : drag.y > box.bottom - 16 ? 1 : 0
    if (!direction) return
    const before = list.value.scrollTop
    list.value.scrollTop += direction * 8
    if (before !== list.value.scrollTop) { paint(); frame = requestAnimationFrame(scroll) }
  }
  function down(e: PointerEvent) {
    if (!e.isPrimary || e.button !== 0 || !list.value) return
    end()
    suppressClick = false
    const button = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-select-chat]')
    if (!button || button.disabled) return
    const ids = visibleIds()
    const id = button.dataset.selectChat!
    const touch = e.pointerType === 'touch'
    drag = { pointer: e.pointerId, touch, start: ids.indexOf(id), ids, initial: new Set(selected.value),
      add: !selected.value.has(id), x: e.clientX, startY: e.clientY, y: e.clientY, held: false }
    holdTimer = window.setTimeout(() => {
      if (!drag || !button.isConnected || button.disabled) return
      const current = visibleIds()
      if (current.length !== ids.length || current.some((id, index) => id !== ids[index])) return
      drag.held = true
      suppressClick = true
      toggleAll(ids, drag.initial)
    }, 3000)
    if (!touch) {
      e.preventDefault()
      button.focus({ preventScroll: true })
      button.setPointerCapture(e.pointerId)
      suppressClick = true
      paint()
    }
  }
  function move(e: PointerEvent) {
    if (!drag || e.pointerId !== drag.pointer || drag.held) return
    if (Math.hypot(e.clientX - drag.x, e.clientY - drag.startY) < 6 && holdTimer !== undefined) return
    clearTimeout(holdTimer)
    holdTimer = undefined
    if (drag.touch) return
    drag.y = e.clientY
    paint()
    if (!frame) frame = requestAnimationFrame(scroll)
  }
  function end(e?: Event) {
    if (e instanceof PointerEvent && drag && e.pointerId !== drag.pointer) return
    clearTimeout(holdTimer)
    holdTimer = undefined
    drag = undefined
    cancelAnimationFrame(frame)
    frame = 0
  }
  useEventListener(window,'blur',end)
  useEventListener(document, 'visibilitychange', () => { if (document.hidden) end() })
  onDeactivated(end)
  onUnmounted(end)
  return { selected,toggle,down,move,end,selectAllKey,toggleAll }
}
