<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { useElementSize, useIntersectionObserver } from '@vueuse/core'
import InlineCustomEmoji from './InlineCustomEmoji.vue'
import { rememberAccountEmojis, resolveAccountEmojis, type AccountEmoji } from './account-emoji'
import { smiEmoji } from './smi-emoji'
import { writeDraft } from './text-links.mjs'
import { workspaceRequest } from './workspace'

type Choice = { id: string; alt: string; item?: AccountEmoji }
const props = defineProps<{
  operator: string; group: { id: string; title: string; count: number }
  quickIds?: string[]; local: Map<string, string>
}>()
const emit = defineEmits<{ pick: [string] }>()
const grid = ref<HTMLElement>()
const near = ref(typeof IntersectionObserver === 'undefined')
const { width } = useElementSize(grid)
const { stop } = useIntersectionObserver(grid, ([entry]) => {
  if (entry?.isIntersecting) { near.value = true; stop() }
}, { rootMargin: '100px' })
const placeholderHeight = computed(() => Math.ceil(props.group.count / Math.max(1, Math.floor((width.value || 720) / 36))) * 36)
const choices = shallowRef<Choice[]>([])
const loading = ref(false)
const missing = ref(false)
const retry = ref(0)
watch([near, () => props.quickIds, retry], async ([visible, quickIds], _, cleanup) => {
  if (!visible) return
  const set = props.group.id
  const controller = new AbortController()
  cleanup(() => controller.abort())
  missing.value = false
  loading.value = true
  choices.value = []
  try {
    if (set === 'local-smi') {
      choices.value = [...smiEmoji].map(([id, alt]) => ({ id, alt }))
    } else if (set !== 'quick') {
      const result = await workspaceRequest<{ emojis: AccountEmoji[] }>('emoji-set', { id: set }, props.operator, controller.signal)
      if (!controller.signal.aborted) {
        rememberAccountEmojis(props.operator, result.emojis)
        choices.value = result.emojis.map(item => ({ id: item.id, alt: item.alt, item }))
      }
    } else {
      const ids = quickIds ?? []
      const resolved = new Map<string, AccountEmoji>()
      const remote = ids.filter(id => !smiEmoji.has(id))
      for (let i = 0; i < remote.length; i += 200) {
        let part: AccountEmoji[]
        try { part = await resolveAccountEmojis(props.operator, remote.slice(i, i + 200)) }
        catch { break }
        if (controller.signal.aborted) return
        for (const emoji of part) resolved.set(emoji.id, emoji)
      }
      if (controller.signal.aborted) return
      choices.value = ids.flatMap(id => {
        const item = resolved.get(id)
        const alt = props.local.get(id) || item?.alt || smiEmoji.get(id)
        return alt ? [{ id, alt, item }] : []
      })
      missing.value = remote.some(id => !resolved.has(id))
    }
  } catch {
    if (!controller.signal.aborted) missing.value = true
  } finally {
    if (!controller.signal.aborted) loading.value = false
  }
}, { immediate: true })
function pick({ id, alt }: Choice) {
  emit('pick', writeDraft(alt, [], [{ id, offset: 0, length: alt.length }]))
}
</script>

<template>
  <div class="px-1 pb-1">
    <div ref="grid" role="group" :aria-label="group.title" :style="!near || loading ? { minHeight: placeholderHeight + 'px' } : undefined">
      <p v-if="loading" role="status" class="p-1 text-xs text-muted-foreground">Загрузка эмодзи…</p>
      <p v-if="missing" role="status" class="p-1 text-xs text-muted-foreground">
        Не удалось загрузить все эмодзи. <button type="button" class="underline" @click="retry++">Повторить</button>
      </p>
      <div v-if="choices.length" class="flex flex-wrap">
        <button v-for="(choice, index) in choices" :key="choice.id" type="button"
          :aria-label="group.title + ' · ' + (index + 1) + ' · ' + choice.alt" class="grid size-9 place-items-center rounded-md text-xl hover:bg-muted"
          @click="pick(choice)"><InlineCustomEmoji :id="choice.id" :alt="choice.alt" :item="choice.item" :operator="operator" still /></button>
      </div>
      <p v-else-if="near && !loading && !missing" class="p-1 text-xs text-muted-foreground">Набор пуст.</p>
    </div>
  </div>
</template>
