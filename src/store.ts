import type { Ledger, LedgerInfo, Operation, Rates } from './types'
import { isSafeImage, parseLedger } from './validation'
import {
  type Config,
  assertActiveConfig,
  bookKey,
  bundled,
  configFor,
  dataDir,
  initialConfig,
  language,
  messageOf,
  modeOf,
  randomId,
  saveConfigRecord,
  scope,
  tr,
  usesLegacy,
  withLedger,
} from './storage/config'
import { type Version, read, write } from './storage/database'
import {
  type HistoryEntry,
  applyOp,
  emptyData,
  equal,
  includesRestore,
  project,
  reconcile,
  revision,
  sameLedger,
  snapshotAt,
  SyncConflict,
} from './storage/changes'
import {
  type Book,
  type Catalog,
  legacyBook,
  legacyCatalog,
  newBook,
  inlinePending,
  mapPhotos,
  planMedia,
  ratesFrom,
} from './storage/documents'
import {
  fetchMedia,
  getFile,
  localFile,
  putFile,
  rawUrl,
  readIndex,
  readLedger,
  remoteHistory,
  retryable,
  testRepository,
} from './storage/github'
import { createRemoteLedger, uploadBatch } from './storage/upload'
import { inspect, type PendingChoice, type PendingReview } from './storage/review'
import { together } from './together/contract'
import { SharedLedger } from './together/remote'

export type { Config, HistoryEntry, PendingChoice, PendingReview }
export type { PendingConflict } from './storage/review'
export { applyOp, DEFAULT_METHODS, emptyData } from './storage/changes'

export interface StoreState {
  mode: 'local' | 'readonly' | 'github' | 'shared'
  status: 'idle' | 'loading' | 'saving' | 'ok' | 'error'
  data: Ledger
  rates: Rates
  ledgers: LedgerInfo[]
  ledger: string
  lastSync: number | null
  loaded: boolean
  pending: number
  requests?: number
  error: string
  conflict: boolean
}

const shared = together ? new SharedLedger(publish, () => state) : null
let config = shared?.config() ?? initialConfig()
let book: Version<Book> | null = null
let catalog: Version<Catalog> | null = null
let state: StoreState = {
  mode: shared ? 'shared' : modeOf(config),
  status: 'idle',
  data: emptyData(),
  rates: {},
  ledgers: [],
  ledger: config.ledger,
  lastSync: null,
  loaded: false,
  pending: 0,
  error: '',
  conflict: false,
}

const listeners = new Set<() => void>()
const sources = new WeakMap<Ledger, string>()
export function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

// A login change can precede the next refresh or the previous view unmounting.
// Never return another account's last view in the meantime.
const initialState = state
export const getSnapshot = () => (shared && state.loaded && !shared.canWrite() ? initialState : state)
export const getConfig = () => shared?.config() ?? { ...config }
export const canWrite = () => (shared ? shared.canWrite() : !!book && state.mode !== 'readonly')
export const canEdit = (id: string) => (shared ? shared.canEdit(id) : canWrite())
export const ledgerName = (id = state.ledger) =>
  shared
    ? tr('一起记', 'Together')
    : state.ledgers.find((item) => item.id === id)?.name || id || tr('日常聚餐', 'Daily meals')

function publish(changes: Partial<StoreState>) {
  if (!shared && changes.data) sources.set(changes.data, bookKey(config))
  state = { ...state, conflict: changes.status ? false : state.conflict, ...changes }
  for (const listener of listeners) listener()
}

function publishBook(status: StoreState['status']) {
  const saved = book?.value
  publish({
    mode: modeOf(config),
    ledger: config.ledger,
    status,
    error: '',
    loaded: !!saved,
    pending: saved?.pending.length ?? 0,
    lastSync: saved?.lastSync ?? null,
    data: saved ? project(saved.base, saved.pending) : emptyData(),
    rates: catalog?.value.rates ?? {},
    ledgers: catalog?.value.ledgers ?? [],
  })
}

function checkContext(source: string) {
  if (source !== bookKey(config))
    throw new Error(tr('账本已切换，请重新打开。', 'Ledger changed. Please reopen it.'))
}

function writable() {
  assertActiveConfig(config)
  if (state.mode === 'readonly')
    throw new Error(tr('只读模式，请先设置 GitHub Token。', 'Read-only. Set a GitHub token first.'))
  if (!book) throw new Error(tr('尚未加载有效账本，请刷新。', 'No valid ledger loaded. Refresh first.'))
  return book.value
}

async function requireSynced(all = false) {
  const ids = new Set([config.ledger])
  if (all) {
    ids.add('')
    for (const item of state.ledgers) ids.add(item.id)
  }
  for (const id of ids) {
    const latest = book && (await read<Book>(bookKey(withLedger(config, id))))
    if (state.pending || latest?.value.pending.length) {
      throw new Error(
        tr('请先同步本机修改再切换账本。', 'Sync pending changes before switching ledgers.'),
      )
    }
  }
}

// Serialize configuration, active-book changes and saves. Re-check the ledger
// when an operation starts so a queued form can never land in another ledger.
let queue = Promise.resolve()
function run<T>(task: () => Promise<T>) {
  if (shared)
    return Promise.reject<T>(
      new Error(tr('共享账本不支持此操作。', 'Unavailable in the shared ledger.')),
    )
  const source = bookKey(config)
  const perform = () => {
    checkContext(source)
    return task()
  }
  const result = queue.then(() =>
    globalThis.navigator?.locks
      ? navigator.locks.request('meal-ledger:' + scope(config), perform)
      : perform(),
  )
  queue = result.then(
    () => {},
    () => {},
  )
  return result
}

// Send only the storage scope. Other tabs re-read the atomic IDB snapshot
// after their current dialog closes, without fetching or publishing anything.
let channel: BroadcastChannel | undefined
export function watchTabs(changed: () => void) {
  if (shared || typeof window === 'undefined' || !window.BroadcastChannel) return
  try {
    const listener = new BroadcastChannel('onigiri:v2:changes')
    channel = listener
    listener.onmessage = (event) => {
      if (event.data === scope(config)) changed()
    }
    return () => {
      if (channel === listener) channel = undefined
      listener.close()
    }
  } catch {
    // Storage still performs revision checks in browsers without this channel.
  }
}
function notifyTabs() {
  try {
    channel?.postMessage(scope(config))
  } catch {
    /* A closing page needs no notification. */
  }
}
export function loadFromOtherTab() {
  if (shared) return shared.refresh()
  return run(async () => {
    assertActiveConfig(config)
    const [nextBook, nextCatalog] = await Promise.all([
      read<Book>(bookKey(config)),
      read<Catalog>(scope(config)),
    ])
    const sameBook = nextBook?.revision === book?.revision
    if (sameBook && nextCatalog?.revision === catalog?.revision) return
    if (!nextBook) return
    project(parseLedger(nextBook.value.base, language()), nextBook.value.pending)
    book = nextBook
    if (nextCatalog) catalog = nextCatalog
    // Preserve a pending conflict until an explicit resolution changes this book.
    if (sameBook) publish({ ledgers: catalog?.value.ledgers || [], rates: catalog?.value.rates || {} })
    else publishBook('ok')
  })
}

async function persist(value: Book, expected = book?.revision ?? null) {
  const revision = await write({ key: bookKey(config), revision: expected, value })
  book = { revision, value }
  notifyTabs()
}

async function saveCatalog(value: Catalog) {
  if (catalog && equal(catalog.value, value)) return
  const revision = await write({ key: scope(config), revision: catalog?.revision ?? null, value })
  catalog = { revision, value }
  notifyTabs()
}

async function hydrate() {
  const [storedBook, storedCatalog] = await Promise.all([
    read<Book>(bookKey(config)),
    read<Catalog>(scope(config)),
  ])
  if (storedBook) {
    const { base, pending } = storedBook.value
    project(parseLedger(base, language()), pending)
  }
  book = storedBook
  catalog = storedCatalog
  if (usesLegacy(config)) {
    if (!book) {
      const old = legacyBook(config)
      if (old) await persist(old)
    }
    if (!catalog) await saveCatalog(legacyCatalog(config))
  }
  publishBook('loading')
}

async function loadCatalog(): Promise<Catalog> {
  const path = dataDir(config) + 'rates.json'
  const prior = catalog?.value ?? { rates: {}, ledgers: [] }
  const [rates, ledgers] = await Promise.all([
    (config.owner ? getFile(config, path).then((file) => file.data) : localFile(path))
      .then(ratesFrom)
      .catch(() => ({})),
    config.owner
      ? readIndex(config)
          .then((index) => index.ledgers)
          .catch(() => prior.ledgers)
      : prior.ledgers,
  ])
  return { rates: Object.keys(rates).length ? rates : prior.rates, ledgers }
}

async function reload() {
  publish({ status: 'loading', error: '' })
  try {
    assertActiveConfig(config)
    await hydrate()
    const [seed, next] = await Promise.all([
      config.owner && !state.pending
        ? readLedger(config).then((result) => result.data)
        : book
          ? null
          : localFile(config.path).then((value) => parseLedger(value, language())),
      loadCatalog(),
    ])
    if (seed) {
      const initial = (!book && usesLegacy(config) && legacyBook(config, seed)) || newBook(seed)
      if (config.owner) initial.lastSync = Date.now()
      await persist(initial)
    }
    await saveCatalog(next)
    publishBook('ok')
  } catch (err) {
    if (book) publishBook('error')
    // A first launch on Pages may hit an API limit. Only display bundled
    // fallback files for the exact deployment, never another repository.
    let data = state.data
    let rates = state.rates
    if (!book && bundled(config) && (!config.owner || import.meta.env.MODE !== 'pages')) {
      try {
        data = parseLedger(await localFile(config.path), language())
        rates = ratesFrom(await localFile(dataDir(config) + 'rates.json'))
      } catch {
        /* Keep the original error visible and the fallback read-only. */
      }
    }
    publish({ status: 'error', error: messageOf(err), loaded: true, data, rates })
  }
}

let initialized: Promise<void> | undefined
export function init() {
  if (shared) return shared.init()
  if (!initialized) {
    globalThis.window?.addEventListener('online', () => {
      if (state.mode === 'github' && state.pending) {
        void Promise.resolve(activeUpload)
          .then(syncIfNeeded)
          .catch(() => {})
      }
    })
    initialized = refresh()
  }
  return initialized
}

async function syncIfNeeded() {
  if (state.pending && state.mode === 'github') await flush()
}

export const refresh = () => (shared ? shared.refresh() : run(reload).then(syncIfNeeded))

export function saveConfig(patch: Partial<Config>) {
  return run(async () => {
    assertActiveConfig(config)
    const next = configFor(config, patch)
    const repoChanged = scope(next) !== scope(config)
    const tokenChanged = next.token !== config.token
    if (repoChanged) await requireSynced(true)
    if (tokenChanged && activeUpload) throw busy()
    saveConfigRecord(next)
    config = next
    if (repoChanged) {
      catalog = book = null
      publishBook('loading')
    } else {
      publish({ mode: modeOf(config) })
    }
    if (repoChanged || tokenChanged) await reload()
    return repoChanged || tokenChanged
  }).then((changed) => (changed ? syncIfNeeded() : undefined))
}

export async function testConnection(patch: Partial<Config> = {}): Promise<{
  ok: boolean
  message: string
  canPush?: boolean
  private?: boolean
}> {
  if (shared)
    return {
      ok: false,
      message: tr('共享账本不需要 GitHub 配置。', 'GitHub settings are not used here.'),
    }
  try {
    assertActiveConfig(config)
    return await testRepository(configFor(config, patch))
  } catch (err) {
    return { ok: false, message: messageOf(err) }
  }
}

const busy = () =>
  new Error(tr('正在同步，请完成后再操作。', 'Please wait for synchronization to finish.'))
const stale = () => new Error(tr('本机数据已更改，请刷新。', 'Local changes detected. Please refresh.'))

export function commit(op: Operation, msg: string, expected: Ledger = state.data): Promise<boolean> {
  if (shared) return shared.commit(op, msg, expected)
  return stageCommit(op, msg, expected)
}

function stageCommit(op: Operation, msg: string, expected: Ledger, selective = false) {
  const command = structuredClone(op)
  const seen = expected
  const stage = run(async () => {
    checkContext(sources.get(seen) ?? bookKey(config))
    writable()
    const latest = await read<Book>(bookKey(config))
    if (!latest) throw stale()
    const current = latest.value
    const at = new Date().toISOString()
    const target = applyOp(seen, command)
    // Other tabs may have saved to the same database since this view loaded.
    const local = project(current.base, current.pending)
    // Validate after rebasing. A user may have added a new participant in a
    // nested dialog since the editor captured its initial snapshot.
    const updated = parseLedger(
      reconcile(seen, target, local, !selective && includesRestore(command)),
      language(),
    )
    if (sameLedger(updated, local)) {
      book = latest
      publishBook('ok')
      return !current.pending.length
    }
    const author = updated.members.find((row) => row.id === config.me)?.short || ''
    if (state.mode === 'local') {
      const base = { ...updated, updatedAt: at }
      await persist(
        {
          ...newBook(base),
          history: revision(current.base, base, current.history, msg, author),
        },
        latest.revision,
      )
      publishBook('ok')
      return true
    }
    // A save is acknowledged only once IDB has durably accepted the edit.
    // The UI can distinguish an offline save (false) from a failed one (throw).
    const change: Operation = selective ? { t: 'replaceAll', v: updated } : command
    const pending = [...current.pending, { op: change, at, msg, selective }]
    if (!sameLedger(project(current.base, pending), updated)) throw stale()
    const media = planMedia(updated, current)
    await persist({ ...current, pending, media }, latest.revision)
    publishBook('saving')
    return false
  })
  return stage.then((saved) => saved || flush())
}

let activeUpload: Promise<boolean> | undefined
const uploadKey = () => 'meal-ledger:upload:' + bookKey(config)

async function push() {
  const c = getConfig()
  const key = bookKey(c)
  while (true) {
    const batch = await run(async () => {
      checkContext(key)
      assertActiveConfig(c)
      const latest = await read<Book>(key)
      if (!latest) throw stale()
      book = latest
      publishBook(book.value.pending.length ? 'saving' : 'ok')
      return book.value
    })
    const count = batch.pending.length
    if (!count) return true
    const checkBatch = async () => {
      checkContext(key)
      const stored = await read<Book>(key)
      if (
        !stored ||
        !sameLedger(stored.value.base, batch.base) ||
        !equal(stored.value.pending.slice(0, count), batch.pending)
      )
        throw stale()
      return stored
    }
    const { result, target } = await uploadBatch(c, batch, async () => {
      await checkBatch()
    })
    const done = await run(async () => {
      const latest = await checkBatch()
      const pending = latest.value.pending.slice(count)
      // When edits arrived while uploading, keep their original comparison
      // point. An intervening remote edit to one of those rows must conflict.
      const next = newBook(pending.length ? target : result)
      next.lastSync = Date.now()
      if (pending.length) {
        next.pending = pending
        next.media = planMedia(project(next.base, pending), { ...next, media: latest.value.media })
      }
      await persist(next, latest.revision)
      publishBook(pending.length ? 'saving' : 'ok')
      return !pending.length
    })
    if (done) return true
  }
}

// A separate network lock permits another local save to finish while a PUT is
// slow. At most one tab drains this book at a time. A final pending check closes
// the gap between acknowledging the last batch and releasing the upload lock.
export function flush(): Promise<boolean> {
  if (state.mode !== 'github') return Promise.resolve(false)
  if (!state.pending) return Promise.resolve(true)
  if (!activeUpload) {
    const task = globalThis.navigator?.locks ? navigator.locks.request(uploadKey(), push) : push()
    activeUpload = task
      .catch((err) => {
        publish({ status: 'error', error: messageOf(err), conflict: err instanceof SyncConflict })
        return false
      })
      .finally(() => {
        activeUpload = undefined
      })
  }
  return activeUpload.then((ok) => (ok && state.pending ? flush() : ok))
}

async function whileIdle<T>(task: () => Promise<T>) {
  if (activeUpload) throw busy()
  if (!globalThis.navigator?.locks) return task()
  return navigator.locks.request(uploadKey(), { ifAvailable: true }, (lock) => {
    if (!lock) throw busy()
    return task()
  })
}

export function discardPending() {
  return whileIdle(() =>
    run(async () => {
      if (!book || !book.value.pending.length) return
      await persist({ ...book.value, media: {}, pending: [] })
      publishBook('ok')
      await reload()
    }),
  )
}

interface ReviewVersion {
  key: string
  revision: string
  sha: string
  resolve: ReturnType<typeof inspect>['resolve']
}
const reviews = new WeakMap<PendingReview, ReviewVersion>()
const outdated = () =>
  new Error(tr('本机或远端记录已变更，请重新核对。', 'Local or remote entries changed. Review again.'))

export function reviewPending(): Promise<PendingReview> {
  return whileIdle(() =>
    run(async () => {
      writable()
      const key = bookKey(config)
      const local = await read<Book>(key)
      if (!local?.value.pending.length) throw outdated()
      const remote = await readLedger(config)
      if (!remote.sha) throw outdated()
      const { review, resolve } = inspect(local.value, remote.data)
      reviews.set(review, { key, revision: local.revision, sha: remote.sha, resolve })
      return review
    }),
  )
}

export async function resolvePending(
  review: PendingReview,
  choices: Record<string, PendingChoice>,
): Promise<boolean> {
  const selected = { ...choices }
  const needsSync = await whileIdle(() =>
    run(async () => {
      writable()
      const version = reviews.get(review)
      if (!version || version.key !== bookKey(config)) throw outdated()
      const local = await read<Book>(version.key)
      if (!local || local.revision !== version.revision) throw outdated()
      const merged = version.resolve(selected)
      const remote = await readLedger(config)
      if (remote.sha !== version.sha) throw outdated()
      const next = newBook(remote.data)
      next.lastSync = Date.now()
      if (!sameLedger(merged, remote.data)) {
        const target = inlinePending(merged, local.value.media)
        next.pending = [
          {
            op: { t: 'replaceAll', v: target },
            selective: true,
            at: new Date().toISOString(),
            msg: tr('合并已核对的账本修改', 'Merge reviewed ledger changes'),
          },
        ]
        next.media = planMedia(target, { ...next, media: local.value.media })
      }
      await persist(next, local.revision)
      reviews.delete(review)
      publishBook(next.pending.length ? 'saving' : 'ok')
      return !!next.pending.length
    }),
  )
  return needsSync ? flush() : true
}

// Stage photos with the operation rather than publishing an orphan picture as
// soon as a user picks a file. A canceled form never sends anything to GitHub.
export async function putMedia(dataUrl: string, folder: 'qr' | 'receipts'): Promise<string> {
  if (shared) {
    if (!shared.canWrite())
      throw new Error(tr('请登录并打开共享账本。', 'Sign in and open the shared ledger.'))
  } else writable()
  if (!isSafeImage(dataUrl, folder) || !dataUrl.startsWith('data:')) {
    throw new Error(tr('请选择 JPEG、PNG 或 WebP 图片。', 'Choose a JPEG, PNG or WebP image.'))
  }
  return dataUrl
}

export function mediaUrl(ref: string): string {
  if (!isSafeImage(ref)) return ''
  if (ref.startsWith('data:')) return ref
  if (shared) return shared.canWrite() ? '/api/' + ref : ''
  const path = dataDir(config) + ref
  return config.owner ? rawUrl(config, path) : './' + path
}

export async function loadMedia(ref: string) {
  const url = mediaUrl(ref)
  if (shared && url && !ref.startsWith('data:')) return shared.image(ref)
  if (!url || !config.token || ref.startsWith('data:')) return url
  assertActiveConfig(config)
  return fetchMedia(config, ref)
}

// A portable v1 ledger is the same document with every receipt and payment
// code embedded at its original field. Never add credentials or sync metadata.
export async function exportLedger(): Promise<Ledger> {
  if (!state.loaded || (!shared && !book && !state.data.members.length)) {
    throw new Error(tr('账本未加载，无法备份。', 'Load the ledger before backing it up.'))
  }
  const c = getConfig()
  const source = bookKey(c)
  const checkExport =
    shared?.ownerGuard() ??
    (() => {
      checkContext(source)
      assertActiveConfig(c)
    })
  const snapshot = structuredClone(state.data)
  const refs = new Set<string>()
  mapPhotos(snapshot, (ref) => {
    if (!ref.startsWith('data:')) refs.add(ref)
    return ref
  })
  const images = new Map<string, string>()
  const remaining = [...refs]
  async function download() {
    for (let ref = remaining.pop(); ref; ref = remaining.pop()) {
      checkExport()
      if (!isSafeImage(ref)) throw new Error(tr('附件路径无效', 'Invalid attachment path'))
      try {
        images.set(ref, shared ? await shared.image(ref) : await fetchMedia(c, ref))
      } catch {
        throw new Error(
          tr(
            '附件读取失败，未导出备份。请检查网络和文件 ',
            'Backup stopped. Check your connection and attachment ',
          ) + ref,
        )
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, remaining.length) }, download))
  checkExport()
  return parseLedger(
    mapPhotos(snapshot, (ref) => images.get(ref) ?? ref),
    language(),
  )
}

export async function history(limit = 40): Promise<HistoryEntry[]> {
  if (shared) return shared.history(limit)
  assertActiveConfig(config)
  const source = bookKey(config)
  const count = Math.max(1, Math.min(100, Math.floor(limit)))
  const entries = config.owner
    ? await remoteHistory(config, count)
    : (book?.value.history.slice(0, count).map((row) => row.info) ?? [])
  checkContext(source)
  return entries.map((item) => ({ ...item, source }))
}

export async function ledgerAt(sha: string): Promise<Ledger> {
  if (shared)
    throw new Error(tr('共享账本不支持查看完整旧版本。', 'Full earlier versions are unavailable here.'))
  assertActiveConfig(config)
  if (config.owner) return (await readLedger({ ...config, branch: sha })).data
  if (!book) throw new Error(tr('账本未加载', 'Ledger not loaded'))
  return structuredClone(snapshotAt(book.value.base, book.value.history, sha))
}

export async function undo(entry: HistoryEntry) {
  if (shared) return shared.undo(entry)
  writable()
  const source = bookKey(config)
  checkContext(entry.source ?? source)
  if (!entry.parent) throw new Error(tr('无法撤销初始记录', 'Cannot undo the initial revision'))
  const [before, after] = await Promise.all([ledgerAt(entry.parent), ledgerAt(entry.sha)])
  checkContext(source)
  const next = reconcile(after, before, state.data)
  if (sameLedger(next, state.data))
    throw new Error(tr('已无可撤销的修改', 'No remaining changes to undo'))
  return stageCommit(
    { t: 'replaceAll', v: next },
    tr('撤销 ', 'Undo ') + entry.message,
    state.data,
    true,
  )
}

export function switchLedger(id: string) {
  return run(async () => {
    assertActiveConfig(config)
    if (id === config.ledger) return
    await requireSynced()
    const next = withLedger(config, id)
    if (id && !state.ledgers.some((row) => row.id === id))
      throw new Error(tr('找不到该账本', 'Ledger not found'))
    saveConfigRecord(next)
    config = next
    book = null
    publishBook('loading')
    await reload()
  }).then(syncIfNeeded)
}

function nameFor(name: string) {
  const value = name.trim()
  if (!value) throw new Error(tr('请填写账本名称', 'Enter a ledger name'))
  return value
}

async function updateIndex(change: (existing: LedgerInfo[]) => LedgerInfo[], message: string) {
  writable()
  await requireSynced()
  catalog = await read<Catalog>(scope(config))
  const rates = catalog?.value.rates ?? state.rates
  const existing = catalog?.value.ledgers ?? state.ledgers
  if (state.mode === 'local') {
    const ledgers = change(existing)
    await saveCatalog({ ledgers, rates })
    publish({ ledgers, rates })
    return
  }
  for (let attempt = 0; attempt < 4; attempt++) {
    const index = await readIndex(config)
    const ledgers = change(index.ledgers)
    try {
      assertActiveConfig(config)
      if (!equal(index.ledgers, ledgers)) {
        await putFile(config, dataDir(config) + 'ledgers.json', { ledgers }, index.sha, message)
      }
    } catch (err) {
      if (retryable(err) && attempt < 3) continue
      throw err
    }
    await saveCatalog({ rates, ledgers })
    publish({ ledgers, rates })
    return
  }
}

export function createLedger(name: string, { copyMembers = true } = {}) {
  return run(async () => {
    writable()
    await requireSynced()
    const title = nameFor(name)
    const id = randomId()
    const data = emptyData()
    data.createdAt = new Date().toISOString()
    if (copyMembers) {
      data.members = structuredClone(state.data.members)
      data.methods = [...state.data.methods]
    }
    const item = { id, name: title, createdAt: data.createdAt }
    const latest = await read<Catalog>(scope(config))
    const rates = latest?.value.rates ?? state.rates
    const ledgers = config.owner
      ? await createRemoteLedger(config, item, data, '新建账本 ' + title)
      : [...(latest?.value.ledgers ?? state.ledgers), item]
    const fresh = newBook(data)
    if (config.owner) fresh.lastSync = Date.now()
    const value = { rates, ledgers }
    const revision = await write(
      { key: scope(config), revision: latest?.revision ?? null, value },
      { key: bookKey(withLedger(config, id)), revision: null, value: fresh },
    )
    catalog = { revision, value }
    notifyTabs()
    publish(value)
    return id
  })
}

export function renameLedger(id: string, name: string) {
  const old = state.ledgers.find((item) => item.id === id)?.name
  return run(async () => {
    const title = nameFor(name)
    await updateIndex((rows) => {
      const latest = rows.find((row) => row.id === id)
      if (latest?.name !== old && latest?.name !== title) throw stale()
      if (!latest && id === '') return [...rows, { id, name: title }]
      if (!latest) throw new Error(tr('找不到该账本', 'Ledger not found'))
      return rows.map((row) => (row.id === id ? { ...row, name: title } : row))
    }, '修改账本名称 ' + title)
  })
}

export function hideLedger(id: string, hidden: boolean) {
  return run(async () => {
    if (!id) throw new Error(tr('无法归档主账本', 'The main ledger cannot be archived'))
    await updateIndex(
      (rows) => {
        if (!rows.some((row) => row.id === id)) throw new Error(tr('找不到该账本', 'Ledger not found'))
        return rows.map((row) => (row.id === id ? { ...row, hidden } : row))
      },
      (hidden ? '归档账本 ' : '恢复账本 ') + ledgerName(id),
    )
  })
}
