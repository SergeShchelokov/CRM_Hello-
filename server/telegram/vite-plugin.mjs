import { createTestSession, publicTelegramError } from './session.mjs'
import { readTelegramSettings } from './tdlib.mjs'

const apiPrefix = '/api/telegram-test'
const maxBodyBytes = 7 * 1024 * 1024

function json(response, status, payload) {
  response.statusCode = status
  response.setHeader('Content-Type', 'application/json; charset=utf-8')
  response.setHeader('Cache-Control', 'no-store')
  response.end(JSON.stringify(payload))
}

async function readBody(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > maxBodyBytes) throw new Error('Request too large')
    chunks.push(chunk)
  }
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Invalid JSON body')
  return body
}

export function telegramTestPlugin(env) {
  const session = createTestSession(readTelegramSettings(env))
  const actions = new Map([
    [apiPrefix + '/connect', () => session.connect()],
    [apiPrefix + '/password', body => session.password(body.password)],
    [apiPrefix + '/change-account', () => session.changeAccount()],
    [apiPrefix + '/send', body => session.send(body)],
  ])

  function attach(server) {
    server.httpServer?.once('close', () => { void session.close().catch(() => {}) })
    server.middlewares.use(async (request, response, next) => {
      const route = request.url?.split('?')[0] ?? ''
      if (route !== apiPrefix && !route.startsWith(apiPrefix + '/')) return next()

      const localHost = /^(127\.0\.0\.1|localhost):\d+$/.test(request.headers.host ?? '')
      const origin = request.headers.origin
      if (!localHost || (origin && origin !== 'http://' + request.headers.host)) {
        return json(response, 403, { error: 'Тест Telegram доступен из локальной CRM.' })
      }

      if (request.method === 'GET' && route === apiPrefix) return json(response, 200, session.snapshot())

      const action = actions.get(route)
      if (request.method !== 'POST' || !action) return json(response, 404, { error: 'Действие не найдено.' })
      if (!origin || !request.headers['content-type']?.startsWith('application/json')) {
        return json(response, 403, { error: 'Запустите действие из окна CRM.' })
      }

      let body
      try {
        body = await readBody(request)
      } catch {
        return json(response, 400, { error: 'Проверьте формат и размер запроса.' })
      }

      try {
        await action(body)
        return json(response, 200, session.snapshot())
      } catch (error) {
        return json(response, 400, { error: publicTelegramError(error) })
      }
    })
  }

  return { name: 'crm-telegram-test', configureServer: attach, configurePreviewServer: attach }
}
