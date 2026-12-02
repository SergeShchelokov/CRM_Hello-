<script setup lang="ts">
import { Check, ChevronDown, GripVertical, Minus, Send, Star } from '@lucide/vue'
import { computed, ref } from 'vue'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { checkedState, type BoardMarks } from './boardState'
import { batchProgress, canSendFirst, hasFirstMessage, type Batch, type Lead, type Profile } from './demo'

const props = defineProps<{
  batch: Batch
  working: boolean
  selected: Set<number>
  marks: BoardMarks
  archived: boolean
  storageReady: boolean
  sending: boolean
}>()
const emit = defineEmits<{
  toggle: [number[], boolean]
  drag: [DragEvent]
  endDrag: []
  first: [number[]]
  chats: []
  exclude: [number]
  restore: [number]
}>()
const open = ref(false)
const state = computed(() => checkedState(props.batch.contacts, props.selected))
const ids = computed(() => props.batch.contacts.map(a => a.number))
const favorite = computed(() => ids.value.every(id => props.marks[id]?.favorite))
const draggable = computed(() => !props.working && !props.archived && props.storageReady)
const checkboxId = computed(() => 'batch-' + (props.working ? 'work-' : 'ready-') + props.batch.number)
function isLead(author: Profile): author is Lead { return 'messages' in author }
const leads = computed(() => props.batch.contacts.filter(isLead))
const progress = computed(() => batchProgress(leads.value))
const firstIds = computed(() => leads.value.filter(a => canSendFirst(a) && (!props.selected.size || props.selected.has(a.number))).map(a => a.number))

function progressLabel(author: Lead) {
  if (hasFirstMessage(author)) return 'Первое сообщение отправлено'
  if (author.excluded) return 'Исключён из пачки'
  if (!author.telegramUrl) return 'Telegram не подтверждён'
  return author.status === 'declined' ? 'Отказ' : 'Ожидает первого сообщения'
}
</script>

<template>
  <Card class="gap-2 p-3" :class="{ 'ring-1 ring-action-primary/60': state !== false }">
    <div class="flex items-center gap-3" :class="{ 'cursor-grab active:cursor-grabbing': draggable }" :draggable="draggable"
      :title="draggable ? 'Перетащите пачку или отмеченных в ней авторов в работу' : undefined"
      @dragstart="emit('drag', $event)" @dragend="emit('endDrag')">
      <Checkbox :id="checkboxId" :aria-label="'Выбрать пачку №' + batch.number" :model-value="state" class="border-muted-foreground/60"
        @update:model-value="emit('toggle', ids, $event === true)">
        <Minus v-if="state === 'indeterminate'" /><Check v-else />
      </Checkbox>
      <label :for="checkboxId" class="flex min-w-0 flex-1 items-center gap-1.5 py-1 text-sm font-medium">
        Пачка №{{ batch.number }} <Star v-if="favorite" class="size-3.5 fill-current" aria-label="В избранном" />
      </label>
      <span class="shrink-0 text-xs tabular-nums text-muted-foreground">Авторов · {{ ids.length }}</span>
      <GripVertical v-if="draggable" aria-hidden="true" class="size-4 shrink-0 text-muted-foreground" />
    </div>
    <template v-if="working && !archived">
      <progress class="block h-1.5 w-full overflow-hidden rounded-full bg-muted [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:bg-action-primary [&::-moz-progress-bar]:bg-action-primary"
        :value="progress.sent + progress.excluded" :max="ids.length" :aria-label="'Прогресс пачки №' + batch.number" />
      <p class="text-xs tabular-nums text-muted-foreground">
        Отправлено {{ progress.sent }} · Исключено {{ progress.excluded }} · Осталось {{ progress.pending }}
      </p>
      <div class="flex flex-wrap gap-2">
        <Button size="sm" :disabled="sending || !firstIds.length || !storageReady" @click="emit('first', firstIds)">
          <Send /> Первая рассылка · {{ firstIds.length }}
        </Button>
        <Button size="sm" variant="outline" @click="emit('chats')">Открыть чаты</Button>
      </div>
    </template>
    <details class="group" @toggle="open = ($event.currentTarget as HTMLDetailsElement).open">
      <summary class="flex w-fit cursor-pointer list-none items-center gap-1 rounded-md px-1 py-1 text-xs text-muted-foreground hover:text-foreground">
        <ChevronDown class="size-3.5 -rotate-90 group-open:rotate-0" aria-hidden="true" /> Состав
      </summary>
      <ul v-if="open" class="mt-1 divide-y" :aria-label="'Авторы пачки №' + batch.number">
        <li v-for="author in batch.contacts" :key="author.number" class="flex items-center gap-2 px-1 py-2 text-xs">
          <Checkbox :id="checkboxId + '-' + author.number" :model-value="selected.has(author.number)"
            :aria-label="'Выбрать автора ' + author.instagram" class="border-muted-foreground/60"
            @update:model-value="emit('toggle', [author.number], $event === true)" />
          <label :for="checkboxId + '-' + author.number" class="min-w-0 flex-1 cursor-pointer">
            <span class="text-muted-foreground">№{{ author.number }}</span>
            <span class="ms-1 break-all font-medium">{{ author.instagram }}</span>
            <Star v-if="marks[author.number]?.favorite" class="ms-1 inline size-3 fill-current" aria-label="В избранном" />
            <span class="block break-all text-muted-foreground">{{ isLead(author) ? progressLabel(author) : author.telegram }}</span>
          </label>
          <Button v-if="isLead(author) && !hasFirstMessage(author) && !archived" variant="outline" size="sm" :disabled="!storageReady"
            :aria-label="(author.excluded ? 'Вернуть ' : 'Исключить из пачки ') + author.instagram"
            @click="author.excluded ? emit('restore', author.number) : emit('exclude', author.number)">
            {{ author.excluded ? 'Вернуть' : 'Исключить из пачки' }}
          </Button>
          <span v-else-if="!working" class="max-w-[30%] text-end text-muted-foreground">{{ author.city }}</span>
        </li>
      </ul>
    </details>
  </Card>
</template>
