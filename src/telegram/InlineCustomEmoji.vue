<script setup lang="ts">
import { computed, defineAsyncComponent, inject, ref, shallowRef, watch } from 'vue'
import { useElementVisibility, usePreferredReducedMotion } from '@vueuse/core'
import { emojiAsset, smiEmoji } from './smi-emoji'
import { emojiAccountKey, emojiMediaUrl, resolveAccountEmojis, type AccountEmoji } from './account-emoji'
const TelegramSticker = defineAsyncComponent(() => import('./TelegramSticker.vue'))
const props = defineProps<{ id: string; alt: string; operator?: string; item?: AccountEmoji; still?: boolean }>()
const selected = inject(emojiAccountKey, undefined)
const account = computed(() => props.operator ?? selected?.value ?? '')
const host = ref<HTMLElement>()
const visible = useElementVisibility(host)
const motion = usePreferredReducedMotion()
const resolved = shallowRef<AccountEmoji>()
const bundled = computed(() => smiEmoji.has(props.id))
const metadata = computed(() => props.item ?? resolved.value)
const format = computed(() => bundled.value ? 'webm' : metadata.value?.format)
const original = computed(() => bundled.value ? emojiAsset(props.id,'webm') : metadata.value && emojiMediaUrl(account.value,props.id,'original'))
const preview = computed(() => bundled.value ? emojiAsset(props.id,'webp') : metadata.value?.preview ? emojiMediaUrl(account.value,props.id,'preview') : undefined)
const animate = computed(() => visible.value && !props.still && motion.value !== 'reduce')
const broken = ref(false), posterBroken = ref(false)
watch([account, () => props.id, () => props.item], () => { resolved.value = undefined; broken.value = false; posterBroken.value = false }, {flush:'sync'})
watch([account, () => props.id, () => props.item, visible], async ([name,id,item,shown],_,cleanup) => {
  if (!name || !shown || item || bundled.value || resolved.value) return
  let current = true
  cleanup(() => { current = false })
  try {
    const [result] = await resolveAccountEmojis(name,[id])
    if (current) resolved.value = result
  } catch { /* Keep the original Unicode glyph while Telegram is unavailable. */ }
}, {immediate:true})
</script>
<template>
  <span ref="host" class="inline-custom-emoji" :class="{ 'brightness-0 dark:invert': metadata?.needsRepainting }" role="img" :aria-label="alt" :data-custom-emoji-id="id" :data-emoji="alt">
    <img v-if="preview && !posterBroken && (!animate || broken)" class="size-full object-contain" :src="preview" :alt="alt" loading="lazy" @error="posterBroken = true">
    <img v-else-if="format === 'webp' && !broken" class="size-full object-contain" :src="original" :alt="alt" loading="lazy" @error="broken = true">
    <video v-else-if="visible && format === 'webm' && !broken" :key="original" class="size-full" :src="original" :poster="preview"
      muted :loop="animate" :autoplay="animate" playsinline aria-hidden="true" @error="broken = true" />
    <TelegramSticker v-else-if="visible && format === 'tgs' && original && !broken" :key="original + animate" inline :still="!animate" :src="original" :label="alt" :preview="posterBroken ? undefined : preview" />
    <template v-else>{{ alt }}</template>
  </span>
</template>
