import { randomUUID } from 'node:crypto'
import { inputError } from './jobs.mjs'
import { publicTelegramError } from './session.mjs'

export function registerPairedAccount(workspace, sessions, operatorConfig, config, session, user) {
  const existing = workspace.findAccount(user)
  const name = existing || ('tg-' + user.id)
  const previous = sessions.get(name)
  const adopted = previous?.verifiedUserId() !== user.id
  const sessionKey = config.sessionKey
  const next = adopted ? operatorConfig(name) : null
  workspace.saveIdentity(name, user, adopted ? sessionKey : null)
  if (adopted) {
    Object.assign(config, next, { pairing: false, accountId: user.id, label: user.label, sessionKey })
    sessions.set(name, session)
  }
  return { name, existing: Boolean(existing), adopted, closing: adopted ? previous?.close() : undefined }
}

export function createAccountPairing(createSession, register, removeFiles) {
  const attempts = new Map()
  const pending = new Set()
  const validId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/

  function track(closing) {
    if (!closing) return
    pending.add(closing)
    const done = () => pending.delete(closing)
    closing.then(done, done)
    return closing
  }

  function discard(attempt) {
    if (attempt.adopted) return
    attempt.cleanup ??= track(Promise.resolve(attempt.starting).then(async () => {
      try { await attempt.session.discardPairing() }
      finally { await removeFiles(attempt.key) }
    }))
    return attempt.cleanup
  }

  async function cancel(id) {
    const attempt = attempts.get(id)
    if (!attempt) return
    attempts.delete(id)
    clearTimeout(attempt.timer)
    await discard(attempt)
  }

  function start(id) {
    const attempt = { key: 'qr-' + randomUUID(), adopted: false }
    attempt.session = createSession(attempt.key, (config, user) => {
      if (attempts.get(id) !== attempt) return false
      const result = register(config, attempt.session, user)
      track(result.closing)
      attempt.adopted = result.adopted
      attempt.result = { phase: 'done', name: result.name, label: user.label, existing: result.existing }
      // A duplicate scan owns only its temporary login, never the connected session.
      if (!attempt.adopted) void discard(attempt).catch(() => {})
      return attempt.adopted
    })
    attempts.set(id, attempt)
    attempt.starting = attempt.session.connect().catch(error => { attempt.error = publicTelegramError(error) })
    return attempt
  }

  return {
    async handle({ action, id, password }) {
      if (typeof id !== 'string' || !validId.test(id)) throw inputError('Откройте подключение аккаунта заново.')
      if (action === 'cancel') { await cancel(id); return { phase: 'closed' } }
      if (!['start', 'status', 'password'].includes(action)) throw inputError('Неизвестное действие входа.')
      const attempt = attempts.get(id) ?? (action === 'start' ? start(id) : null)
      if (!attempt) throw inputError('Срок подключения истёк. Получите новый QR-код.')
      clearTimeout(attempt.timer)
      attempt.timer = setTimeout(() => { void cancel(id).catch(() => {}) }, 120_000)
      attempt.timer.unref()
      if (attempt.result) return attempt.result
      if (action === 'password') {
        try { await attempt.session.password(password) }
        catch (error) {
          if (error.message === 'PASSWORD_HASH_INVALID') throw inputError('Неверный облачный пароль. Попробуйте ещё раз.')
          throw error
        }
      }
      if (attempt.error) return { phase: 'error', error: attempt.error }
      const state = attempt.session.loginState()
      return attempt.result ?? { ...state, phase: state.phase === 'idle' ? 'connecting' : state.phase }
    },
    close: () => Promise.allSettled([...Array.from(attempts.keys(), cancel), ...pending]),
  }
}
