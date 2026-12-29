import type { StoreState } from '../store'
import type { Ledger, Operation } from '../types'
import { isSafeId, isSafeImage, parseLedger } from '../validation'
import { emptyData, type HistoryEntry } from '../storage/changes'
import { language, messageOf, randomId, tr, type Config } from '../storage/config'
import rates from '../../data/rates.json'
import { api, apiMedia, currentUser, siteOnline } from './api'
import type { EditRequest, SharedSnapshot, UndoRequest } from './contract'

const loginError = () => new Error(tr('登录已失效，请重新登录。', 'Session expired. Sign in again.'))
const stale = () =>
  new Error(tr('账本已更新，请重新打开核对。', 'The ledger changed. Reopen the entry to review it.'))
const forbidden = () =>
  new Error(tr('当前账号没有此操作权限。', 'Your account cannot perform this action.'))
const offline = () => !siteOnline()
const statusOf = (e: unknown) => (e instanceof Error && 'status' in e ? e.status : undefined)
function accountKey() {
  const user = currentUser()
  return user ? JSON.stringify([user.id, user.memberId, user.role]) : null
}
function version(rev: number) {
  if (!Number.isSafeInteger(rev) || rev < 1)
    throw new Error(tr('账本版本无效，请刷新。', 'Invalid ledger version. Please refresh.'))
  return rev
}

// All shared snapshots, access rights and edit bases live only in this document.
// A fresh sign-in starts a new session, even if revision numbers overlap.
class Session {
  constructor(readonly account: string) {}
  readonly source = 'shared:' + randomId()
  readonly bases = new WeakMap<Ledger, number>()
  editable = new Set<string>()
  rev = -1
  sequence = 0
  reading = 0
  saving = false
  initial?: Promise<void>
}

export class SharedLedger {
  private session?: Session
  private timer?: ReturnType<typeof setInterval>

  constructor(
    private publish: (changes: Partial<StoreState>) => void,
    private snapshot: () => StoreState,
  ) {}

  config(): Config {
    return {
      owner: '',
      repo: '',
      token: '',
      branch: '',
      basePath: '',
      path: '',
      ledger: '',
      me: currentUser()?.memberId ?? '',
    }
  }

  canWrite() {
    const s = this.session
    return !!s && s.account === accountKey() && s.rev >= 0
  }

  canEdit(id: string) {
    return this.canWrite() && (currentUser()?.role === 'owner' || !!this.session?.editable.has(id))
  }

  private clear() {
    this.session = undefined
    clearInterval(this.timer)
    this.timer = undefined
    globalThis.window?.removeEventListener('online', this.poll)
    globalThis.document?.removeEventListener('visibilitychange', this.poll)
    this.publish({
      data: emptyData(),
      rates: {},
      loaded: false,
      lastSync: null,
      requests: 0,
      error: '',
      status: 'idle',
    })
  }

  private active(s: Session) {
    if (this.session !== s) return false
    if (accountKey() === s.account) return true
    this.clear()
    return false
  }

  private require(s = this.session) {
    if (!s || !this.active(s)) throw loginError()
    if (s.rev < 0)
      throw new Error(tr('尚未加载共享账本，请重试。', 'The shared ledger has not loaded. Retry.'))
    return s
  }

  ownerGuard() {
    const s = this.require()
    const check = () => {
      this.require(s)
      if (currentUser()?.role !== 'owner') throw forbidden()
    }
    check()
    return check
  }

  private start() {
    const account = accountKey()
    if (this.session && this.session.account !== account) this.clear()
    if (!account) {
      this.publish({ status: 'error', error: loginError().message })
      return
    }
    if (!this.session) {
      this.session = new Session(account)
      if (globalThis.window) {
        this.timer = setInterval(this.poll, 5000)
        window.addEventListener('online', this.poll)
        globalThis.document?.addEventListener('visibilitychange', this.poll)
      }
    }
    return this.session
  }

  init() {
    const s = this.start()
    if (!s) return Promise.resolve()
    return (s.initial ??= this.refresh().finally(() => {
      if (s.rev < 0) s.initial = undefined
    }))
  }

  private poll = () => {
    const s = this.session
    if (
      !s ||
      !this.active(s) ||
      globalThis.document?.visibilityState === 'hidden' ||
      offline() ||
      s.reading ||
      s.saving
    )
      return
    void this.read(s, true)
  }

  async refresh() {
    const s = this.start()
    if (s) await this.read(s, false)
  }

  // Revisions order snapshots. Request sequence only orders progress/errors:
  // a late read must not hide a newer failure or revert a successful POST.
  private accept(s: Session, response: SharedSnapshot, ticket: number, writeBase?: number) {
    const rev = version(response.rev)
    if (writeBase !== undefined && rev < writeBase) throw stale()
    const changes: Partial<StoreState> = {}
    if (!Array.isArray(response.editable) || !response.editable.every(isSafeId)) throw stale()
    const data = parseLedger(response.data, language())
    if (rev > s.rev) {
      s.bases.set(data, rev)
      s.editable = new Set(response.editable)
      s.rev = rev
      changes.data = data
      // The worker recomputes settlements with this exact table. A failed
      // auxiliary fetch must never change the rate used to confirm a transfer.
      changes.rates = rates.rates
      changes.loaded = true
    }
    if (ticket === s.sequence || writeBase !== undefined) {
      this.publish({ ...changes, status: s.saving ? 'saving' : 'ok', lastSync: Date.now(), error: '' })
    } else if (changes.data) this.publish({ ...changes, lastSync: Date.now() })
  }

  private async read(s: Session, background: boolean) {
    const ticket = ++s.sequence
    s.reading++
    if (!background && !s.saving) this.publish({ status: 'loading', error: '' })
    try {
      if (offline())
        throw new Error(
          tr(
            '当前离线，联网后会自动刷新共享账本。',
            'Offline. The ledger will refresh when you reconnect.',
          ),
        )
      if (background && s.rev >= 0) {
        const { rev, pending } = await api<{ rev: number; pending?: number }>('/rev')
        if (!this.active(s) || ticket !== s.sequence) return
        if (typeof pending === 'number' && pending !== this.snapshot().requests)
          this.publish({ requests: pending })
        if (version(rev) <= s.rev) {
          if (this.snapshot().status === 'error')
            this.publish({ status: 'ok', error: '', lastSync: Date.now() })
          return
        }
      }
      const result = await api<SharedSnapshot>('/ledger')
      if (this.active(s)) this.accept(s, result, ticket)
    } catch (err) {
      if (!this.active(s)) return
      if (statusOf(err) === 401) this.clear()
      else if (ticket === s.sequence && !s.saving)
        this.publish({ status: 'error', error: messageOf(err) })
    } finally {
      s.reading--
    }
  }

  private checkEdit(s: Session, op: Operation, base: Ledger) {
    if (currentUser()?.role === 'owner') return
    if (op.t === 'delPayment' || op.t === 'delBill') {
      if (!s.editable.has(op.id)) throw forbidden()
      return
    }
    if (op.t !== 'putBill' && op.t !== 'putPayment') throw forbidden()
    if (
      op.t === 'putBill'
        ? op.v.kind !== 'meal'
        : op.v.creditAmount !== undefined ||
          Object.keys(op.v).some((key) => key.startsWith('settlement')) ||
          op.v.allocations !== undefined
    )
      throw forbidden()
    const id = op.v.id
    if (
      !s.editable.has(id) &&
      (base.bills.some((b) => b.id === id) || base.payments.some((p) => p.id === id))
    )
      throw forbidden()
  }

  async commit(op: Operation, message: string, base: Ledger) {
    const s = this.require()
    const baseRev = s.bases.get(base)
    if (baseRev === undefined) throw stale()
    this.checkEdit(s, op, base)
    return this.write(s, '/edits', { baseRev, requestId: randomId(), op: structuredClone(op), message })
  }

  async history(limit: number) {
    const s = this.require()
    const count = Number.isFinite(limit) ? Math.max(1, Math.min(40, Math.floor(limit))) : 40
    const rows = await api<HistoryEntry[]>('/history?limit=' + count).finally(() => {
      this.require(s)
    })
    return rows.map((row) => ({ ...row, source: s.source }))
  }

  async undo(item: HistoryEntry) {
    const s = this.require()
    if (currentUser()?.role !== 'owner') throw forbidden()
    if (item.source !== s.source || !item.parent || !/^\d+$/.test(item.sha) || Number(item.sha) <= 1)
      throw stale()
    return this.write(s, '/undo', { rev: version(Number(item.sha)), requestId: randomId() })
  }

  private async write(s: Session, path: '/edits' | '/undo', request: EditRequest | UndoRequest) {
    if (offline())
      throw new Error(
        tr(
          '当前离线，无法保存到共享账本。请联网后重试。',
          'Offline. Cannot save to the shared ledger. Reconnect and retry.',
        ),
      )
    if (s.saving) throw new Error(tr('正在保存，请稍后重试。', 'Saving. Try again in a moment.'))
    s.saving = true
    const writeBase = s.rev
    const ticket = ++s.sequence
    this.publish({ status: 'saving', error: '' })
    try {
      const response = await api<SharedSnapshot>(path, request).catch((err) => {
        // A lost reply can follow a successful save. Reuse the exact same
        // request ID for one immediate retry, never enqueue an offline write.
        const status = statusOf(err)
        this.require(s)
        if (offline() || !(status === 0 || status === 502 || status === 503 || status === 504)) throw err
        return api<SharedSnapshot>(path, request)
      })
      this.require(s)
      s.saving = false
      this.accept(s, response, ticket, writeBase)
      return true
    } catch (err) {
      if (!this.active(s)) throw loginError()
      if (statusOf(err) === 401) {
        this.clear()
        throw loginError()
      }
      const conflict = statusOf(err) === 409
      if (conflict) await this.read(s, false)
      this.require(s)
      s.saving = false
      const error =
        conflict && (!(err instanceof Error) || !('code' in err) || err.code !== 'conflict')
          ? stale()
          : err
      this.publish({ status: 'error', conflict, error: messageOf(error) })
      throw error
    }
  }

  async image(ref: string) {
    const s = this.require()
    if (!isSafeImage(ref) || ref.startsWith('data:'))
      throw new Error(tr('附件路径无效', 'Invalid attachment path'))
    const buffer = await apiMedia('/' + ref)
      .then((response) => response.arrayBuffer())
      .finally(() => {
        this.require(s)
      })
    const bytes = new Uint8Array(buffer)
    const magic = String.fromCharCode(...bytes.subarray(0, 12))
    const type = magic.startsWith('\xff\xd8\xff')
      ? 'jpeg'
      : magic.startsWith('\x89PNG\r\n\x1a\n')
        ? 'png'
        : magic.startsWith('RIFF') && magic.endsWith('WEBP')
          ? 'webp'
          : ''
    if (!type) throw new Error(tr('无法读取图片', 'Invalid image'))
    let binary = ''
    for (let i = 0; i < bytes.length; i += 0x8000)
      binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    return 'data:image/' + type + ';base64,' + btoa(binary)
  }
}
