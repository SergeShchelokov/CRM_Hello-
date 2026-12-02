import { randomUUID } from 'node:crypto'
import { unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import QRCode from 'qrcode'
import { createLocalClient } from './tdlib.mjs'
import { openTestDialog } from './conversation.mjs'

const maxPhotoBytes = 5 * 1024 * 1024

export function publicTelegramError(error) {
  if (typeof error?.code === 'string' && error.code.startsWith('TEST_')) return error.message
  const detail = /^[A-Z][A-Z0-9_]{2,80}$/.test(error?.message) ? ' (' + error.message + ')' : ''
  return 'Не удалось выполнить действие в Telegram' + detail + '.'
}

function invalid(message, code = 'TEST_INPUT') {
  return Object.assign(new Error(message), { code })
}

async function savePhoto(directory, dataUrl) {
  const match = /^data:image\/(jpeg|png);base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl)
  if (!match || match[2].length > Math.ceil(maxPhotoBytes / 3) * 4) {
    throw invalid('Выберите фото JPG или PNG до 5 МБ.')
  }
  const bytes = Buffer.from(match[2], 'base64')
  const png = match[1] === 'png'
  const signature = png ? '89504e470d0a1a0a' : 'ffd8ff'
  if (bytes.length > maxPhotoBytes || !bytes.subarray(0, signature.length / 2).equals(Buffer.from(signature, 'hex'))) {
    throw invalid('Выберите корректное фото JPG или PNG до 5 МБ.')
  }
  const path = join(directory, randomUUID() + (png ? '.png' : '.jpg'))
  await writeFile(path, bytes, { flag: 'wx', mode: 0o600 })
  return path
}

export function createTestSession(settings) {
  let phase = settings.ready ? 'idle' : 'setup'
  let driver
  let dialog
  let starting
  let authState = ''
  let qrLink = ''
  let qrImage = ''
  let errorText = ''
  const pendingPhotos = new Map()

  function fail(error) {
    qrImage = ''
    if (error?.code === 'UNEXPECTED_ACCOUNT') {
      phase = 'wrong-account'
      errorText = error.message
      return
    }
    phase = 'error'
    dialog = undefined
    errorText = publicTelegramError(error)
  }

  async function authorize(client, state) {
    if (state._ === 'authorizationStateWaitOtherDeviceConfirmation') {
      if (qrLink === state.link) return
      qrLink = state.link
      const image = await QRCode.toDataURL(state.link, { width: 248, margin: 2 })
      if (qrLink === state.link && driver?.client === client) {
        qrImage = image
        phase = 'qr'
      }
      return
    }

    if (authState === state._) return
    authState = state._
    qrLink = ''
    qrImage = ''
    if (state._ !== 'authorizationStateReady') dialog = undefined
    switch (state._) {
      case 'authorizationStateWaitPhoneNumber':
        phase = 'connecting'
        await client.invoke({ _: 'requestQrCodeAuthentication', other_user_ids: [] })
        break
      case 'authorizationStateWaitPassword':
        phase = 'password'
        break
      case 'authorizationStateReady': {
        const opened = await openTestDialog(client, settings.account, settings.recipient)
        if (driver?.client !== client || authState !== state._) return
        dialog = opened
        phase = 'ready'
        errorText = ''
        break
      }
      case 'authorizationStateWaitTdlibParameters':
      case 'authorizationStateClosing':
      case 'authorizationStateLoggingOut':
      case 'authorizationStateClosed':
        break
      default:
        fail(invalid('Telegram запросил дополнительный шаг входа. Повторите вход с QR.'))
    }
  }

  function onUpdate(client, update) {
    if (driver?.client !== client) return
    if (update._ === 'updateAuthorizationState') {
      void authorize(client, update.authorization_state).catch(error => {
        if (driver?.client === client) fail(error)
      })
      return
    }
    dialog?.update(update)
    if (update._ === 'updateMessageSendSucceeded' || update._ === 'updateMessageSendFailed') {
      const path = pendingPhotos.get(update.old_message_id)
      if (path) {
        pendingPhotos.delete(update.old_message_id)
        void unlink(path).catch(() => {})
      }
    }
  }

  async function close() {
    const current = driver
    driver = undefined
    dialog = undefined
    authState = ''
    qrLink = ''
    qrImage = ''
    pendingPhotos.clear()
    if (current && !current.client.isClosed()) await current.client.close()
  }

  async function start() {
    await close()
    phase = 'connecting'
    errorText = ''
    try {
      driver = await createLocalClient(settings)
      const { client } = driver
      client.on('error', error => { if (driver?.client === client) fail(error) })
      client.on('update', update => onUpdate(client, update))
      await authorize(client, await client.invoke({ _: 'getAuthorizationState' }))
    } catch (error) {
      fail(error)
    }
  }

  return {
    snapshot: () => ({
      phase,
      expectedAccount: settings.account ? '@' + settings.account : '',
      recipient: settings.recipient ? '@' + settings.recipient : 'Избранное',
      account: '',
      qrImage,
      error: errorText,
      messages: [],
      ...dialog?.snapshot(),
    }),
    async connect() {
      if (!settings.ready) throw invalid('Заполните настройки Telegram в .env.local.')
      if (phase !== 'idle' && phase !== 'error') return
      starting ??= start().finally(() => { starting = undefined })
      await starting
    },
    async password(password) {
      if (phase !== 'password' || typeof password !== 'string' || !password) {
        throw invalid('Введите пароль двухэтапной проверки в окне входа.')
      }
      await driver.client.invoke({ _: 'checkAuthenticationPassword', password })
    },
    async changeAccount() {
      if (phase !== 'wrong-account') throw invalid('Смена доступна после входа в другой аккаунт.')
      const { client } = driver
      const closed = new Promise(resolve => client.once('close', resolve))
      await client.invoke({ _: 'logOut' })
      await closed
      await close()
      phase = 'idle'
      errorText = ''
    },
    async send(draft) {
      if (draft.confirmed !== 'yes') {
        throw invalid('Подтвердите отправку тестового сообщения.', 'TEST_CONFIRMATION_REQUIRED')
      }
      if (phase !== 'ready' || !dialog) throw invalid('Сначала подключите тестовый диалог.')
      const target = dialog
      const text = typeof draft.text === 'string' ? draft.text.trim() : ''
      if (typeof draft.photo !== 'string' || !draft.photo) {
        await target.sendText(text)
        return
      }

      const path = await savePhoto(driver.uploads, draft.photo)
      try {
        if (dialog !== target) throw invalid('Тестовый диалог был отключён.')
        const id = await target.sendPhoto(path, text)
        pendingPhotos.set(id, path)
      } catch (error) {
        await unlink(path).catch(() => {})
        throw error
      }
    },
    close,
  }
}
