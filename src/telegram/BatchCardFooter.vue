<script setup lang="ts">
import { computed } from 'vue'
import { CirclePlay, Clock3 } from '@lucide/vue'
import type { BatchOption, Campaign } from './workspace'

const props = defineProps<{ assigned?: number; option?: BatchOption; job?: Campaign; ready: boolean; busy: boolean; held?: boolean; now: number; waitUntil?: number | null; singleRefill?: boolean }>()
const emit = defineEmits<{ choose: []; control: [job: Campaign, action: 'resume' | 'pause' | 'schedule'] }>()
const batch = computed(() => props.job?.batch ?? props.assigned)
const batchLabel = computed(() => props.option?.name ?? `Пачка №${batch.value}`)
const paused = computed(() => props.job?.state === 'paused' || props.held)
const named = computed(() => batch.value !== undefined && !paused.value)
const peer = computed(() => (paused.value ? '' : props.job?.current) || props.job?.lastSent)
const sent = computed(() => props.job?.sent ?? 0)
const remaining = computed(() => props.job ? props.job.total - props.job.sent - (props.job.round < 0 ? 0 : props.job.skipped) : props.option?.count ?? 40)
const minutes = computed(() => {
  if (props.job?.cooldownUntil) return Math.max(0, Math.ceil((props.job.cooldownUntil - props.now) / 60_000))
  return sent.value < 20 ? 30 : 0
})
const cooling = computed(() => (props.job?.cooldownUntil ?? 0) > props.now)
const deadline = computed(() => Math.max(props.waitUntil ?? 0, props.job?.resumeAfter ?? 0))
const deadlineFormat = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Asia/Yekaterinburg', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit',
})
const countdown = computed(() => {
  const seconds = Math.max(0, Math.ceil((deadline.value - props.now) / 1000))
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(value => String(value).padStart(2, '0')).join(':')
})
const actionLabel = computed(() => (paused.value ? 'Продолжить: ' : 'Приостановить: ') + batchLabel.value)
const progressLabel = computed(() => {
  const name = props.job ? actionLabel.value : batchLabel.value
  let label = `${name}. Отправлено ${sent.value}, осталось ${remaining.value}.`
  if (props.job?.skipped) label += ` Исключено ${props.job.skipped}.`
  if (cooling.value) label += ` До второй половины ${minutes.value} мин.`
  return label
})
</script>

<template>
  <div v-if="deadline" class="flex flex-col gap-1.5">
    <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg bg-muted px-2.5 py-1.5 dark:bg-[#222224]">
      <span class="inline-flex items-center gap-1.5 text-sm font-medium text-amber-800 dark:text-amber-300">
        <Clock3 class="size-4" aria-hidden="true" />
        <span role="timer" aria-label="Осталось до конца ожидания Telegram" class="tabular-nums">{{ countdown }}</span>
      </span>
      <time :datetime="new Date(deadline).toISOString()" class="text-xs text-muted-foreground">
        До {{ deadlineFormat.format(deadline) }} ЕКБ
      </time>
    </div>
    <div v-if="job" class="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs">
      <span class="font-medium">{{ batchLabel }} · {{ sent }} из {{ job.total }}</span>
      <span v-if="job.resumeAfter" class="text-lime-800 dark:text-[#a3e000]">
        {{ deadline <= now && !ready ? 'Ждём подключения' : 'Автопродолжение' }} · ещё {{ remaining }}
      </span>
      <span v-else-if="paused" class="text-muted-foreground">На паузе</span>
      <button v-if="singleRefill && paused && !held && !job.uncertain.length" type="button"
        class="rounded-md bg-secondary px-2 py-1 text-secondary-foreground enabled:cursor-pointer enabled:hover:brightness-110 disabled:opacity-50"
        :disabled="busy || (!job.resumeAfter && deadline <= now)"
        :aria-label="(job.resumeAfter ? 'Отменить автопродолжение' : 'Продолжить после ожидания') + ' · ' + batchLabel"
        @click="emit('control', job, job.resumeAfter ? 'pause' : 'schedule')">
        {{ job.resumeAfter ? 'Отменить' : 'Продолжить после ожидания' }}
      </button>
    </div>
  </div>
  <div v-if="!deadline || !job" class="flex min-w-0 items-center justify-between gap-2" :class="{ 'flex-1': !batch }">
    <button type="button" class="inline-flex min-w-0 items-center gap-2 rounded-md px-3 py-1 text-base leading-6 outline-offset-2 enabled:cursor-pointer enabled:hover:brightness-110"
      :class="named ? 'h-10 bg-muted font-normal text-lime-800 dark:bg-[#222224] dark:text-[#a3e000]' : 'bg-secondary font-medium text-secondary-foreground dark:bg-[#2c2c31] dark:text-white'"
      :disabled="!!job || busy || !ready" :aria-label="job ? batchLabel : named ? 'Изменить: ' + batchLabel : 'Назначить пачку'"
      @click="emit('choose')">
      <span v-if="named" class="grid size-5 place-items-center rounded-full bg-[#a5db16]"><img src="@/assets/batches/batch-named-check.svg" alt=""></span>
      <span v-else class="grid size-6 place-items-center"><img src="@/assets/batches/batch-clip.svg" alt="" class="invert dark:invert-0"></span>
      <span class="truncate">{{ named ? (option?.name ?? 'Пачка ' + batch) : 'Пачка' }}</span>
    </button>

    <template v-if="batch">
      <span class="min-w-0 flex-1 truncate text-center text-xs text-muted-foreground dark:text-[#737373]" :title="peer ? '@' + peer : undefined">{{ peer ? '@' + peer : '' }}</span>
      <div class="flex w-[clamp(5.5rem,7vw,6.8125rem)] shrink-0">
        <component :is="job ? 'button' : 'span'" :type="job ? 'button' : undefined" :role="job ? undefined : 'img'"
          class="batch-meter relative inline-flex h-10 items-center gap-1.5 rounded-full bg-muted px-3 py-1.5 tabular-nums dark:bg-[#222224] dark:text-[#ececec]"
          :disabled="job ? busy || !!job.uncertain.length : undefined" :aria-label="progressLabel"
          :title="progressLabel" @click="job && emit('control', job, paused ? 'resume' : 'pause')">
          <span aria-hidden="true" class="w-[30px] text-center text-2xl leading-6">{{ String(sent).padStart(2, '0') }}</span>
          <span aria-hidden="true" class="relative flex h-7 w-0 items-center justify-center"><img src="@/assets/batches/batch-divider.svg" alt="" class="absolute max-w-none rotate-90 invert dark:invert-0"></span>
          <span aria-hidden="true" class="flex flex-col items-start gap-1 text-sm leading-3 text-muted-foreground dark:text-[#ececec]/50">
            <span>{{ remaining }}</span><span>{{ String(minutes).padStart(2,'0') }}<span :class="{ 'timer-colon': cooling }">:</span></span>
          </span>
          <span v-if="job" aria-hidden="true" class="meter-action absolute inset-0 grid place-items-center rounded-full text-white opacity-0">
            <CirclePlay v-if="paused" class="size-6" /><img v-else src="@/assets/batches/batch-stop.svg" alt="">
          </span>
        </component>
      </div>
    </template>
  </div>
</template>

<style scoped>
button.batch-meter:enabled { cursor: pointer; }
.meter-action { background: rgb(34 34 36 / 41%); backdrop-filter: blur(2px); }
button.batch-meter:enabled:is(:hover, :focus-visible) .meter-action { opacity: 1; }
@media (prefers-reduced-motion: no-preference) {
  .meter-action { transition: opacity .15s ease; }
  .timer-colon { animation: batch-blink 2s ease-in-out infinite; }
  @keyframes batch-blink { 50% { opacity: .2; } }
}
</style>
