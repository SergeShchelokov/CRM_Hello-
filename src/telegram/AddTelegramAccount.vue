<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import { LoaderCircle } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { workspaceRequest } from './workspace'

type Login = {
  phase: 'connecting' | 'qr' | 'password' | 'error' | 'done'
  qrImage?: string
  error?: string
  name?: string
  label?: string
  existing?: boolean
}
const emit = defineEmits<{ changed: [] }>()
const open = ref(false)
const state = ref<Login>({ phase: 'connecting' })
const password = ref('')
const submitting = ref(false)
const passwordError = ref('')
let attempt = ''
let revision = 0
let timer: number | undefined

function request(id: string, action: string, secret?: string) {
  return workspaceRequest<Login>('pair-account', { id, action, ...(secret === undefined ? {} : { password: secret }) })
}

function clear() {
  const id = attempt
  attempt = ''
  window.clearTimeout(timer)
  password.value = ''
  passwordError.value = ''
  submitting.value = false
  if (id) void request(id, 'cancel').catch(() => {})
}

function apply(id: string, next: Login) {
  if (attempt !== id) return
  state.value = next
  if (next.phase === 'done') {
    password.value = ''
    emit('changed')
  } else if (next.phase !== 'error') {
    window.clearTimeout(timer)
    timer = window.setTimeout(() => { void load(id, 'status') }, 1000)
  }
}

async function load(id: string, action: 'start' | 'status') {
  const version = revision
  try {
    const next = await request(id, action)
    if (attempt !== id) {
      if (action === 'start') void request(id, 'cancel').catch(() => {})
      return
    }
    if (version === revision && !submitting.value) apply(id, next)
  } catch (cause) {
    if (attempt === id && version === revision) state.value = { phase: 'error', error: cause instanceof Error ? cause.message : 'Не удалось получить QR-код.' }
  }
}

function start() {
  clear()
  state.value = { phase: 'connecting' }
  attempt = crypto.randomUUID()
  void load(attempt, 'start')
}

async function submitPassword() {
  const id = attempt
  if (!id || !password.value || submitting.value) return
  revision++
  window.clearTimeout(timer)
  submitting.value = true
  passwordError.value = ''
  const secret = password.value
  password.value = ''
  try {
    apply(id, await request(id, 'password', secret))
  } catch (cause) {
    if (id === attempt) {
      passwordError.value = cause instanceof Error ? cause.message : 'Не удалось подтвердить пароль.'
      timer = window.setTimeout(() => { void load(id, 'status') }, 1000)
    }
  } finally { if (id === attempt) submitting.value = false }
}

watch(open, visible => { if (visible) start(); else clear() })
onBeforeUnmount(clear)
</script>

<template>
  <Button type="button" variant="outline" size="sm" @click="open = true">Добавить аккаунт</Button>
  <Dialog v-model:open="open">
    <DialogContent class="max-h-[90dvh] overflow-y-auto sm:max-w-sm">
      <DialogHeader>
        <DialogTitle>{{ state.phase === 'done' ? 'Аккаунт в CRM' : 'Добавить аккаунт' }}</DialogTitle>
        <DialogDescription v-if="state.phase === 'done'" role="status">Аккаунт {{ state.label }} {{ state.existing ? 'уже есть в списке аккаунтов.' : 'добавлен в список аккаунтов.' }}</DialogDescription>
        <DialogDescription v-else-if="state.phase === 'password'">Введите облачный пароль этого аккаунта Telegram.</DialogDescription>
        <DialogDescription v-else>На телефоне выберите нужный аккаунт Telegram. В разделе «Настройки → Устройства» откройте сканер и наведите его на QR-код.</DialogDescription>
      </DialogHeader>
      <img v-if="state.phase === 'qr' && state.qrImage" :src="state.qrImage" width="248" height="248" alt="QR-код для подключения аккаунта Telegram" class="mx-auto aspect-square max-w-full rounded-lg bg-white">
      <form v-else-if="state.phase === 'password'" class="space-y-3" @submit.prevent="submitPassword">
        <label class="block space-y-1 text-sm"><span>Пароль двухэтапной проверки</span>
          <Input v-model="password" type="password" autocomplete="current-password" :disabled="submitting" />
        </label>
        <p v-if="passwordError" role="alert" class="text-sm text-destructive">{{ passwordError }}</p>
        <Button type="submit" :disabled="submitting || !password">Подтвердить</Button>
      </form>
      <div v-else-if="state.phase === 'error'" class="space-y-3">
        <p role="alert" class="text-sm text-destructive">{{ state.error }}</p>
        <Button type="button" variant="outline" @click="start">Получить новый QR-код</Button>
      </div>
      <Button v-else-if="state.phase === 'done'" type="button" @click="open = false">Готово</Button>
      <div v-else role="status" class="mx-auto flex aspect-square w-[248px] max-w-full flex-col items-center justify-center gap-2 rounded-lg bg-muted text-sm text-muted-foreground">
        <LoaderCircle aria-hidden="true" class="size-5 motion-safe:animate-spin" />Получаем QR-код…
      </div>
    </DialogContent>
  </Dialog>
</template>
