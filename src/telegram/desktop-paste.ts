import type { InlineEmoji } from './text-links.mjs'

export async function desktopPasteEmojis(text: string): Promise<InlineEmoji[]> {
  try {
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
    const digest = Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
    const response = await fetch('/api/telegram-test/paste-emojis', { method: 'POST', signal: AbortSignal.timeout(2600),
      headers: { 'Content-Type': 'application/json', 'X-CRM-Paste': '1' }, body: JSON.stringify({ digest, length: text.length }) })
    return response.ok ? (await response.json()).emojis ?? [] : []
  } catch { return [] }
}
