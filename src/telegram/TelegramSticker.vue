<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref } from 'vue'
import lottie from 'lottie-web/build/player/lottie_light_canvas'
import type { AnimationItem } from 'lottie-web'

const props = defineProps<{ src: string; label: string; preview?: string; inline?: boolean; still?: boolean }>()
const canvasHost = ref<HTMLElement>()
const loaded = ref(false)
const controller = new AbortController()
let player: AnimationItem | undefined

onMounted(async () => {
  try {
    const response = await fetch(props.src, { signal: controller.signal })
    if (!response.ok || !response.body) return
    const data = await new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).json()
    if (!canvasHost.value || controller.signal.aborted || !Array.isArray(data.layers)) return
    // Telegram vector stickers are self-contained.
    if (data.assets?.some((asset: { p?: string; u?: string }) => asset.p || asset.u) || data.fonts || data.segments) return
    player = lottie.loadAnimation({
      container: canvasHost.value, renderer: 'canvas', animationData: data, loop: !!props.inline && !props.still,
      autoplay: !props.still && !matchMedia('(prefers-reduced-motion: reduce)').matches,
    })
    player.addEventListener('DOMLoaded', () => { loaded.value = true })
    player.addEventListener('data_failed', () => { loaded.value = false })
  } catch {
    loaded.value = false
  }
})
onBeforeUnmount(() => { controller.abort(); player?.destroy() })
</script>

<template>
  <component :is="inline ? 'span' : 'button'" :type="inline ? undefined : 'button'" class="relative block max-w-full" :class="inline ? 'size-full' : 'size-32 rounded-lg'"
    :aria-label="inline ? undefined : 'Повторить анимацию · ' + label" @click="!inline && player?.goToAndPlay(0, true)">
    <span ref="canvasHost" class="absolute inset-0" aria-hidden="true" />
    <img v-if="!loaded && preview" :src="preview" :alt="label" class="relative size-full object-contain">
    <span v-else-if="!loaded" :class="{ 'text-3xl': !inline }">{{ label }}</span>
  </component>
</template>
