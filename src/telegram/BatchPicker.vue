<script setup lang="ts">
import { computed, onMounted, ref, useId } from 'vue'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import TelegramAccountIdentity from './TelegramAccountIdentity.vue'
import { workspaceRequest, type BatchAssignment, type BatchOption, type Operator } from './workspace'

const props = defineProps<{ account: Operator; previous: number | null; usedBatches: Set<number>; queuedBatches: Set<number>; reservedBatches: Set<number>; assignedTo: Map<number, string> }>()
const emit = defineEmits<{ close: []; saved: [assignments: BatchAssignment[]] }>()
const batches = ref<BatchOption[]>([])
const selected = ref(props.previous)
const expanded = ref(false)
const trigger = ref<HTMLButtonElement>()
const pending = ref(false)
const error = ref('')
const listId = useId()
const selectedOwner = ref(props.previous === null ? undefined : props.assignedTo.get(props.previous))
const canSave = computed(() => !pending.value && props.account.ready && !props.account.hold && !props.account.notice
  && selected.value !== null && !props.reservedBatches.has(selected.value))
const remaining = computed(() => batches.value.filter(item => !props.usedBatches.has(item.number) && !props.reservedBatches.has(item.number)).length)

function marked(number: number) {
  const owner = props.assignedTo.get(number)
  return selected.value === number || (owner && owner !== props.account.name) || props.queuedBatches.has(number)
}

async function load() {
  pending.value = true
  error.value = ''
  try { batches.value = await workspaceRequest<BatchOption[]>('catalog') }
  catch (cause) { error.value = cause instanceof Error ? cause.message : 'Не удалось загрузить пачки.' }
  finally { pending.value = false }
}
onMounted(load)
function dismissList(event: Event) {
  if (!expanded.value) return
  event.preventDefault()
  expanded.value = false
  trigger.value?.focus()
}
async function save() {
  if (!canSave.value) return
  pending.value = true
  error.value = ''
  try {
    const { assignments } = await workspaceRequest<{ assignments: BatchAssignment[] }>('assign-batch', { batch:selected.value, previous:props.previous, previousOwner:selectedOwner.value ?? null }, props.account.name)
    emit('saved', assignments)
    emit('close')
  } catch (cause) { error.value = cause instanceof Error ? cause.message : 'Не удалось назначить пачку.' }
  finally { pending.value = false }
}
</script>

<template>
  <Dialog :open="true" @update:open="value => { if (!value && !pending) emit('close') }">
    <DialogContent data-batch-picker :show-close-button="false" @pointer-down-outside="dismissList" @escape-key-down="dismissList" @click="expanded=false"
      class="top-[min(18dvh,210px)] flex min-h-[272px] max-w-[calc(100%-1rem)] translate-y-0 flex-col gap-2.5 rounded-2xl bg-card p-4 sm:max-w-[439px]">
      <div class="flex items-center justify-between">
        <DialogTitle class="text-lg leading-6">Назначьте пачку</DialogTitle>
        <DialogClose as-child><Button variant="ghost" size="icon-sm" aria-label="Закрыть выбор пачки"><span class="batch-close size-6 bg-current" /></Button></DialogClose>
      </div>
      <DialogDescription class="sr-only">Выберите пачку для аккаунта {{ account.label || '@' + account.name }}.</DialogDescription>
      <div class="flex min-h-10"><TelegramAccountIdentity :account="account.name" :label="account.label || '@' + account.name" :profile="account.profile" :phase="account.ready ? 'ready' : 'idle'" show-handle compact /></div>
      <div class="relative" @click.stop>
        <button ref="trigger" class="flex h-10 w-full items-center justify-between rounded-2xl bg-muted px-4 text-left" :aria-expanded="expanded" :aria-controls="listId"
          @click="expanded=!expanded">
          {{ selected ? (batches.find(item => item.number === selected)?.name ?? 'Пачка №' + selected) : 'Выберите пачку' }}<span class="batch-expand size-6 bg-current" />
        </button>
        <div v-if="expanded" :id="listId" class="batch-options absolute inset-x-0 top-full z-10 mt-1 flex flex-col rounded-2xl bg-muted p-1.5 shadow-lg">
          <div role="group" aria-label="Пачки" class="min-h-0 space-y-2 overflow-y-auto overscroll-contain">
            <button v-for="batch in batches" :key="batch.number" type="button" :aria-pressed="selected===batch.number"
              :disabled="reservedBatches.has(batch.number)"
              :title="queuedBatches.has(batch.number) ? 'Пачка занята или приостановлена' : reservedBatches.has(batch.number) ? 'Пачка снята с очереди. Выбор станет доступен после снятия ограничения аккаунта.' : usedBatches.has(batch.number) ? 'В этой пачке уже были отправки. Можно выбрать снова.' : undefined"
              :class="{ 'bg-foreground/5': marked(batch.number), 'text-muted-foreground opacity-55': usedBatches.has(batch.number) }"
              class="flex h-8 w-full items-center justify-between rounded-md px-2 text-left cursor-pointer disabled:cursor-not-allowed disabled:opacity-55 enabled:hover:bg-foreground/15 focus-visible:bg-foreground/15"
              @click="selected=batch.number; selectedOwner=assignedTo.get(batch.number); expanded=false; trigger?.focus()">
              <span>{{ batch.name ?? 'Пачка №' + batch.number }}<span v-if="batch.name" class="ml-2 text-xs text-muted-foreground">{{ batch.count }}</span></span>
              <span v-if="queuedBatches.has(batch.number)" class="text-xs">Занята</span>
              <span v-else-if="reservedBatches.has(batch.number)" class="shrink-0 text-xs">Снята · ограничение</span>
              <img v-else-if="usedBatches.has(batch.number) && !marked(batch.number)" src="@/assets/batches/batch-used.svg" alt="Были отправки" width="24" height="24">
              <img v-else-if="marked(batch.number)" src="@/assets/batches/batch-selected.svg"
                :alt="assignedTo.has(batch.number) ? 'Назначена @' + assignedTo.get(batch.number) : queuedBatches.has(batch.number) ? 'В очереди' : 'Выбрана'"
                :title="assignedTo.has(batch.number) ? 'Назначена @' + assignedTo.get(batch.number) : undefined" width="24" height="24">
            </button>
            <p v-if="!batches.length" class="p-2 text-muted-foreground">{{ pending ? 'Загрузка…' : error ? 'Каталог недоступен.' : 'Проверенных пачек пока нет.' }}</p>
          </div>
          <div class="shrink-0 px-2.5 py-3 text-xs text-muted-foreground" role="status">Осталось пачек: {{ remaining }}</div>
        </div>
      </div>
      <p v-if="error" role="alert" class="text-sm text-destructive">{{ error }} <button v-if="!batches.length" class="underline" @click="load">Повторить</button></p>
      <footer class="mt-auto flex justify-end gap-2.5">
        <DialogClose as-child><Button variant="ghost" class="h-10">Отменить</Button></DialogClose>
        <Button class="h-10" :disabled="!canSave" @click="save">
          {{ selectedOwner && selectedOwner !== account.name ? 'Переназначить' : 'Выбрать' }}
        </Button>
      </footer>
    </DialogContent>
  </Dialog>
</template>

<style scoped>
:global([data-slot="dialog-overlay"]:has(+ [data-batch-picker])) { background: rgb(0 0 0 / 60%); backdrop-filter: blur(7px); }
.batch-options { max-height: min(702px, calc(82dvh - 152px)); }
.batch-close { mask: url('@/assets/batches/batch-close.svg') center / contain no-repeat; }
.batch-expand { mask: url('@/assets/batches/batch-expand.svg') center / contain no-repeat; }
</style>
