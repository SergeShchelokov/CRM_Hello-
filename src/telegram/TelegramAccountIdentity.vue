<script setup lang="ts">
import { computed } from 'vue'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import type { AccountNotice } from './workspace'
import { telegramAvatarUrl, telegramInitials, type TelegramOperatorProfile, type TelegramTestState } from './api'

const props = defineProps<{
  account: string; label: string; profile?: TelegramOperatorProfile; phase?: TelegramTestState['phase']; notice?: AccountNotice | null; showHandle?: boolean; compact?: boolean
}>()
const noticeLabels: Record<AccountNotice, string> = { spam: 'Спам', blocked: 'Блокировка', warning: 'Предупреждение' }
const name = computed(() => props.profile?.name || props.label)
const lastSeen = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
const status = computed(() => {
  if (!props.phase || props.phase === 'connecting') return 'Подключение…'
  if (props.phase === 'idle') return 'Не подключён'
  if (props.phase !== 'ready') return props.phase === 'error' ? 'Нет подключения' : 'Требуется вход'
  const value = props.profile?.status
  switch (value?._) {
    case 'qaSimulation': return 'Симуляция'
    case 'userStatusOnline': return (value.expires ?? 0) > Date.now() / 1000 ? 'В сети' : 'В сети недавно'
    case 'userStatusOffline': return value.was_online ? 'Последний раз в сети ' + lastSeen.format(value.was_online * 1000) : 'Не в сети'
    case 'userStatusRecently': return 'В сети недавно'
    case 'userStatusLastWeek': return 'В сети в течение недели'
    case 'userStatusLastMonth': return 'В сети в течение месяца'
    default: return 'Статус недоступен'
  }
})
</script>

<template>
  <span class="flex min-w-0 flex-1 items-center gap-2.5 text-left">
    <span class="relative shrink-0">
      <Avatar size="lg" aria-hidden="true">
        <AvatarImage v-if="phase === 'ready' && profile?.avatarId" :key="profile.avatarId"
          :src="telegramAvatarUrl(account, 'self', profile.avatarId)" alt="" />
        <AvatarFallback class="bg-muted font-semibold text-muted-foreground">{{ telegramInitials(name) }}</AvatarFallback>
      </Avatar>
      <span v-if="status === 'В сети'" aria-hidden="true" class="absolute bottom-0 right-0 size-2.5 rounded-full bg-action-primary ring-2 ring-card" />
    </span>
    <span class="min-w-0 flex-1">
      <span class="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span class="min-w-0 truncate text-base leading-6" :title="label">{{ name }}</span>
        <Badge v-if="notice" role="status" :variant="notice === 'warning' ? 'secondary' : 'destructive'">
          <span class="sr-only">Уведомление Telegram. </span>{{ noticeLabels[notice] }}
        </Badge>
      </span>
      <span v-if="showHandle && label !== name" class="block truncate text-xs text-muted-foreground">{{ label }}</span>
      <span class="block truncate text-xs text-muted-foreground" :class="{ 'sr-only': compact && phase === 'ready' && showHandle && label !== name }" :title="status">{{ status }}</span>
    </span>
  </span>
</template>
