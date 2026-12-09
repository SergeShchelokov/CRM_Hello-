<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { Trash2 } from '@lucide/vue'
import { useLocalStorage } from '@vueuse/core'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useQuickReplies } from '../quickReplies'
import EmojiPackGrid from './EmojiPackGrid.vue'
import { smiEmoji } from './smi-emoji'
import { readDraft } from './text-links.mjs'
import { workspaceRequest } from './workspace'

type Pack = { id: string; name?: string; title: string; count: number }
type Catalog = { sets: Pack[]; quickReplyIds: string[]; quickRepliesUnavailable?: boolean; accountLabel?: string }

const props = defineProps<{ operator: string }>()
const emit = defineEmits<{ pick: [string] }>()
const { replies } = useQuickReplies()
const local = computed(() => {
  const result = new Map<string, string>()
  for (const reply of replies.value) {
    const draft = readDraft(reply.text)
    for (const { id, offset, length } of draft.emojis ?? []) {
      result.set(id, draft.text.slice(offset, offset + length))
    }
  }
  return result
})
const catalog = shallowRef<Catalog>()
const removed = new Set<string>()
const catalogError = ref(false)
const catalogLoading = ref(true)
const reload = ref(0)
watch(reload, async (_, __, cleanup) => {
  const controller = new AbortController()
  cleanup(() => controller.abort())
  catalogError.value = false
  catalogLoading.value = true
  try {
    const result = await workspaceRequest<Catalog>('emoji-catalog', {}, props.operator, controller.signal)
    if (!Array.isArray(result.sets) || !Array.isArray(result.quickReplyIds)) throw new Error('Неверный каталог эмодзи.')
    if (!controller.signal.aborted) catalog.value = { ...result, sets: result.sets.filter(set => !removed.has(set.id)) }
  } catch {
    if (!controller.signal.aborted) catalogError.value = true
  } finally {
    if (!controller.signal.aborted) catalogLoading.value = false
  }
}, { immediate: true })

const quickIds = computed(() => [...new Set([...local.value.keys(), ...(catalog.value?.quickReplyIds ?? [])])])
const smiHidden = useLocalStorage('hello-crm-hide-smi/' + props.operator, false)
const isSmi = (set: Pack) => set.name?.toLowerCase() === 'one_smi'
const localSmi = { id:'local-smi', title:'SMI#1', count:smiEmoji.size }
const groups = computed(() => [
  ...(quickIds.value.length ? [{ id: 'quick', title: 'Из быстрых ответов', count: quickIds.value.length }] : []),
  ...(catalog.value?.sets ?? []),
  ...(!smiHidden.value && (catalog.value || catalogError.value) && !catalog.value?.sets.some(isSmi) ? [localSmi] : []),
])
const panel = ref<HTMLElement>()
const trashButton = shallowRef<HTMLElement>()
const removeTarget = shallowRef<Pack>()
const removing = ref(false)
const removeError = ref('')

function confirmRemoval(group: Pack, trigger: EventTarget | null) {
  if (group.id !== localSmi.id && !catalog.value?.sets.some(set => set.id === group.id)) return
  trashButton.value = trigger instanceof HTMLElement ? trigger : undefined
  removeError.value = ''
  removeTarget.value = group
}
async function removePack() {
  const group = removeTarget.value
  if (!group || removing.value) return
  removing.value = true
  removeError.value = ''
  try {
    if (group.id !== localSmi.id) {
      const result = await workspaceRequest<{ removed: boolean }>('emoji-remove-set', { id: group.id, confirmed: 'yes' }, props.operator)
      if (!result.removed) throw new Error('Не удалось удалить набор.')
      removed.add(group.id)
      if (catalog.value) catalog.value = { ...catalog.value, sets: catalog.value.sets.filter(set => set.id !== group.id) }
    }
    if (group.id === localSmi.id || isSmi(group)) smiHidden.value = true
    removeTarget.value = undefined
  } catch (err) {
    removeError.value = err instanceof Error ? err.message : 'Не удалось удалить набор.'
  } finally {
    removing.value = false
  }
}
function restoreFocus() {
  nextTick(() => (trashButton.value?.isConnected ? trashButton.value : panel.value)?.focus({ preventScroll:true }))
}
</script>

<template>
  <div ref="panel" tabindex="-1" class="min-w-0 space-y-2">
    <p v-if="catalogError || catalog?.quickRepliesUnavailable" role="status" class="text-xs text-muted-foreground">
      {{ catalogError ? 'Не удалось загрузить наборы аккаунта.' : 'Эмодзи быстрых ответов Telegram загружены не полностью.' }}
      <button type="button" class="underline" @click="reload++">Повторить</button>
    </p>
    <p v-if="catalogLoading" role="status" class="text-xs text-muted-foreground">Загрузка наборов…</p>
    <p v-if="!catalogLoading && !catalogError && !groups.length" class="text-xs text-muted-foreground">Пока нет наборов эмодзи.</p>
    <div v-if="groups.length" class="space-y-3" aria-label="Группы эмодзи" role="group">
      <section v-for="group in groups" :key="group.id" class="min-w-0 rounded-md border bg-background">
        <div class="flex min-w-0 items-center gap-1 px-1">
          <h3 class="flex min-h-9 min-w-0 flex-1 items-center gap-2 px-1.5 text-sm font-medium">
            <span class="truncate">{{ group.title }}</span><span class="text-xs tabular-nums text-muted-foreground">{{ group.count }}</span>
          </h3>
          <Button v-if="group.id !== 'quick'" type="button" size="icon-sm" variant="ghost" class="shrink-0 text-muted-foreground hover:text-destructive"
            :aria-label="group.id === localSmi.id ? 'Убрать ' + group.title + ' из CRM' : 'Удалить набор «' + group.title + '»'"
            :title="group.id === localSmi.id ? 'Убрать из CRM' : 'Удалить набор'" @click="confirmRemoval(group, $event.currentTarget)"><Trash2 /></Button>
        </div>
        <EmojiPackGrid :group="group" :operator="operator" :quick-ids="group.id === 'quick' ? quickIds : undefined" :local="local" @pick="emit('pick', $event)" />
      </section>
    </div>
    <Dialog v-if="removeTarget" :open="true" @update:open="open => { if (!open && !removing) removeTarget = undefined }">
      <DialogContent :show-close-button="false" @close-auto-focus.prevent="restoreFocus">
        <DialogHeader>
          <DialogTitle>{{ removeTarget.id === localSmi.id ? 'Убрать ' + removeTarget.title + ' из CRM?' : 'Удалить набор «' + removeTarget.title + '»?' }}</DialogTitle>
          <DialogDescription v-if="removeTarget.id === localSmi.id">Встроенный набор будет скрыт в CRM у аккаунта {{ catalog?.accountLabel || operator }}.</DialogDescription>
          <DialogDescription v-else>Набор будет удалён из установленных в Telegram у аккаунта {{ catalog?.accountLabel || operator }}.</DialogDescription>
        </DialogHeader>
        <p v-if="removeError" role="alert" class="text-sm text-destructive">{{ removeError }}</p>
        <div class="flex justify-end gap-2">
          <Button type="button" variant="outline" :disabled="removing" @click="removeTarget = undefined">Отмена</Button>
          <Button type="button" variant="destructive" :disabled="removing" @click="removePack">{{ removeTarget.id === localSmi.id ? 'Убрать из CRM' : removing ? 'Удаляем…' : 'Удалить' }}</Button>
        </div>
      </DialogContent>
    </Dialog>
  </div>
</template>
