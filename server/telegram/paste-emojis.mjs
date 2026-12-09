import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { emojiId } from '../../src/telegram/text-links.mjs'

const run = promisify(execFile)
const script = fileURLToPath(new URL('./paste-emojis.ps1', import.meta.url))

// Telegram Desktop serializes the selection's formatting with Qt 5.1 QDataStream.
export function desktopEmojiRanges(bytes, textLength) {
  if (bytes.length < 4 || bytes.length > 262144) return []
  const count = bytes.readInt32BE(0)
  if (count < 1 || count > textLength) return []
  const result = []
  let cursor = 4
  for (let index = 0; index < count; index++) {
    if (cursor + 12 > bytes.length) return []
    const offset = bytes.readInt32BE(cursor), length = bytes.readInt32BE(cursor + 4)
    const size = bytes.readUInt32BE(cursor + 8)
    cursor += 12
    if (offset < 0 || length <= 0 || offset + length > textLength || size % 2 || size > bytes.length - cursor) return []
    const tag = Buffer.from(bytes.subarray(cursor, cursor + size)).swap16().toString('utf16le')
    cursor += size
    const emojiTag = tag.split('\\').find(part => part.startsWith('custom-emoji://'))
    const id = emojiId(/^custom-emoji:\/\/([1-9]\d{0,18})(?:\?\d+)?$/.exec(emojiTag ?? '')?.[1])
    if (id && length <= 64) result.push({ offset, length, id })
  }
  return result
}

export async function pastedEmojis(digest, length) {
  if (process.platform !== 'win32' || typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest) ||
      !Number.isInteger(length) || length < 1 || length > 16384) return []
  try {
    const { stdout } = await run('powershell.exe', ['-NoProfile','-NonInteractive','-STA','-File', script, digest],
      { windowsHide: true, timeout: 2200, maxBuffer: 360000 })
    return desktopEmojiRanges(Buffer.from(stdout, 'base64'), length)
  } catch { return [] }
}
