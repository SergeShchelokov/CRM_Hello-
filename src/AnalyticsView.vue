<script setup lang="ts">
import { ArrowRight } from '@lucide/vue'
import { VisDonut, VisSingleContainer } from '@unovis/vue'
import { computed } from 'vue'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { ChartContainer, type ChartConfig } from '@/components/ui/chart'
import { statusLabel, type Status } from './demo'

const props = defineProps<{ counts: Record<Status, number>; total: number; contacted: number; interestedContacted: number; batch: string }>()
const emit = defineEmits<{ status: [Status] }>()

const chartConfig = {
  interested: { label: statusLabel.interested, color: 'var(--action-primary)' },
  waiting: { label: statusLabel.waiting, color: 'var(--chart-2)' },
  review: { label: statusLabel.review, color: 'var(--chart-3)' },
  declined: { label: statusLabel.declined, color: 'var(--chart-5)' },
  new: { label: 'Новые', color: 'var(--chart-1)' },
} satisfies ChartConfig

const chartRows = computed(() => (Object.keys(chartConfig) as Status[]).map(status => ({
  ...chartConfig[status],
  status,
  count: props.counts[status],
})))
type ChartRow = (typeof chartRows.value)[number]

const chartData = computed(() => chartRows.value.filter(row => row.count > 0))
const percent = new Intl.NumberFormat('ru-RU', { style: 'percent', maximumFractionDigits: 1 })
function conversion(interested: number, total: number) {
  return total ? percent.format(interested / total) : '—'
}
</script>

<template>
  <section aria-labelledby="analytics-title" class="mx-auto w-full max-w-5xl space-y-5 px-4 py-6 sm:px-8 sm:py-8">
    <div>
      <h2 id="analytics-title" class="text-xl font-semibold tracking-tight">Аналитика</h2>
      <p class="mt-1 text-sm text-muted-foreground">{{ batch === 'all' ? 'Все пачки, перенесённые в работу' : `Пачка №${batch}` }}</p>
    </div>

    <div class="grid gap-3 sm:grid-cols-2">
      <Card class="gap-2 py-4">
        <CardHeader class="px-4 sm:px-5">
          <CardTitle class="text-sm font-medium text-muted-foreground">Заинтересовались из всей пачки</CardTitle>
        </CardHeader>
        <CardContent class="px-4 sm:px-5">
          <p class="text-2xl font-semibold tabular-nums">{{ conversion(counts.interested, total) }}</p>
          <p class="mt-1 text-sm tabular-nums text-muted-foreground">{{ counts.interested }} из {{ total }} контактов</p>
        </CardContent>
      </Card>
      <Card class="gap-2 py-4">
        <CardHeader class="px-4 sm:px-5">
          <CardTitle class="text-sm font-medium text-muted-foreground">Заинтересовались среди тех, кому написали</CardTitle>
        </CardHeader>
        <CardContent class="px-4 sm:px-5">
          <p class="text-2xl font-semibold tabular-nums">{{ conversion(interestedContacted, contacted) }}</p>
          <p class="mt-1 text-sm tabular-nums text-muted-foreground">{{ interestedContacted }} из {{ contacted }} контактов</p>
        </CardContent>
      </Card>
    </div>

    <Card class="gap-3 py-4">
      <CardHeader class="px-4 sm:px-5">
        <CardTitle>Статусы диалогов</CardTitle>
      </CardHeader>
      <CardContent class="grid items-center gap-4 px-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] sm:px-5">
        <ChartContainer
          v-if="chartData.length"
          :config="chartConfig"
          aria-hidden="true"
          class="mx-auto aspect-square h-56 w-full max-w-56"
          style="--vis-donut-central-label-text-color: var(--card-foreground);
                 --vis-donut-central-sub-label-text-color: var(--muted-foreground);
                 --vis-donut-background-color: var(--card)"
        >
          <VisSingleContainer :data="chartData" :height="224" :duration="0">
            <VisDonut
              :value="(row: ChartRow) => row.count"
              :color="(row: ChartRow) => row.color"
              :arc-width="27"
              :pad-angle="0.035"
              :corner-radius="3"
              :central-label="String(total)"
              central-sub-label="Контактов"
            />
          </VisSingleContainer>
        </ChartContainer>
        <p v-else class="py-6 text-center text-sm text-muted-foreground">Контакты пока не добавлены.</p>

        <ul class="divide-y" aria-label="Открыть чаты по статусу">
          <li v-for="row in chartRows" :key="row.status">
            <Button variant="ghost" class="h-10 w-full justify-start gap-2 px-2" @click="emit('status', row.status)">
              <span class="size-2.5 rounded-sm" :style="{ backgroundColor: row.color }" aria-hidden="true" />
              <span class="flex-1 text-start">{{ row.label }}</span>
              <span class="tabular-nums">{{ row.count }}</span>
              <ArrowRight class="ms-1 text-muted-foreground" aria-hidden="true" />
            </Button>
          </li>
        </ul>
      </CardContent>
    </Card>
  </section>
</template>
