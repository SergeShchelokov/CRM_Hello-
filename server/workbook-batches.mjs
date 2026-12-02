import { execFile } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)
const reader = fileURLToPath(new URL('./read-contact-rows.ps1', import.meta.url))

function profileLink(formula, label, service) {
  const href = /^HYPERLINK\("([^"]+)"/i.exec(formula ?? '')?.[1]
  const handle = /^@([\w.]+)$/.exec(label ?? '')?.[1]
  const host = service === 'instagram' ? 'www.instagram.com' : 't.me'
  try {
    const url = new URL(href ?? (handle ? `https://${host}/${handle}` : ''))
    const hostname = url.hostname.replace(/^www\./, '')
    if (url.protocol === 'https:' && hostname === host.replace(/^www\./, '') && url.pathname !== '/') return url.href
  } catch {
    return undefined
  }
}

export function readyBatches(rows) {
  const header = rows[0]?.values
  if (header?.[0] !== 'Instagram' || header?.[1] !== 'Личный Telegram' || header?.[9] !== 'Пачка') {
    throw new Error('Unexpected headers in InfluencerContacts')
  }
  const groups = new Map()
  for (const { number, values, formulas } of rows.slice(1)) {
    const batch = Number(values[9])
    if (!Number.isInteger(batch) || batch < 1) continue
    const date = Number(values[8])
    const checked = Number.isInteger(date) && date > 0 && date < 100000
      ? new Date(Date.UTC(1899, 11, 30) + date * 86_400_000).toISOString().slice(0, 10)
      : values[8] ?? ''
    const contact = {
      number,
      batch,
      instagram: values[0] ?? '',
      instagramUrl: profileLink(formulas[0], values[0], 'instagram'),
      telegram: values[1] ?? '',
      telegramUrl: profileLink(formulas[1], values[1], 'telegram'),
      city: values[2] ?? '',
      activity: values[3] ?? '',
      views: values[4] ?? '',
      telegramEvidence: values[5] ?? '',
      cityEvidence: values[6] ?? '',
      topic: values[7] ?? '',
      checked,
    }
    if (!groups.has(batch)) groups.set(batch, [])
    groups.get(batch).push(contact)
  }
  return [...groups]
    .filter(([, contacts]) => contacts.length === 40
      && new Set(contacts.map(contact => contact.instagram.toLowerCase())).size === 40
      && contacts.every(contact => contact.instagramUrl && contact.city && contact.checked
        && contact.activity && contact.views && contact.telegram && contact.telegramEvidence && contact.cityEvidence))
    .map(([number, contacts]) => ({ number, contacts: contacts.sort((a, b) => a.number - b.number) }))
    .sort((a, b) => b.number - a.number)
}

let cached
export async function loadBatches(workbook) {
  if (!workbook) return []
  const { mtimeNs, size, ino } = await stat(workbook, { bigint: true })
  const revision = `${workbook}:${mtimeNs}:${size}:${ino}`
  if (cached?.revision === revision) return cached.result

  const args = ['-NoProfile', '-NonInteractive', '-File', reader, '-Workbook', workbook]
  const options = { windowsHide: true, maxBuffer: 8 * 1024 * 1024, timeout: 15_000 }
  const result = run('pwsh.exe', args, options)
    .catch(error => {
      if (error.code !== 'ENOENT') throw error
      return run('powershell.exe', args, options)
    })
    .then(({ stdout }) => readyBatches(JSON.parse(stdout)))
    .catch(error => {
      if (cached?.revision === revision) cached = undefined
      throw error
    })
  cached = { revision, result }
  return result
}

export function workbookBatchesPlugin(workbook) {
  function connect(server) {
    server.middlewares.use(async (request, response, next) => {
      if (request.url !== '/api/ready-batches' || request.method !== 'GET') return next()
      response.setHeader('Content-Type', 'application/json; charset=utf-8')
      response.setHeader('Cache-Control', 'no-store')
      try {
        response.end(JSON.stringify(await loadBatches(workbook)))
      } catch (error) {
        server.config.logger.error(`[crm] ${error.message}`)
        response.statusCode = 503
        response.end(JSON.stringify({ error: 'Не удалось прочитать общую таблицу' }))
      }
    })
  }
  return { name: 'crm-workbook-batches', configureServer: connect, configurePreviewServer: connect }
}
