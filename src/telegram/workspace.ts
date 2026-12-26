import type { TelegramOperatorProfile, TelegramTestState } from './api'

export type AccountNotice = 'spam' | 'blocked' | 'warning'
export type Operator = { name: string; label?: string | null; profile?: TelegramOperatorProfile; phase?: TelegramTestState['phase']; ready: boolean; unreadMessages: number; next_at: number; waitUntil?: number | null; hold: string; notice?: AccountNotice | null; autoDistribute?: boolean }
export function operatorLabel(operators: Operator[] | undefined, name: string) {
  return operators?.find(item => item.name === name)?.label || '@' + name
}
export type Campaign = { round: number; id: number; batch: number; account: string; state: 'running'|'paused'|'done'|'stopped'; total: number; sent: number; skipped: number; current: string; lastSent: string; cooldownUntil: number; resumeAfter?: number; uncertain: {peer:string;reason:string}[] }
export type Distribution = {
  id: string
  running: boolean
  result: { processed: number; replies: number; untracked: number; failed: number; offline: string[]; migrated: string[]; stopped: boolean }
}
export type BatchAssignment = { account: string; batch: number }
export type Refill = {
  id: number; batch: number; goal: number; state: Campaign['state'] | 'exhausted'; reportIssue?: string
  accounts: { account: string; sent: number; skipped: number; lastSent: string }[]
}
export type Workspace = { simulationOffset?: number; refill?: Refill; refills?: Refill[]; refillDraft?: { id: string; ready: boolean; issue?: string; files?: number }; dailySent: number; namedBatches?: BatchOption[]; distribution?: Distribution | null; primary: string; accounts: Operator[]; jobs: Campaign[]; sentBatches: number[]; directSentBatches?: number[]; reservedBatches?: number[]; queuedBatches?: number[]; assignments?: BatchAssignment[]; unreadMessages: number }
export type OpenedBatch = { name?: string; number: number; chatIds: string[]; unavailable: number; duplicates?: number; drafts?: { peer: string; channel: boolean }[] }
export type BatchOption = { number: number; name?: string; count: number }

export function usedBatchNumbers(workspace: Workspace) {
  const used = new Set([...workspace.sentBatches, ...(workspace.directSentBatches ?? [])])
  for (const job of workspace.jobs) {
    if (job.sent > 0) used.add(job.batch)
  }
  return used
}

export async function workspaceRequest<T>(route: string, body?: Record<string, unknown>, account?: string, signal?: AbortSignal): Promise<T> {
  const url = '/api/telegram-test/' + route + (account ? '?account=' + encodeURIComponent(account) : '')
  const res = await fetch(url, body ? { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body), signal } : {cache:'no-store', signal})
  const data = await res.json()
  if (!res.ok) throw new Error(data.error || 'Локальный сервер недоступен.')
  return data as T
}
