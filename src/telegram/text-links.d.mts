export type TextLink = { offset: number; length: number; url: string; bare?: boolean }
export type InlineEmoji = { offset: number; length: number; id: string }
export type LinkPart = { text: string; url?: string }
export function webUrl(value: unknown): string
export function pastedUrl(value: string): string
export function readDraft(source: string): { text: string; links: TextLink[]; emojis?: InlineEmoji[] }
export function textParts(text: string, links?: TextLink[]): LinkPart[]
export function writeDraft(text: string, links?: TextLink[], emojis?: InlineEmoji[]): string
export function emojiId(value: unknown): string
export function richParts(text: string, links?: TextLink[], emojis?: InlineEmoji[]): { url?: string; pieces: { text: string; id?: string }[] }[]
