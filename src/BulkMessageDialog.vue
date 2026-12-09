<script setup lang="ts">
import { Send, X } from '@lucide/vue'
import { computed, shallowRef } from 'vue'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import type { Lead } from './demo'
import MessageComposer from './MessageComposer.vue'
import { quickReplyCommand, useQuickReplies } from './quickReplies'

const props = defineProps<{
  recipients: Pick<Lead, 'number' | 'telegram'>[]
  batch?: number
  disabled: boolean
  reuseCount?: number
}>()
const emit = defineEmits<{ send: []; exclude: [number]; reuse: []; restoreFocus: [Event] }>()
const open = defineModel<boolean>('open', { required: true })
const text = defineModel<string>('text', { required: true })
const images = defineModel<File[]>('images', { required: true })
const composer = shallowRef<InstanceType<typeof MessageComposer>>()
const { replies } = useQuickReplies()
const plural = new Intl.PluralRules('ru')
const sendLabel = computed(() => {
  const count = props.recipients.length
  return count ? `Отправить ${count} ${plural.select(count) === 'one' ? 'автору' : 'авторам'}` : 'Отправить'
})
const canSend = computed(() => props.recipients.length && (text.value.trim() || images.value.length) && quickReplyCommand(text.value, replies.value) === undefined)

function focusMessage(event: Event) {
  if (!composer.value) return
  event.preventDefault()
  composer.value.focus()
}
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent class="max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-xl" @open-auto-focus="focusMessage" @close-auto-focus="emit('restoreFocus', $event)">
      <DialogHeader class="border-b px-4 pt-4 pr-10 pb-3 text-start sm:px-5 sm:pr-10">
        <DialogTitle>{{ batch ? `Первая рассылка · Пачка №${batch}` : 'Общее демо-сообщение' }}</DialogTitle>
        <DialogDescription>{{ batch ? 'Сообщение появится по очереди в демо-чатах. Убранные здесь авторы останутся в пачке.' : 'Сообщение появится по очереди в диалогах из этого списка.' }}</DialogDescription>
      </DialogHeader>

      <div class="min-h-0 space-y-3 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5" role="region" aria-label="Редактор сообщения">
        <div class="space-y-2">
          <p class="text-xs font-medium" aria-live="polite">Получателей {{ recipients.length }}</p>
          <ul v-if="recipients.length" aria-label="Получатели" class="flex max-h-28 flex-wrap items-start gap-1.5 overflow-y-auto">
            <li v-for="recipient in recipients" :key="recipient.number" class="min-w-0 max-w-full">
              <Badge variant="secondary" class="max-w-full gap-1 pe-0.5">
                <span class="min-w-0 truncate">{{ recipient.telegram }}</span>
                <Button type="button" variant="ghost" size="icon-sm" :aria-label="`Убрать из этой отправки ${recipient.telegram}`" @click="emit('exclude', recipient.number)">
                  <X />
                </Button>
              </Badge>
            </li>
          </ul>
          <p v-else class="text-sm text-muted-foreground">Закройте окно и выберите контакты в очереди.</p>
        </div>

        <template v-if="recipients.length">
          <div v-if="reuseCount" class="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/30 px-3 py-2">
            <p class="text-xs text-muted-foreground">Есть черновик для другой группы. Получателей в ней {{ reuseCount }}.</p>
            <Button type="button" variant="outline" size="sm" @click="emit('reuse')">Использовать этот текст</Button>
          </div>
          <MessageComposer ref="composer" v-model:text="text" v-model:images="images" label="Текст сообщения" large />
        </template>
      </div>

      <DialogFooter class="mx-0 mb-0 px-4 py-3 sm:px-5">
        <Button type="button" :disabled="!canSend || disabled" @click="emit('send')">
          {{ sendLabel }} <Send />
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
