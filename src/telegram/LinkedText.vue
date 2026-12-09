<script setup lang="ts">
import { computed } from 'vue'
import { richParts, type InlineEmoji, type TextLink } from './text-links.mjs'
import InlineCustomEmoji from './InlineCustomEmoji.vue'

const props = defineProps<{ text: string; links?: TextLink[]; emojis?: InlineEmoji[] }>()
const parts = computed(() => richParts(props.text, props.links, props.emojis))
</script>

<template>
  <component :is="part.url ? 'a' : 'span'" v-for="(part, index) in parts" :key="index" :href="part.url" :title="part.url"
    :target="part.url ? '_blank' : undefined" :rel="part.url ? 'noopener noreferrer' : undefined"
    :class="{ 'message-text-link rounded-sm focus-visible:outline-2': part.url }"><template v-for="(piece, i) in part.pieces" :key="i">
      <InlineCustomEmoji v-if="piece.id" :id="piece.id" :alt="piece.text" /><template v-else>{{ piece.text }}</template></template></component>
</template>
