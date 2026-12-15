<script setup lang="ts">
import { computed, useId } from 'vue'
import { SelectContent, SelectItem, SelectItemIndicator, SelectItemText, SelectPortal, SelectRoot, SelectTrigger, SelectValue, SelectViewport } from 'reka-ui'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { replyLabels, telegramAvatarUrl, telegramInitials, type ChatStatus, type TelegramChat } from './api'
const props = defineProps<{ chat: TelegramChat; operator?: string; status: ChatStatus; disabled?: boolean }>()
const emit = defineEmits<{ categorize: [ChatStatus] }>()
const statusId = useId()
const statusLabels = { new: 'Новый', ...replyLabels }
const statusOptions = computed(() => props.status === 'new' ? statusLabels : replyLabels)
const facts = computed(() => {
  const p = props.chat.profile
  return p ? [['Пачка','№'+p.batch],['Город',p.city],['Как найден',p.topic],['Просмотры Reels',p.views],['Дата проверки',p.checked],
    ['Активность',p.activity],['Подтверждение Telegram',p.telegramEvidence],['Источник города',p.cityEvidence]].filter(pair=>pair[1]) : []
})
</script>
<template>
  <div class="space-y-4 p-4">
    <div class="flex min-w-0 items-center gap-3">
      <Avatar size="lg" aria-hidden="true">
        <AvatarImage v-if="chat.avatarId" :src="telegramAvatarUrl(operator, chat.id, chat.avatarId)" alt="" />
        <AvatarFallback>{{ telegramInitials(chat.title || chat.recipient) }}</AvatarFallback>
      </Avatar>
      <div class="min-w-0"><h3 class="break-words font-semibold">{{ chat.title || chat.recipient }}</h3>
        <a v-if="chat.username" :href="'https://t.me/'+encodeURIComponent(chat.username)" target="_blank" rel="noopener noreferrer" class="break-all text-sm underline">@{{ chat.username }}</a>
        <p v-if="chat.isContact" class="text-xs text-muted-foreground">В контактах Telegram</p>
      </div>
    </div>
    <a v-if="chat.profile?.instagramUrl" :href="chat.profile.instagramUrl" target="_blank" rel="noopener noreferrer" class="block text-sm underline">Instagram · {{ chat.profile.instagram }}</a>
    <div class="border-t pt-3">
      <label :for="statusId" class="block text-xs text-muted-foreground">Статус диалога</label>
      <SelectRoot :model-value="status" :disabled="disabled" @update:model-value="value => { if (value !== status) emit('categorize', value) }">
        <SelectTrigger :id="statusId" class="mt-1 flex h-10 w-full items-center justify-between rounded-2xl bg-muted px-4 text-left text-sm focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-55">
          <SelectValue>{{ statusLabels[status] }}</SelectValue>
          <span aria-hidden="true" class="status-chevron size-6 shrink-0 bg-current" />
        </SelectTrigger>
        <SelectPortal>
          <SelectContent position="popper" align="start" :side-offset="4" :collision-padding="8"
            class="z-50 w-(--reka-select-trigger-width) overflow-hidden rounded-2xl bg-muted text-sm text-foreground shadow-lg">
            <SelectViewport class="max-h-(--reka-select-content-available-height) space-y-2 overflow-y-auto overscroll-contain p-1.5">
              <SelectItem v-for="(label, id) in statusOptions" :key="id" :value="id"
                :class="{ 'bg-foreground/5': id === status }"
                class="flex h-8 cursor-pointer items-center justify-between rounded-md px-2 outline-none select-none hover:bg-foreground/15 data-highlighted:bg-foreground/15">
                <SelectItemText>{{ label }}</SelectItemText>
                <SelectItemIndicator><img src="@/assets/batches/batch-selected.svg" width="24" height="24" alt="" /></SelectItemIndicator>
              </SelectItem>
            </SelectViewport>
          </SelectContent>
        </SelectPortal>
      </SelectRoot>
    </div>
    <dl v-if="facts.length" class="space-y-3 border-t pt-3">
      <div v-for="[label,value] in facts" :key="label">
        <dt class="text-xs text-muted-foreground">{{ label }}</dt><dd class="break-words text-sm">{{ value }}</dd>
      </div>
    </dl>
    <p v-else class="text-xs text-muted-foreground">Контакт из Telegram. Пачка не назначена.</p>
  </div>
</template>

<style scoped>
.status-chevron { mask: url('@/assets/batches/batch-expand.svg') center / contain no-repeat; }
</style>
