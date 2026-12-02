import type { Lead } from './demo'

function workTransaction<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    const request = indexedDB.open('telegram-crm-workspace', 1)
    request.onupgradeneeded = () => { request.result.createObjectStore('workspace') }
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error('Workspace storage is blocked'))
    request.onsuccess = () => {
      const db = request.result
      try {
        const tx = db.transaction('workspace', mode)
        const operation = run(tx.objectStore('workspace'))
        tx.oncomplete = () => { db.close(); resolve(operation.result) }
        tx.onabort = () => { db.close(); reject(tx.error) }
      } catch (error) {
        db.close()
        reject(error)
      }
    }
  })
}

export function loadLeads() {
  return workTransaction<Lead[] | undefined>('readonly', store => store.get('leads'))
}

export function saveLeads(leads: Lead[]) {
  return workTransaction('readwrite', store => store.put(leads, 'leads'))
}
