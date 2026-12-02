<script setup lang="ts">
import { nextTick, onUnmounted, ref, shallowRef, watch } from 'vue'
import { Send } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { photoDataUrl, telegramTestRequest, type TelegramTestState } from './api'

const open = ref(false)
const state = shallowRef<TelegramTestState>()
const busy = ref(false)
const confirmed = ref(false)
const error = ref('')
const password = ref('')
const text = ref('')
const photo = shallowRef<File>()
const photoInput = ref<HTMLInputElement>()
const messageList = ref<HTMLDivElement>()
const time = new Intl.DateTimeFormat('ru', { hour: '2-digit', minute: '2-digit' })
let poll: ReturnType<typeof setInterval> | undefined
let refreshing = false
let version = 0

function showError(cause: unknown) {
  error.value = cause instanceof Error ? cause.message : 'Тест Telegram недоступен.'
}

async function update(next: TelegramTestState) {
  const before = state.value?.messages.at(-1)?.id
  if (state.value?.recipient !== next.recipient || state.value?.account !== next.account) confirmed.value = false
  state.value = next
  if (before !== next.messages.at(-1)?.id) {
    await nextTick()
    messageList.value?.scrollTo(0, messageList.value.scrollHeight)
  }
}

async function refresh() {
  if (!open.value || busy.value || refreshing) return
  const revision = version
  refreshing = true
  try {
    const next = await telegramTestRequest()
    if (open.value && revision === version) await update(next)
  } catch (cause) {
    if (open.value && revision === version) showError(cause)
  } finally {
    refreshing = false
  }
}

function stopPolling() {
  if (poll) clearInterval(poll)
  poll = undefined
  version += 1
}

watch(open, value => {
  if (!value) {
    stopPolling()
    password.value = ''
    confirmed.value = false
    return
  }
  error.value = ''
  void refresh()
  poll = setInterval(refresh, 1600)
})
watch([text, photo], () => { confirmed.value = false })
onUnmounted(stopPolling)

async function act(request: () => Promise<TelegramTestState>) {
  if (busy.value) return false
  busy.value = true
  version += 1
  error.value = ''
  try {
    await update(await request())
    return true
  } catch (cause) {
    showError(cause)
    return false
  } finally {
    busy.value = false
  }
}

async function submitPassword() {
  const value = password.value
  password.value = ''
  await act(() => telegramTestRequest('password', { password: value }))
}

function choosePhoto(event: Event) {
  const input = event.target as HTMLInputElement
  const selected = input.files?.[0]
  if (!selected) {
    photo.value = undefined
    return
  }
  if (!['image/png', 'image/jpeg'].includes(selected.type) || selected.size > 5 * 1024 * 1024) {
    input.value = ''
    photo.value = undefined
    error.value = 'Выберите JPG или PNG до 5 МБ.'
    return
  }
  error.value = ''
  photo.value = selected
}

async function send() {
  const draft = text.value.trim()
  const attachment = photo.value
  if (!confirmed.value || (!draft && !attachment)) return
  confirmed.value = false
  const sent = await act(async () => telegramTestRequest('send', {
    text: draft,
    confirmed: 'yes',
    ...(attachment ? { photo: await photoDataUrl(attachment) } : {}),
  }))
  if (sent) {
    text.value = ''
    photo.value = undefined
    if (photoInput.value) photoInput.value.value = ''
  }
}
</script>

<template>
  <Dialog v-model:open="open">
    <DialogTrigger as-child>
      <Button size="sm" variant="outline" aria-label="Тест Telegram">
        <Send class="size-4" aria-hidden="true" />
        <span class="hidden sm:inline">Тест Telegram</span>
      </Button>
    </DialogTrigger>
    <DialogContent class="max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)] overflow-hidden sm:max-w-lg">
      <DialogHeader class="pe-7 text-start">
        <DialogTitle>Тест Telegram</DialogTitle>
        <DialogDescription v-if="state?.expectedAccount">
          {{ state.expectedAccount }} · {{ state.recipient }}
        </DialogDescription>
        <DialogDescription v-else>Подключение одного тестового диалога.</DialogDescription>
      </DialogHeader>

      <div class="min-h-0 space-y-4 overflow-y-auto">
        <p v-if="error || state?.error" role="alert" class="text-sm text-destructive">{{ error || state?.error }}</p>
        <p v-if="!state || state.phase === 'connecting'" role="status" class="text-sm text-muted-foreground">
          {{ state ? 'Подключение к Telegram…' : 'Загружаем настройки…' }}
        </p>
        <p v-else-if="state.phase === 'setup'" class="text-sm text-muted-foreground">
          Укажите CRM_TELEGRAM_API_ID и CRM_TELEGRAM_API_HASH в файле .env.local.
        </p>
        <Button v-else-if="state.phase === 'idle' || state.phase === 'error'" :disabled="busy"
          @click="act(() => telegramTestRequest('connect'))">
          Войти через QR
        </Button>
        <div v-else-if="state.phase === 'qr'" class="space-y-3">
          <p class="text-sm text-muted-foreground">
            Откройте Telegram на телефоне, перейдите в «Настройки → Устройства» и отсканируйте QR для подключения устройства.
          </p>
          <img v-if="state.qrImage" :src="state.qrImage" alt="QR для входа в Telegram" width="248" height="248"
            class="mx-auto rounded-lg bg-white">
        </div>
        <form v-else-if="state.phase === 'password'" class="space-y-3" @submit.prevent="submitPassword">
          <label for="telegram-test-password" class="text-sm font-medium">Пароль двухэтапной проверки Telegram</label>
          <Input id="telegram-test-password" v-model="password" type="password" autocomplete="current-password"
            :disabled="busy" />
          <Button type="submit" :disabled="busy || !password">Продолжить вход</Button>
        </form>
        <Button v-else-if="state.phase === 'wrong-account'" variant="outline" :disabled="busy"
          @click="act(() => telegramTestRequest('change-account'))">
          Выйти из тестового сеанса
        </Button>
        <template v-else-if="state.phase === 'ready'">
          <p role="status" class="text-sm text-muted-foreground">Подключён {{ state.account }}. Здесь видны сообщения после подключения.</p>
          <div ref="messageList" role="log" aria-label="Тестовые сообщения"
            class="max-h-56 space-y-2 overflow-y-auto rounded-lg border bg-muted/30 p-3">
            <p v-if="!state.messages.length" class="text-sm text-muted-foreground">Сообщений пока нет.</p>
            <div v-for="message in state.messages" :key="message.id"
              class="w-fit max-w-[90%] space-y-1 rounded-lg px-3 py-2"
              :class="message.outgoing ? 'ml-auto bg-primary/15' : 'bg-card'">
              <p v-if="message.kind !== 'text'" class="text-sm font-medium">{{ message.kind === 'photo' ? 'Фото' : 'Вложение' }}</p>
              <p v-if="message.text" class="whitespace-pre-wrap break-words text-sm">{{ message.text }}</p>
              <p class="text-xs text-muted-foreground">
                {{ time.format(message.date * 1000) }}
                <span v-if="message.state === 'sending'"> · Отправляется</span>
                <span v-else-if="message.state === 'failed'" class="text-destructive"> · Ошибка отправки</span>
              </p>
            </div>
          </div>
          <form class="space-y-3" @submit.prevent="send">
            <label for="telegram-test-text" class="text-sm font-medium">Сообщение</label>
            <Textarea id="telegram-test-text" v-model="text" :maxlength="photo ? 1024 : 4096" :disabled="busy"
              placeholder="Текст тестового сообщения" />
            <label for="telegram-test-photo" class="block text-sm font-medium">Фото JPG или PNG до 5 МБ</label>
            <input id="telegram-test-photo" ref="photoInput" type="file" accept="image/jpeg,image/png"
              class="block w-full text-sm text-muted-foreground file:mr-3 file:rounded-lg file:border-0 file:bg-muted file:px-3 file:py-1.5 file:text-foreground"
              :disabled="busy" @change="choosePhoto">
            <div class="flex items-center gap-2">
              <Checkbox id="telegram-test-confirm" :model-value="confirmed" :disabled="busy || (!text.trim() && !photo)"
                @update:model-value="confirmed = $event === true" />
              <label for="telegram-test-confirm" class="text-sm">Подтверждаю отправку в {{ state.recipient }}</label>
            </div>
            <Button type="submit" :disabled="busy || !confirmed || (!text.trim() && !photo)">
              <Send class="size-4" aria-hidden="true" />
              Отправить в Telegram
            </Button>
          </form>
        </template>
      </div>
    </DialogContent>
  </Dialog>
</template>
