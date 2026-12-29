import { randomId, saveSetting, storageError, tr } from './config'

// Compare revisions inside a single transaction. A stale tab may neither erase
// another tab's offline queue nor silently overwrite its latest local edit.
export interface Version<T> {
  revision: string
  value: T
}
type Change = { key: string; revision: string | null; value: unknown }
const dbName = 'meal-ledger-v2'
const storeName = 'documents'
const fallbackKey = 'fz.v2:fallback'
let connection: Promise<IDBDatabase> | undefined

const stale = () =>
  new Error(
    tr(
      '另一个窗口已修改账本，请刷新后重试。',
      'Another window changed this ledger. Refresh and try again.',
    ),
  )

function openDatabase() {
  if (connection) return connection
  connection = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(dbName, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(storeName)
    request.onerror = () => reject(storageError(request.error))
    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = () => {
        db.close()
        connection = undefined
      }
      resolve(db)
    }
  })
  return connection
}

// Prefer IndexedDB for photos and undo history. Only select localStorage on
// first use when IndexedDB isn't exposed. Never replace an existing database
// with empty data during a temporary storage failure.
function fallback(): boolean {
  try {
    const saved = localStorage.getItem('fz.v2:backend')
    if (saved) return saved === 'fallback'
    const first = typeof indexedDB === 'undefined' ? 'fallback' : 'indexedDB'
    localStorage.setItem('fz.v2:backend', first)
    return first === 'fallback'
  } catch (err) {
    throw storageError(err)
  }
}

function fallbackRecords() {
  try {
    return JSON.parse(localStorage.getItem(fallbackKey) ?? '{}') as Record<string, Version<unknown>>
  } catch (err) {
    throw storageError(err)
  }
}

export async function read<T>(key: string): Promise<Version<T> | null> {
  if (fallback()) return (fallbackRecords()[key] as Version<T>) ?? null
  const db = await openDatabase()
  return new Promise((resolve, reject) => {
    const request = db.transaction(storeName).objectStore(storeName).get(key)
    request.onsuccess = () => resolve(request.result ?? null)
    request.onerror = () => reject(storageError(request.error))
  })
}

export async function write(...changes: Change[]): Promise<string> {
  const revision = randomId()
  if (fallback()) {
    const records = fallbackRecords()
    for (const change of changes) {
      if ((records[change.key]?.revision ?? null) !== change.revision) throw stale()
      records[change.key] = { revision, value: change.value }
    }
    saveSetting(fallbackKey, records)
    return revision
  }
  const db = await openDatabase()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite')
    const store = tx.objectStore(storeName)
    let conflict = false
    tx.oncomplete = () => resolve(revision)
    tx.onabort = () => reject(conflict ? stale() : storageError(tx.error))
    for (const change of changes) {
      const request = store.get(change.key)
      request.onsuccess = () => {
        if ((request.result?.revision ?? null) !== change.revision) {
          conflict = true
          tx.abort()
        } else {
          store.put({ revision, value: change.value }, change.key)
        }
      }
    }
  })
}
