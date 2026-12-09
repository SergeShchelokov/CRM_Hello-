<script setup lang="ts">
import { ref, watch } from 'vue'
import { X } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { workspaceRequest } from './workspace'
import { emojiAsset, smiEmoji } from './smi-emoji'
import { writeDraft } from './text-links.mjs'
import AccountEmojiPicker from './AccountEmojiPicker.vue'
const props = defineProps<{ operator?: string }>()
const emit = defineEmits<{ pick:[string] }>()
const open = ref(false)
let picked: string | undefined
const common = '😀 😃 😄 😁 😆 😅 😂 🤣 😊 😇 🙂 🙃 😉 😍 🥰 😘 😋 😛 🤗 🤔 🫡 🤩 🥳 😎 😢 😭 😮 😴 🙏 👋 🤝 👍 👎 👏 💪 ✨ 🔥 🎉 🎁 ❤️ 🧡 💛 💚 💙 💜 🤍 🌸 🌿 ⭐ ✅ 💯 ☕ 📸'.split(' ')
const query = ref('')
const items = ref(common)
const status = ref('')
const tab = ref<'standard' | 'account' | 'smi'>(props.operator ? 'account' : 'standard')
watch(open, visible => {
  if (visible) {
    picked = undefined
    query.value = ''
    tab.value = props.operator ? 'account' : 'standard'
  }
})
function choose(value: string) {
  picked = value
  open.value = false
}
function returnToEditor(event: Event) {
  if (picked === undefined) return
  event.preventDefault()
  emit('pick', picked)
  picked = undefined
}
watch([query, () => props.operator, tab, open],([value, operator, currentTab, visible],_,cleanup)=>{
  const term = value.trim()
  if (!visible || currentTab !== 'standard') return
  if (!term) { items.value=common; status.value=''; return }
  let current=true
  items.value=[]; status.value='Ищем…'
  const timer = window.setTimeout(async()=>{
    try {
      const data = await workspaceRequest<{emojis:string[]}>('emojis',{query:term},operator)
      if (current) { items.value=data.emojis; status.value=data.emojis.length ? '' : 'Ничего не найдено.' }
    } catch { if (current) status.value='Поиск Telegram сейчас недоступен.' }
  },220)
  cleanup(()=>{current=false;window.clearTimeout(timer)})
})
</script>
<template>
  <Dialog v-model:open="open">
    <DialogTrigger as-child><slot /></DialogTrigger>
    <DialogContent data-emoji-picker :show-close-button="false" class="flex h-[min(645px,calc(100dvh-1rem))] max-w-[calc(100%-1rem)] flex-col gap-3 overflow-hidden rounded-xl border bg-background p-4 dark:bg-[#0f0f11] sm:max-w-[862px]"
      @close-auto-focus="returnToEditor">
      <div class="flex items-center justify-between">
        <DialogTitle class="text-sm font-medium">Эмодзи</DialogTitle>
        <DialogClose as-child><Button type="button" variant="ghost" size="icon-sm" aria-label="Закрыть эмодзи"><X /></Button></DialogClose>
      </div>
      <DialogDescription class="sr-only">Выберите эмодзи для вставки в сообщение.</DialogDescription>
      <div class="flex flex-wrap gap-1 text-xs" role="group" aria-label="Источник эмодзи">
        <button v-if="operator" type="button" :aria-pressed="tab === 'account'" class="rounded-md px-2 py-1 aria-pressed:bg-muted" @click="tab = 'account'">Мои наборы</button>
        <button type="button" :aria-pressed="tab === 'standard'" class="rounded-md px-2 py-1 aria-pressed:bg-muted" @click="tab = 'standard'">Эмодзи</button>
        <button v-if="!operator" type="button" :aria-pressed="tab === 'smi'" class="rounded-md px-2 py-1 aria-pressed:bg-muted" @click="tab = 'smi'">SMI#1</button>
      </div>
      <input v-if="tab === 'standard'" v-model="query" maxlength="64" type="search" aria-label="Найти эмодзи" placeholder="Найти эмодзи в Telegram" class="h-8 w-full rounded-md border bg-background px-2 text-sm">
      <p v-if="tab === 'standard' && status" role="status" class="text-xs text-muted-foreground">{{ status }}</p>
      <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <AccountEmojiPicker v-if="tab === 'account' && operator" :key="operator" :operator="operator" @pick="choose" />
        <div v-else-if="tab === 'smi'" class="flex flex-wrap">
          <button v-for="([id, alt], index) in smiEmoji" :key="id" type="button" :aria-label="'SMI#1 · ' + (index + 1)" class="size-9 rounded-md p-1 hover:bg-muted"
            @click="choose(writeDraft(alt, [], [{ id, offset: 0, length: alt.length }]))"><img :src="emojiAsset(id,'webp')" :alt="alt" loading="lazy" class="size-full object-contain"></button>
        </div>
        <div v-else class="flex flex-wrap">
          <button v-for="emoji in items" :key="emoji" type="button" :aria-label="emoji" class="size-9 rounded-md text-xl hover:bg-muted" @click="choose(emoji)">{{ emoji }}</button>
        </div>
      </div>
    </DialogContent>
  </Dialog>
</template>
