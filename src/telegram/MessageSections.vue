<script setup lang="ts">
defineProps<{ sections: { title: string; text: string }[] }>()
</script>

<template>
  <div class="space-y-2 break-words text-sm">
    <template v-for="(section, index) in sections" :key="index">
      <details v-if="section.title" class="rounded-lg border border-foreground/10 bg-foreground/5">
        <summary class="cursor-pointer px-3 py-2 font-medium hover:bg-foreground/5">{{ section.title }}</summary>
        <p class="whitespace-pre-wrap px-3 pb-3">{{ section.text }}</p>
      </details>
      <p v-else class="whitespace-pre-wrap">{{ section.text }}</p>
    </template>
  </div>
</template>
