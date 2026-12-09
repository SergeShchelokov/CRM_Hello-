<script setup lang="ts">
import { computed, inject, nextTick, onMounted, ref, shallowRef, watch } from 'vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { cn } from 'cn'
import { followingUrl, linkFragment, readEditor } from './link-editor-dom'
import { desktopPasteEmojis } from './desktop-paste'
import { emojiAccountKey } from './account-emoji'
import InlineCustomEmoji from './InlineCustomEmoji.vue'
import { pastedUrl, readDraft, writeDraft, type InlineEmoji, type TextLink } from './text-links.mjs'

defineOptions({ inheritAttrs: false })
const props = defineProps<{ id?: string; label: string; placeholder?: string; disabled?: boolean; limit?: number; class?: string; clearable?: boolean }>()
const emit = defineEmits<{ keydown: [event: KeyboardEvent]; paste: [event: ClipboardEvent]; clear: [] }>()
const model = defineModel<string>({ required: true })
const field = ref<HTMLDivElement>()
const account = inject(emojiAccountKey, undefined)
const emojiSlots = shallowRef<HTMLElement[]>([])
const slotKeys = new WeakMap<HTMLElement, number>()
let nextSlotKey = 0
function findEmojiSlots() {
  if (!field.value) return
  const slots = Array.from(field.value.querySelectorAll<HTMLElement>('.editor-custom-emoji[data-custom-emoji-id]'))
  for (const el of slots) if (!slotKeys.has(el)) slotKeys.set(el, ++nextSlotKey)
  emojiSlots.value = slots
}
const dialog = ref(false)
const linkLabel = ref('')
const address = ref('')
const error = ref('')
const addressField = ref<InstanceType<typeof Input>>()
const labelField = ref<InstanceType<typeof Input>>()
const existing = shallowRef<HTMLAnchorElement | null>()
const overLimit = computed(() => !!props.limit && readDraft(model.value).text.length > props.limit)
const held = shallowRef<Range>()
let lastModel: string | undefined

function render(value: string) {
  if (!field.value || value === lastModel) return
  const draft = readDraft(value)
  field.value.replaceChildren(linkFragment(draft.text, draft.links, draft.emojis))
  findEmojiSlots()
  held.value = undefined
  dialog.value = false
  lastModel = value
}
onMounted(() => render(model.value))
watch(model, render, { flush: 'sync' })

function publish() {
  if (!field.value) return
  const draft = readEditor(field.value)
  lastModel = writeDraft(draft.text, draft.links, draft.emojis)
  model.value = lastModel
  if (!draft.text && field.value.childNodes.length) field.value.replaceChildren()
  findEmojiSlots()
}
function liveRange() {
  const selection = window.getSelection()
  if (selection?.rangeCount) {
    const range = selection.getRangeAt(0)
    if (field.value?.contains(range.commonAncestorContainer)) return range.cloneRange()
  }
}
function range() {
  const found = liveRange() ?? held.value
  if (found && field.value?.contains(found.commonAncestorContainer)) return found.cloneRange()
  const end = document.createRange()
  end.selectNodeContents(field.value!)
  end.collapse(false)
  return end
}
function focus(at?: Range) {
  if (!field.value || props.disabled) return
  const target = at ?? range()
  field.value.focus({ preventScroll: true })
  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(target)
}
function replace(at: Range, text: string, links: TextLink[] = [], emojis: InlineEmoji[] = []) {
  if (!field.value || props.disabled) return
  // At the right edge of a linked label, insert after the anchor. Chromium otherwise
  // moves a pasted non-editable image one character inside the link.
  let afterLink = false
  const anchor = emojis.length && at.collapsed && linkAt(at)
  if (anchor) {
    const tail = document.createRange()
    tail.selectNodeContents(anchor)
    tail.setStart(at.endContainer, at.endOffset)
    if (!readEditor(tail.cloneContents()).text) {
      at.setStartAfter(anchor)
      at.collapse(true)
      afterLink = true
    }
  }
  focus(at)
  const holder = document.createElement('div')
  holder.append(linkFragment(text, links, emojis))
  if (afterLink || !document.execCommand('insertHTML', false, holder.innerHTML)) {
    at.deleteContents()
    const fragment = document.createDocumentFragment()
    fragment.append(...holder.childNodes)
    const last = fragment.lastChild
    at.insertNode(fragment)
    if (last) at.setStartAfter(last)
    at.collapse(true)
    focus(at)
  }
  publish()
  held.value = liveRange()
}
function insertText(value: string) {
  const draft = readDraft(value)
  replace(range(), draft.text, draft.links, draft.emojis)
}
defineExpose({ focus, insertText })
function linkAt(at: Range) {
  const node = at.commonAncestorContainer
  return (node instanceof Element ? node : node.parentElement)?.closest('a')
}
function openLink() {
  if (!field.value || props.disabled) return
  const at = range()
  const link = linkAt(at)
  existing.value = link
  if (link) at.selectNode(link)
  linkLabel.value = readEditor(at.cloneContents()).text
  address.value = link?.getAttribute('href') ?? ''
  if (!link && !at.collapsed && at.endContainer.nodeType === Node.TEXT_NODE) {
    const suffix = followingUrl((at.endContainer.textContent ?? '').slice(at.endOffset))
    if (suffix) {
      address.value = suffix.url
      at.setEnd(at.endContainer, at.endOffset + suffix.length)
    }
  }
  held.value = at
  error.value = ''
  dialog.value = true
}
function apply(unlink = false) {
  const url = pastedUrl(address.value)
  if (!unlink && (!linkLabel.value.trim() || !url)) {
    error.value = linkLabel.value.trim() ? 'Введите адрес сайта, например https://example.com.' : 'Введите текст ссылки.'
    return
  }
  const at = held.value
  if (!at || !field.value?.contains(at.commonAncestorContainer)) { dialog.value = false; return }
  const anchor = existing.value
  dialog.value = false
  // Let the modal release its focus trap before restoring the editor selection.
  void nextTick(() => {
    if (unlink && anchor && field.value?.contains(anchor)) {
      at.selectNodeContents(anchor)
      focus(at)
      document.execCommand('unlink')
      if (field.value.contains(anchor)) anchor.replaceWith(...anchor.childNodes)
      publish()
      held.value = liveRange()
    } else if (!unlink) {
      const selected = readEditor(at.cloneContents())
      replace(at, linkLabel.value, [{ offset: 0, length: linkLabel.value.length, url }], selected.text.startsWith(linkLabel.value) ? selected.emojis : [])
    }
  })
}
function keys(event: KeyboardEvent) {
  if ((event.ctrlKey || event.metaKey) && !event.altKey && event.code === 'KeyK') {
    event.preventDefault()
    openLink()
  } else emit('keydown', event)
}
async function paste(event: ClipboardEvent) {
  const data = event.clipboardData
  if (!data || event.defaultPrevented) return
  const template = document.createElement('template')
  template.innerHTML = data.getData('text/html')
  const rich = readEditor(template.content)
  if (!rich.emojis.length) emit('paste', event)
  if (event.defaultPrevented || (data.files.length && !rich.emojis.length)) return
  if (rich.emojis.length) event.stopPropagation()
  event.preventDefault()
  const plain = data.getData('text/plain')
  const at = range()
  const url = pastedUrl(plain)
  if (url && !at.collapsed && readEditor(at.cloneContents()).text.trim()) {
    const { text: name, emojis } = readEditor(at.cloneContents())
    const link = linkAt(at)
    if (link && link.textContent === name) at.selectNode(link)
    else if (at.endContainer.nodeType === Node.TEXT_NODE) {
      const suffix = followingUrl((at.endContainer.textContent ?? '').slice(at.endOffset))
      if (suffix?.url === url) at.setEnd(at.endContainer, at.endOffset + suffix.length)
    }
    replace(at, name, [{ offset: 0, length: name.length, url }], emojis)
    return
  }
  if (url && !rich.emojis.length && !rich.links.length) {
    replace(at, plain, [{ offset: plain.indexOf(plain.trim()), length: plain.trim().length, url }])
    return
  }
  const draft = rich.emojis.length || rich.links.length ? rich : readDraft((plain || rich.text).replace(/\r\n/g, '\n'))
  // The Windows desktop client sometimes places the emoji IDs only in its private clipboard format.
  if (import.meta.env.MODE !== 'demo' && event.isTrusted && !draft.emojis?.length && draft.text.length <= 16384 && /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20e3\ufe0f]/u.test(draft.text) &&
      /^Win/.test(navigator.platform) && ['localhost','127.0.0.1'].includes(location.hostname)) {
    const el = field.value
    if (!el) return
    const context = el.closest<HTMLElement>('fieldset, form') ?? el
    const before = model.value
    const wasInert = context.inert
    context.inert = true
    el.setAttribute('aria-busy', 'true')
    try { draft.emojis = await desktopPasteEmojis(draft.text) }
    finally { context.inert = wasInert; el.removeAttribute('aria-busy') }
    if (!el.isConnected || el !== field.value || model.value !== before || !el.contains(at.commonAncestorContainer)) return
  }
  replace(at, draft.text, draft.links, draft.emojis)
}
function click(event: MouseEvent) {
  const a = (event.target as Element).closest('a')
  if (!a || !window.getSelection()?.isCollapsed) return
  event.preventDefault()
  window.open(a.href, '_blank', 'noopener,noreferrer')
}
function remember() { if (!dialog.value) held.value = liveRange() ?? held.value }
</script>

<template>
  <div class="min-w-0 flex-1">
    <div class="relative">
      <div ref="field" v-bind="$attrs" :id="id" role="textbox" aria-multiline="true" :aria-label="label" :aria-disabled="disabled"
        :contenteditable="disabled ? 'false' : 'true'" :data-placeholder="placeholder" :aria-placeholder="placeholder"
        :aria-invalid="overLimit || undefined"
        aria-keyshortcuts="Control+k Meta+k"
        :class="cn('link-editor min-h-14 min-w-0 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-input/60 bg-transparent px-2.5 py-2 text-base outline-none focus-visible:ring-2 focus-visible:ring-ring md:text-sm', props.class, clearable && 'pr-20')"
        @input="publish" @keydown="keys" @paste="paste" @click="click" @blur="remember" @dragover.prevent @drop.prevent />
      <Button v-if="clearable" type="button" size="xs" variant="ghost" class="absolute right-1 bottom-0 h-6 px-2 text-xs text-muted-foreground" :disabled="disabled" @click="emit('clear')">Очистить</Button>
    </div>
    <p v-if="overLimit" role="alert" class="px-1 text-xs text-destructive">Сократите текст до {{ limit }} символов.</p>
  </div>
  <template v-if="account">
    <Teleport v-for="el in emojiSlots" :key="slotKeys.get(el)" :to="el">
      <InlineCustomEmoji :id="el.dataset.customEmojiId!" :alt="el.dataset.emoji!" :operator="account" still />
    </Teleport>
  </template>
  <Dialog v-model:open="dialog">
    <DialogContent class="sm:max-w-sm" @close-auto-focus.prevent="focus()"
      @open-auto-focus.prevent="(linkLabel ? addressField : labelField)?.$el.focus()">
      <DialogHeader>
        <DialogTitle>{{ existing ? 'Изменить ссылку' : 'Вставить ссылку' }}</DialogTitle>
        <DialogDescription class="sr-only">Выберите текст и укажите адрес, который он откроет.</DialogDescription>
      </DialogHeader>
      <div class="grid gap-3" @keydown.enter.prevent.stop="apply()">
        <label class="grid gap-1.5 text-sm">Текст ссылки<Input ref="labelField" v-model="linkLabel" autocomplete="off" /></label>
        <label class="grid gap-1.5 text-sm">Адрес ссылки<Input ref="addressField" v-model="address" inputmode="url" placeholder="https://" autocomplete="url" :aria-invalid="!!error" /></label>
      </div>
      <p v-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>
      <div class="flex flex-wrap justify-end gap-2">
        <Button v-if="existing" type="button" variant="ghost" class="mr-auto" @click="apply(true)">Убрать ссылку</Button>
        <Button type="button" variant="outline" @click="dialog=false">Отмена</Button>
        <Button type="button" @click="apply()">Применить</Button>
      </div>
    </DialogContent>
  </Dialog>
</template>

<style scoped>
.link-editor:empty::before { content: attr(data-placeholder); color: var(--muted-foreground); pointer-events: none; }
</style>
