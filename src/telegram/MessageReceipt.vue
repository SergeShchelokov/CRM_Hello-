<script setup lang="ts">
import { Check, CheckCheck, CircleAlert, Clock3, Pin } from '@lucide/vue'
import type { TelegramTestMessage } from './api'
defineProps<{ message: TelegramTestMessage; pinned?: boolean }>()
const clock = new Intl.DateTimeFormat('ru', { hour: '2-digit', minute: '2-digit' })
const receipts = {
  sending: { icon: Clock3, label: 'Отправляется' }, sent: { icon: Check, label: 'Отправлено' },
  read: { icon: CheckCheck, label: 'Прочитано' }, failed: { icon: CircleAlert, label: 'Ошибка отправки' },
}
</script>
<template>
  <Pin v-if="pinned || message.pinned" class="size-3" role="img" aria-label="Закреплено" />
  <time :datetime="new Date(message.date * 1000).toISOString()">{{ clock.format(message.date * 1000) }}</time>
  <span v-if="message.outgoing" role="img" :aria-label="receipts[message.state].label" :title="receipts[message.state].label"
    :class="{ 'text-destructive': message.state === 'failed', 'text-lime-700 dark:text-action-primary': message.state === 'read' }">
    <component :is="receipts[message.state].icon" class="size-4" aria-hidden="true" />
  </span>
</template>
