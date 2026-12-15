<script setup lang="ts">
import { computed, nextTick, onDeactivated, ref, useId, watch } from 'vue'
import { X } from '@lucide/vue'
import { Input } from '@/components/ui/input'
import type { TelegramContact } from './api'
import { workspaceRequest } from './workspace'

const props = defineProps<{
  operator: string; ready: boolean; identityRevision?: number
  visible?: boolean; disabled?: boolean; openContact: (contact: TelegramContact) => Promise<void>
}>()

const query = ref('')
const focused = ref(false)
const rows = ref<TelegramContact[]>([])
const active = ref(-1)
const loading = ref(false)
const opening = ref(false)
const error = ref('')
const root = ref<HTMLElement>()
const listId = useId()
const expanded = computed(() => Boolean(props.ready && props.visible !== false && focused.value && query.value.trim()))
function clear() {
  query.value = ''
  focused.value = false
  error.value = ''
}
onDeactivated(clear)
watch(() => props.operator, clear)
watch([() => query.value.trim(), () => props.operator, expanded, () => props.identityRevision], ([term, account, show], previous, onCleanup) => {
  if (term !== previous[0] || account !== previous[1] || show !== previous[2]) {
    rows.value = []
    active.value = -1
  }
  error.value = ''
  loading.value = show
  if (!show) return
  const controller = new AbortController()
  const timer = window.setTimeout(async () => {
    try {
      const result = await workspaceRequest<TelegramContact[]>('search-contacts', { query: term }, account, controller.signal)
      if (!controller.signal.aborted) {
        rows.value = result
        active.value = result.length ? 0 : -1
      }
    } catch (cause) {
      if (!controller.signal.aborted) error.value = cause instanceof Error ? cause.message : 'Не удалось найти контакты.'
    } finally { if (!controller.signal.aborted) loading.value = false }
  }, 320)
  onCleanup(() => { clearTimeout(timer); controller.abort() })
}, { flush: 'sync' })

async function choose(contact?: TelegramContact) {
  if (!contact || opening.value || props.disabled || !props.ready) return
  const account = props.operator
  opening.value = true
  error.value = ''
  try {
    await props.openContact(contact)
    if (account === props.operator) clear()
  } catch (cause) {
    if (account === props.operator) error.value = cause instanceof Error ? cause.message : 'Не удалось открыть диалог.'
  } finally { opening.value = false }
}
function move(step: number) {
  if (!rows.value.length) return
  active.value = (active.value + step + rows.value.length) % rows.value.length
  void nextTick(() => document.getElementById(listId + '-' + active.value)?.scrollIntoView({ block: 'nearest' }))
}
function leave(event: FocusEvent) {
  if (!root.value?.contains(event.relatedTarget as Node | null)) focused.value = false
}
</script>

<template>
    <div ref="root" class="relative min-w-0 flex-1" @focusout="leave">
      <span aria-hidden="true" class="search-icon pointer-events-none absolute start-2 top-1/2 z-10 size-6 -translate-y-1/2 bg-muted-foreground" />
      <Input v-model="query" role="combobox" aria-label="Поиск контакта" placeholder="Имя или @username" maxlength="96" autocomplete="off"
        aria-autocomplete="list" :aria-expanded="expanded" :aria-controls="expanded ? listId : undefined"
        :aria-activedescendant="expanded && active >= 0 ? listId + '-' + active : undefined"
        :disabled="!ready || (disabled && !opening)" :readonly="opening" class="chat-panel h-10 rounded-2xl border-transparent bg-muted/70 ps-[42px] pe-8 text-xs dark:bg-card"
        @focus="focused = true" @click="focused = true" @input="focused = true"
        @keydown.down.prevent="move(1)" @keydown.up.prevent="move(-1)"
        @keydown.enter.prevent="expanded && choose(rows[active])" @keydown.esc.stop="clear" />
      <button v-if="query" type="button" aria-label="Очистить поиск" :disabled="opening"
        class="absolute end-1.5 top-1/2 grid size-6 -translate-y-1/2 place-items-center rounded text-muted-foreground hover:text-foreground focus-visible:outline-2"
        @mousedown.prevent @click="clear"><X class="size-3.5" /></button>
      <div v-if="expanded" class="absolute inset-x-0 top-full z-30 mt-1 rounded-lg border bg-popover p-1 text-popover-foreground shadow-md">
        <p v-if="error" role="alert" class="px-2 py-2 text-xs text-destructive">{{ error }}</p>
        <p v-else-if="loading || opening || !rows.length" role="status" class="px-2 py-2 text-xs text-muted-foreground">
          {{ opening ? 'Открываем диалог…' : loading ? 'Ищем…' : 'Контакты не найдены' }}
        </p>
        <ul :id="listId" role="listbox" aria-label="Найденные контакты" class="max-h-[min(15rem,35dvh)] overflow-y-auto">
          <li v-for="(contact, index) in rows" :id="listId + '-' + index" :key="contact.id" role="option"
            :aria-selected="index === active" class="cursor-pointer rounded-md px-2 py-1.5"
            :class="{ 'bg-accent text-accent-foreground': index === active }"
            @mousemove="active = index" @mousedown.prevent @click="choose(contact)">
            <p class="truncate text-sm font-medium">{{ contact.name }}</p>
            <p class="truncate text-xs text-muted-foreground">{{ contact.username ? '@' + contact.username : 'ID ' + contact.id }}</p>
          </li>
        </ul>
      </div>
    </div>
</template>

<style scoped>
.search-icon { mask: url('../assets/chat/contact-search.svg') center / contain no-repeat; }
</style>
