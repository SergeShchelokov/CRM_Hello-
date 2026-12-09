<script setup lang="ts">
import { Archive, ArchiveRestore, ArrowRight, Check, LayoutGrid, Minus, Star, Trash2, X } from '@lucide/vue'
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { useElementSize, useLocalStorage } from '@vueuse/core'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import BatchCard from './BatchCard.vue'
import { applyBoardAction, checkedState, visibleOnBoard, type BoardAction, type BoardMarks, type BoardView } from './boardState'
import { batchProgress, type Batch, type Lead } from './demo'

const props = defineProps<{
  ready: Batch[]
  working: { number: number; contacts: Lead[] }[]
  importPaused?: boolean
  loading: boolean
  sourceError: string
  storageReady: boolean
  sending: boolean
}>()
const emit = defineEmits<{
  move: [number[]]
  chats: [number]
  first: [number, number[]]
  exclude: [number]
  restore: [number]
}>()

const views = [
  { id: 'board', label: 'Все', icon: LayoutGrid },
  { id: 'favorites', label: 'Избранное', icon: Star },
  { id: 'archive', label: 'Архив', icon: Archive },
] as const
const view = shallowRef<BoardView>('board')
const saveError = ref('')
const marks = useLocalStorage<BoardMarks>('hello-crm-board-marks', {}, {
  onError: () => { saveError.value = 'Не удалось сохранить изменения доски в этом браузере.' },
})
const selected = shallowRef(new Set<number>())
const actionPanel = ref<HTMLElement>()
const { height: panelHeight } = useElementSize(actionPanel, { width: 0, height: 0 }, { box: 'border-box' })
const deleteOpen = shallowRef(false)
const deleteIds = shallowRef<number[]>([])
const dragged = shallowRef<number>()
const overWork = shallowRef(false)
const dragType = 'application/x-crm-batch'
function visibleGroups<T extends Batch>(groups: T[]) {
  return groups.map(group => ({ number: group.number, contacts: group.contacts.filter(a => visibleOnBoard(marks.value, a.number, view.value)) }))
    .filter(group => group.contacts.length)
}
const columns = computed(() => ([
  { id: 'ready', label: 'Пачки', groups: visibleGroups(props.ready) },
  { id: 'work', label: 'В работе', groups: visibleGroups(props.working.filter(b => view.value !== 'board' || batchProgress(b.contacts).pending > 0)) },
] as const).map(column => ({ ...column, contacts: column.groups.flatMap(group => group.contacts) })))
const groups = computed(() => columns.value.flatMap(column => column.groups))
const selectedBatchCount = computed(() => new Set(groups.value
  .filter(group => group.contacts.some(author => selected.value.has(author.number)))
  .map(group => group.number)).size)
const readySelection = computed(() => columns.value[0].groups.flatMap(g => g.contacts.map(a => a.number)).filter(id => selected.value.has(id)))
const allFavorite = computed(() => selected.value.size > 0 && [...selected.value].every(id => marks.value[id]?.favorite))

watch(groups, available => {
  const visible = new Set(available.flatMap(g => g.contacts.map(a => a.number)))
  selected.value = new Set([...selected.value].filter(id => visible.has(id)))
})
function changeView(next: BoardView) {
  if (next === view.value) return
  view.value = next
  clearSelection()
}
function clearSelection() { selected.value = new Set() }
function toggle(ids: number[], checked: boolean) {
  const next = new Set(selected.value)
  for (const id of ids) {
    if (checked) next.add(id)
    else next.delete(id)
  }
  selected.value = next
}
function apply(action: BoardAction, ids = [...selected.value]) {
  if (!props.storageReady || !ids.length) return
  saveError.value = ''
  marks.value = applyBoardAction(marks.value, ids, action)
  toggle(ids, false)
}
function confirmDelete() {
  deleteIds.value = [...selected.value]
  deleteOpen.value = true
}
function move(ids: number[]) {
  if (!props.storageReady || view.value === 'archive' || !ids.length) return
  emit('move', ids)
  toggle(ids, false)
}
function startDrag(event: DragEvent, number: number) {
  if (!props.storageReady || view.value === 'archive' || !event.dataTransfer) return event.preventDefault()
  event.dataTransfer.setData(dragType, String(number))
  event.dataTransfer.effectAllowed = 'move'
  dragged.value = number
}
function endDrag() {
  dragged.value = undefined
  overWork.value = false
}
function allowDrop(event: DragEvent) {
  if (!props.storageReady || dragged.value === undefined || !event.dataTransfer?.types.includes(dragType)) return
  event.preventDefault()
  event.dataTransfer.dropEffect = 'move'
  overWork.value = true
}
function leaveWork(event: DragEvent) {
  if (event.relatedTarget instanceof Node && (event.currentTarget as HTMLElement).contains(event.relatedTarget)) return
  overWork.value = false
}
async function dropInWork(event: DragEvent) {
  const number = dragged.value
  endDrag()
  if (number === undefined || event.dataTransfer?.getData(dragType) !== String(number)) return
  event.preventDefault()
  const group = columns.value[0].groups.find(g => g.number === number)
  if (!group) return
  const ids = group.contacts.map(a => a.number)
  const chosen = ids.filter(id => selected.value.has(id))
  move(chosen.length ? chosen : ids)
  await nextTick()
  const target = document.getElementById('work-card-' + number)
  if (!target) return
  target.scrollIntoView({ block: 'nearest', behavior: 'instant' })
  if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    target.animate([{ boxShadow: 'inset 0 0 0 2px var(--action-primary)' }, { boxShadow: 'inset 0 0 0 2px transparent' }], { duration: 480, easing: 'ease-out' })
  }
}
</script>

<template>
  <section aria-label="Доска пачек" class="mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col gap-3 px-4 py-4 sm:gap-4 sm:px-6 sm:py-6">
    <header class="flex shrink-0 flex-wrap items-center justify-between gap-3">
      <div class="space-y-1">
        <h2 class="text-xl font-semibold tracking-tight">Доска пачек</h2>
        <p v-if="loading" class="text-sm text-muted-foreground" role="status">Читаем общую таблицу…</p>
        <p v-else-if="sourceError" class="text-sm text-destructive" role="status">{{ sourceError }}</p>
        <p v-else class="text-sm text-muted-foreground">Готовые пачки · {{ columns[0].groups.length }} &nbsp; В работе · {{ columns[1].groups.length }}</p>
      </div>
      <div class="flex flex-wrap items-center gap-1 rounded-lg border bg-card p-1" role="group" aria-label="Представление доски">
        <Button v-for="item in views" :key="item.id" size="sm" :variant="view === item.id ? 'secondary' : 'ghost'"
          :aria-pressed="view === item.id" @click="changeView(item.id)">
          <component :is="item.icon" />{{ item.label }}
        </Button>
      </div>
    </header>
    <p v-if="saveError" role="alert" class="text-sm text-destructive">{{ saveError }}</p>
    <div class="grid min-h-0 flex-1 grid-rows-2 gap-3 md:grid-cols-2 md:grid-rows-1">
      <section v-for="col in columns" :key="col.id" :aria-labelledby="col.id + '-heading'"
        class="flex min-h-0 min-w-0 flex-col rounded-xl border p-3 motion-safe:transition-colors motion-safe:duration-200 sm:p-4"
        :class="col.id === 'work' && overWork ? 'border-action-primary bg-action-primary/5' : 'bg-sidebar'"
        @dragenter="col.id === 'work' && allowDrop($event)" @dragover="col.id === 'work' && allowDrop($event)"
        @dragleave="col.id === 'work' && leaveWork($event)" @drop="col.id === 'work' && dropInWork($event)">
        <div class="mb-2 flex shrink-0 items-center gap-2 px-1">
          <Checkbox :aria-label="'Выбрать все пачки в колонке «' + col.label + '»'" :disabled="!col.contacts.length || !storageReady"
            :model-value="checkedState(col.contacts, selected)" class="border-muted-foreground/60"
            @update:model-value="toggle(col.contacts.map(author => author.number), $event === true)">
            <Minus v-if="checkedState(col.contacts, selected) === 'indeterminate'" /><Check v-else />
          </Checkbox>
          <h3 :id="col.id + '-heading'" class="flex-1 text-sm font-semibold">{{ col.label }}</h3>
          <Badge variant="secondary" class="tabular-nums">{{ col.groups.length }}</Badge>
        </div>
        <p v-if="!col.groups.length && (!loading || col.id === 'work')" class="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
          {{ importPaused ? (col.id === 'ready' ? 'Подгрузка пачек приостановлена.' : 'Пачек в работе нет.') : view === 'archive' ? 'Архив пуст.' : view === 'favorites' ? 'Здесь появятся избранные авторы и пачки.' : col.id === 'ready' ? 'Готовые пачки появятся после проверки в общей таблице.' : 'Перетащите сюда пачку или выберите авторов для переноса.' }}
        </p>
        <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1"
          :style="selected.size ? { paddingBottom: `calc(max(40px, env(safe-area-inset-bottom)) + ${panelHeight}px + 12px)` } : undefined">
          <TransitionGroup tag="div" name="batch-card" class="relative space-y-2">
            <BatchCard v-for="batch in col.groups" :key="batch.number" :id="col.id + '-card-' + batch.number" :batch="batch" class="motion-safe:transition-opacity" :working="col.id === 'work'"
              :selected="selected" :marks="marks" :archived="view === 'archive'" :storage-ready="storageReady" :sending="sending"
              :class="{ 'opacity-50': col.id === 'ready' && dragged === batch.number }"
              @toggle="toggle" @drag="startDrag($event, batch.number)" @end-drag="endDrag"
              @chats="emit('chats', batch.number)" @first="emit('first', batch.number, $event)"
              @exclude="emit('exclude', $event)" @restore="emit('restore', $event)" />
          </TransitionGroup>
        </div>
      </section>
    </div>
    <Transition name="board-actions">
      <div v-if="selected.size" ref="actionPanel" role="group" aria-label="Быстрые действия" class="board-actions flex flex-wrap items-center gap-1.5 rounded-xl border bg-card px-3 py-2">
        <span aria-live="polite" class="me-auto text-sm font-medium tabular-nums">
          Выбрано авторов · {{ selected.size }}<span class="text-muted-foreground"> · Пачек в выборе {{ selectedBatchCount }}</span>
        </span>
        <Button v-if="readySelection.length && view !== 'archive'" size="sm" :disabled="!storageReady" @click="move(readySelection)">
          Перенести в работу <ArrowRight />
        </Button>
        <Button size="sm" variant="outline" :disabled="!storageReady" @click="apply(allFavorite ? 'unfavorite' : 'favorite')">
          <Star />{{ allFavorite ? 'Убрать из избранного' : 'В избранное' }}
        </Button>
        <Button size="sm" variant="outline" :disabled="!storageReady" @click="apply(view === 'archive' ? 'restore' : 'archive')">
          <ArchiveRestore v-if="view === 'archive'" /><Archive v-else />{{ view === 'archive' ? 'Вернуть из архива' : 'Архивировать' }}
        </Button>
        <Button size="sm" variant="destructive" :disabled="!storageReady" @click="confirmDelete"><Trash2 />Удалить</Button>
        <Button size="icon-sm" variant="ghost" aria-label="Снять выбор" title="Снять выбор" @click="clearSelection"><X /></Button>
      </div>
    </Transition>
    <Dialog v-model:open="deleteOpen">
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Удалить выбранных авторов с доски?</DialogTitle>
          <DialogDescription>Будут скрыты авторы из выборки ({{ deleteIds.length }}). Существующие чаты и строки в общей таблице сохранятся.</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" @click="deleteOpen = false">Отмена</Button>
          <Button variant="destructive" @click="apply('delete', deleteIds); deleteOpen = false"><Trash2 />Удалить с доски</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </section>
</template>
