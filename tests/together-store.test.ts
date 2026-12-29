import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bill, Ledger, Operation } from '../src/types'
import type { EditRequest, LoginInfo, SharedSnapshot } from '../src/together/contract'
import rates from '../data/rates.json'

// Keep the real API adapter in these tests, including its logout and account checks.
vi.mock('../src/together/contract', () => ({ together: true }))
const member: LoginInfo = {
  id: 'account_a',
  memberId: 'a',
  role: 'member',
  name: '阿林',
  email: 'a@example.test',
}
const owner: LoginInfo = {
  id: 'account_b',
  memberId: 'b',
  role: 'owner',
  name: '小梅',
  email: 'b@example.test',
}
const bill = (id: string): Bill => ({
  id,
  title: id,
  kind: 'meal',
  date: '2026-08-12',
  meal: '午餐',
  currency: 'JPY',
  amount: 1680,
  payer: 'a',
  split: { mode: 'equal', members: ['a', 'b'] },
  note: '',
  method: '现金',
})
const add: Operation = { t: 'putBill', v: bill('new') }
const initial: Ledger = {
  version: 1,
  members: [
    { id: 'a', name: '阿林', short: '林' },
    { id: 'b', name: '小梅', short: '梅' },
  ],
  methods: ['现金'],
  bills: [bill('mine'), bill('other')],
  payments: [],
}
const snapshot = (rev = 1, title = '共享账本'): SharedSnapshot => ({
  rev,
  editable: ['mine'],
  data: { ...initial, bills: [{ ...initial.bills[0], title }, initial.bills[1]] },
})
const revision = {
  sha: '7',
  parent: '6',
  author: '阿林',
  date: '2026-08-12T00:00:00Z',
  message: '记了一笔',
}
const photo = Buffer.from([255, 216, 255, 219, 0, 1])
const jpeg = 'data:image/jpeg;base64,' + photo.toString('base64')
const json = (value: unknown, status = 200) => Response.json(value, { status })
type Call = { path: string; body?: EditRequest; options: RequestInit }
class Service {
  current = snapshot()
  calls: Call[] = []
  intercept?: (call: Call) => Response | Promise<Response> | undefined
  get posted() {
    return this.calls.filter((c) => c.body !== undefined)
  }
  get routes() {
    return this.calls.map((c) => c.path)
  }
  fetch = vi.fn(async (url: string, options: RequestInit = {}) => {
    const call = {
      path: url,
      body: options.body ? JSON.parse(String(options.body)) : undefined,
      options,
    }
    this.calls.push(call)
    const custom = this.intercept?.(call)
    if (custom) return custom
    if (url === '/api/ledger') return json(this.current)
    if (url === '/api/rev') return json({ rev: this.current.rev })
    if (url === '/api/edits') {
      const payload: EditRequest = call.body
      const data = store.applyOp(this.current.data, payload.op)
      this.current = { data, editable: ['mine', 'new'], rev: this.current.rev + 1 }
      return json(this.current)
    }
    if (url.startsWith('/api/history?limit=')) return json([revision])
    if (url === '/api/undo') return json((this.current = snapshot(this.current.rev + 1, '撤销后')))
    if (url.startsWith('/api/media/'))
      return new Response(photo, { headers: { 'Content-Type': 'image/jpeg' } })
    throw new Error('Unexpected URL ' + url)
  })
}
const fail = (status: number) => json({ message: '未能请求 ' + status }, status)
function deferred() {
  let finish!: (r: Response) => void
  const pending = new Promise<Response>((resolve) => {
    finish = resolve
  })
  return { pending, finish }
}
const settle = () => new Promise<void>((done) => setImmediate(done))
let store: typeof import('../src/store')
let auth: typeof import('../src/together/api')
let service: Service
let network: { onLine: boolean }
let tab: EventTarget & { visibilityState: string }
let local: Map<string, string>

beforeEach(async () => {
  vi.resetModules()
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  tab = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  network = { onLine: true }
  local = new Map([
    ['fz.config', JSON.stringify({ owner: 'old', repo: 'private', token: 'local-only', me: 'b' })],
  ])
  service = new Service()
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('document', tab)
  vi.stubGlobal('navigator', network)
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => local.get(key) ?? null,
    setItem: (key: string, value: string) => local.set(key, value),
    removeItem: (key: string) => local.delete(key),
  })
  vi.stubGlobal('fetch', service.fetch)
  store = await import('../src/store')
  auth = await import('../src/together/api')
  auth.setUser(member)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('shared ledger sessions', () => {
  it('lets a successful API response override a false network hint until the next disconnect', async () => {
    network.onLine = false
    expect(auth.siteOnline()).toBe(false)
    service.intercept = (call) =>
      call.path === '/api/session' ? json({ signedIn: true, account: member }) : undefined
    await auth.api('/session', {})
    expect(service.calls[0].options).toMatchObject({
      referrerPolicy: 'strict-origin',
      mode: 'same-origin',
      redirect: 'error',
    })
    expect(auth.siteOnline()).toBe(true)
    await store.init()
    expect(store.getSnapshot().loaded).toBe(true)
    window.dispatchEvent(new Event('offline'))
    expect(auth.siteOnline()).toBe(false)
    await expect(store.commit({ t: 'putBill', v: bill('fresh') }, 'test')).rejects.toThrow(/离线/)
    expect(service.routes).toEqual(['/api/session', '/api/ledger'])
  })
  it('isolates shared data from local books, credentials and the legacy queue', async () => {
    expect(store.canWrite()).toBe(false)
    const old = new Map(local)
    await Promise.all([store.init(), store.init()])
    const view = store.getSnapshot()
    expect(store.getSnapshot()).toBe(view)
    expect(view).toMatchObject({
      mode: 'shared',
      status: 'ok',
      loaded: true,
      ledger: '',
      ledgers: [],
      pending: 0,
      rates: rates.rates,
    })
    expect(view.data).toEqual(service.current.data)
    expect(store.getConfig()).toMatchObject({ token: '', owner: '', repo: '', me: 'a' })
    expect(store.canWrite()).toBe(true)
    expect(store.watchTabs(vi.fn())).toBeUndefined()
    expect((await store.testConnection()).ok).toBe(false)
    await expect(store.saveConfig({ me: 'b' })).rejects.toThrow()
    await expect(store.createLedger('无效')).rejects.toThrow()
    await expect(store.switchLedger('test')).rejects.toThrow()
    expect(service.routes).toEqual(['/api/ledger'])
    expect(service.calls[0].options).toMatchObject({
      credentials: 'same-origin',
      cache: 'no-store',
      method: 'GET',
    })
    expect(new Headers(service.calls[0].options.headers).get('X-Onigiri-Account')).toBe(member.id)
    await store.commit(add, '午餐')
    expect(local).toEqual(old)
    expect(await indexedDB.databases()).toEqual([])
  })

  it('never falls back to a bundled account after load failure and supports manual retry', async () => {
    service.intercept = () => fail(503)
    await store.init()
    expect(store.getSnapshot()).toMatchObject({ status: 'error', loaded: false, data: { bills: [] } })
    expect(store.canWrite()).toBe(false)
    await expect(store.commit(add, '初始失败')).rejects.toThrow()
    service.intercept = undefined
    await store.refresh()
    expect(store.getSnapshot()).toMatchObject({ status: 'ok', loaded: true, data: service.current.data })
    expect(service.fetch.mock.calls.map(([path]) => path)).not.toContain('./data/ledger.json')
  })

  it('hides the old snapshot immediately after a login or binding change, even before reinitialization', async () => {
    auth.setUser(owner)
    await store.init()
    expect(store.canEdit('other')).toBe(true)
    auth.setUser({ ...owner, role: 'member', memberId: 'a' })
    expect(store.canWrite()).toBe(false)
    expect(store.getSnapshot()).toMatchObject({ loaded: false, data: { bills: [] } })
    expect(store.getConfig().me).toBe('a')
    await store.init()
    expect(store.canWrite()).toBe(true)
    expect(store.canEdit('other')).toBe(false)
    auth.setUser(null)
    expect(store.getSnapshot().data.members).toEqual([])
    expect(store.getSnapshot()).toBe(store.getSnapshot())
  })

  it.each(['history', 'media'])('drops private data on a rejected %s request', async (kind) => {
    await store.init()
    service.intercept = () => fail(401)
    const request = kind === 'media' ? store.loadMedia('media/qr/photo.jpg') : store.history()
    await expect(request).rejects.toThrow()
    expect(store.getSnapshot()).toMatchObject({ loaded: false, data: { bills: [] } })
    const count = service.calls.length
    await vi.advanceTimersByTimeAsync(15000)
    expect(service.calls).toHaveLength(count)
  })

  it('polls one revision at a time, skipping hidden and offline tabs, and refreshes on return', async () => {
    await store.init()
    const old = store.getSnapshot().data
    const blocked = deferred()
    service.intercept = () => blocked.pending
    await vi.advanceTimersByTimeAsync(20000)
    expect(service.routes).toEqual(['/api/ledger', '/api/rev'])
    blocked.finish(json({ rev: 1 }))
    await settle()
    expect(store.getSnapshot().data).toBe(old)
    service.intercept = undefined
    tab.visibilityState = 'hidden'
    service.current = snapshot(2, '换了店')
    await vi.advanceTimersByTimeAsync(15000)
    expect(service.calls).toHaveLength(2)
    tab.visibilityState = 'visible'
    tab.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(store.getSnapshot().data.bills[0].title).toBe('换了店')
    network.onLine = false
    await vi.advanceTimersByTimeAsync(20000)
    expect(service.calls).toHaveLength(4)
    service.current = snapshot(3, '已还款')
    network.onLine = true
    window.dispatchEvent(new Event('online'))
    await settle()
    expect(store.getSnapshot().data.bills[0].title).toBe('已还款')
    expect(service.routes.slice(-2)).toEqual(['/api/rev', '/api/ledger'])
  })

  it('clears session data, stops polling and triggers sign-out when a user loses access', async () => {
    const logout = vi.fn()
    auth.onSignedOut(logout)
    await store.init()
    service.intercept = () => fail(401)
    await vi.advanceTimersByTimeAsync(15000)
    expect(logout).toHaveBeenCalledOnce()
    expect(store.getSnapshot()).toMatchObject({ loaded: false, data: { bills: [] } })
    expect(store.canWrite()).toBe(false)
    expect(service.routes).toEqual(['/api/ledger', '/api/rev'])
    expect(store.getConfig().me).toBe('')
  })

  it('rejects cross-account late writes, stale forms and history selections', async () => {
    auth.setUser(owner)
    await store.init()
    const opened = store.getSnapshot().data
    const [row] = await store.history()
    const delayed = deferred()
    service.intercept = (c) => (c.path === '/api/edits' ? delayed.pending : undefined)
    const write = store.commit(add, '旧账号')
    auth.setUser({ ...owner, id: 'another' })
    service.current = snapshot(1, '另一账号')
    await store.init()
    delayed.finish(json(snapshot(8, '不要展示')))
    await expect(write).rejects.toThrow()
    await expect(store.commit(add, '过期表单', opened)).rejects.toThrow()
    await expect(store.undo(row)).rejects.toThrow()
    expect(store.getSnapshot()).toMatchObject({ status: 'ok', data: service.current.data })
    expect(service.posted).toHaveLength(1)
  })
})

describe('shared edits', () => {
  it('keeps each form’s original base even when a poll has delivered a newer version', async () => {
    await store.init()
    const original = store.getSnapshot().data
    service.current = snapshot(2)
    await vi.advanceTimersByTimeAsync(5000)
    const v = { ...original.bills[0], title: '新标题' }
    expect(await store.commit({ t: 'putBill', v }, '改店名', original)).toBe(true)
    expect(service.posted[0].body).toEqual({
      op: { t: 'putBill', v },
      message: '改店名',
      baseRev: 1,
      requestId: expect.stringMatching(/^[a-f0-9]{24}$/),
    })
    expect(store.getSnapshot().data.bills[0].title).toBe('新标题')
    await expect(store.commit(add, '克隆的旧表单', structuredClone(original))).rejects.toThrow()
  })

  it('refreshes after a 409 without overwriting remote changes or pretending a save is queued', async () => {
    await store.init()
    service.current = snapshot(2, '别人改过')
    service.intercept = (c) => (c.body ? fail(409) : undefined)
    await expect(store.commit({ t: 'delBill', id: 'mine' }, '删除')).rejects.toThrow(/重新打开/)
    expect(store.getSnapshot()).toMatchObject({
      pending: 0,
      conflict: true,
      status: 'error',
      data: service.current.data,
    })
    expect(service.routes).toEqual(['/api/ledger', '/api/edits', '/api/ledger'])
    await store.refresh()
    expect(store.getSnapshot()).toMatchObject({ status: 'ok', conflict: false })
  })

  it('keeps an actionable conflict reason when the backend rejects a bound member removal', async () => {
    auth.setUser(owner)
    await store.init()
    service.intercept = (c) =>
      c.body ? json({ message: '成员有账号绑定', code: 'conflict' }, 409) : undefined
    await expect(store.commit({ t: 'delMember', id: 'a' }, '移除成员')).rejects.toThrow('成员有账号绑定')
    expect(store.getSnapshot().data).toEqual(service.current.data)
  })

  it('never treats a malformed or regressed POST response as a successful save', async () => {
    service.current = snapshot(2)
    await store.init()
    for (const response of [snapshot(1), { rev: 2 }, { rev: 3, editable: [], data: null }]) {
      service.intercept = () => json(response)
      await expect(store.commit(add, '写入未确认')).rejects.toThrow()
      expect(store.getSnapshot()).toMatchObject({
        status: 'error',
        pending: 0,
        data: service.current.data,
      })
    }
  })

  it('never overwrites newer data with a late response or a late read error', async () => {
    await store.init()
    for (const old of [json(snapshot(1, '旧数据')), fail(503)]) {
      const reply = deferred()
      service.intercept = () => reply.pending
      const read = store.refresh()
      service.intercept = undefined
      service.current = snapshot(service.current.rev + 1, '较新版本')
      await store.refresh()
      const current = store.getSnapshot()
      reply.finish(old)
      await read
      expect(store.getSnapshot()).toBe(current)
    }
    const reply = deferred()
    service.intercept = (c) => (c.body ? reply.pending : undefined)
    const written = store.commit(add, '新增')
    await expect(store.commit(add, '误触')).rejects.toThrow(/保存/)
    service.current = snapshot(5, '已更新')
    await store.refresh()
    reply.finish(json(snapshot(4, '更早的写入响应')))
    expect(await written).toBe(true)
    expect(store.getSnapshot()).toMatchObject({ status: 'ok', data: service.current.data })
  })

  it('retries a lost POST with the same idempotency key and never fabricates an acknowledgment', async () => {
    await store.init()
    service.intercept = (c) =>
      c.body && service.posted.length === 1 ? Promise.reject(new TypeError()) : undefined
    await store.commit(add, '午餐')
    expect(service.posted).toHaveLength(2)
    expect(service.posted[0].body).toEqual(service.posted[1].body)
    const previous = store.getSnapshot().data
    service.intercept = () => fail(503)
    await expect(store.commit({ t: 'delBill', id: 'mine' }, '未确认')).rejects.toThrow(/503/)
    expect(store.getSnapshot().data).toBe(previous)
    expect(store.getSnapshot().pending).toBe(0)
    expect(service.posted[2].body?.requestId).not.toBe(service.posted[1].body?.requestId)
    expect(service.posted[2].body).toEqual(service.posted[3].body)
  })

  it('rejects invalid ledger versions without poisoning the last valid data', async () => {
    await store.init()
    const current = store.getSnapshot().data
    service.intercept = () =>
      json({ rev: 2, editable: ['other'], data: { version: 1, members: [], bills: [{}] } })
    await store.refresh()
    expect(store.getSnapshot().status).toBe('error')
    expect(store.getSnapshot().data).toBe(current)
    expect(store.canEdit('other')).toBe(false)
    service.current = snapshot(2, '重新加载')
    service.intercept = undefined
    await store.refresh()
    expect(store.getSnapshot().data).toEqual(service.current.data)
  })

  it('keeps offline drafts scoped to the login and member, never syncing them on reconnect', async () => {
    const { initialForm, draftKey, loadDraft, updateDraft } = await import('../src/editor/form')
    local.set(
      'fz.draft',
      JSON.stringify({
        at: Date.now(),
        f: { title: '个人记录', split: { mode: 'equal', members: ['a'] } },
      }),
    )
    network.onLine = false
    await store.init()
    expect(service.calls).toHaveLength(0)
    network.onLine = true
    window.dispatchEvent(new Event('online'))
    await settle()
    const key = draftKey()
    const defaults = initialForm(
      initial,
      'a',
      {
        homeCur: 'JPY',
        lastCur: 'JPY',
        balScope: 'all',
        balAlgo: 'pair',
        balMode: 'split',
        statsMode: 'split',
        showNext: 'on',
      },
      { kind: 'editor' },
    )
    expect(await loadDraft(key, defaults)).toBeNull()
    const form = { ...defaults, title: '下班后', amount: '1870', photos: [jpeg] }
    network.onLine = false
    expect(store.canWrite()).toBe(true)
    await updateDraft(key, form, 'new')
    await expect(store.commit(add, '离线提交')).rejects.toThrow(/离线.*无法保存/)
    expect(await loadDraft(key, defaults)).toEqual(form)
    auth.setUser({ ...member, id: 'other-user' })
    expect(draftKey()).not.toBe(key)
    expect(await loadDraft(key, defaults)).toBeNull()
    expect(await loadDraft(draftKey(), defaults)).toBeNull()
    await expect(updateDraft(key)).rejects.toThrow()
    auth.setUser({ ...member, memberId: 'b' })
    expect(draftKey()).not.toBe(key)
    auth.setUser(member)
    expect(await loadDraft(key, defaults)).toEqual(form)
    network.onLine = true
    window.dispatchEvent(new Event('online'))
    await settle()
    expect(service.posted).toHaveLength(0)
    expect(local.has('fz.draft')).toBe(true)
  })
})

describe('history, permissions and private media', () => {
  it('enforces member permissions without blocking their new entries or historical summaries', async () => {
    await store.init()
    expect(store.canEdit('mine')).toBe(true)
    expect(store.canEdit('other')).toBe(false)
    const [row] = await store.history()
    expect(row.sha).toBe('7')
    await expect(store.undo(row)).rejects.toThrow(/权限/)
    await expect(store.exportLedger()).rejects.toThrow(/权限/)
    const denied: Operation[] = [
      { t: 'putBill', v: bill('other') },
      { t: 'delBill', id: 'other' },
      { t: 'batch', ops: [add] },
      { t: 'replaceAll', v: initial },
      { t: 'setMethods', v: [] },
      { t: 'putMember', v: initial.members[0] },
    ]
    for (const op of denied) await expect(store.commit(op, '越权')).rejects.toThrow(/权限/)
    expect(service.posted).toHaveLength(0)
    expect(await store.commit(add, '我的新消费')).toBe(true)
    expect(store.canEdit('new')).toBe(true)
  })

  it('uses the numeric revision when an owner undoes a change and allows full restore', async () => {
    auth.setUser(owner)
    service.current = snapshot(7)
    await store.init()
    expect(store.canEdit('other')).toBe(true)
    const [row] = await store.history(99)
    expect(service.routes.at(-1)).toBe('/api/history?limit=40')
    expect(await store.undo(row)).toBe(true)
    expect(service.posted[0]).toMatchObject({
      path: '/api/undo',
      body: { rev: 7, requestId: expect.any(String) },
    })
    expect(store.getSnapshot().data.bills[0].title).toBe('撤销后')
    expect(await store.commit({ t: 'replaceAll', v: initial }, '恢复')).toBe(true)
    expect(service.posted[1].body?.baseRev).toBe(8)
    expect(store.getSnapshot().data).toEqual(initial)
  })

  it('stages photos in edits and only downloads same-origin files, without a persistent media cache', async () => {
    auth.setUser(owner)
    const ref = 'media/receipts/first.jpg'
    service.current.data.bills[0].photos = [ref]
    await store.init()
    expect(store.mediaUrl(ref)).toBe('/api/' + ref)
    expect(store.mediaUrl('media/../private')).toBe('')
    expect(await store.putMedia(jpeg, 'receipts')).toBe(jpeg)
    expect(service.routes).toEqual(['/api/ledger'])
    const v = { ...bill('new'), photos: [jpeg] }
    await store.commit({ t: 'putBill', v }, '小票')
    expect(service.posted[0].body?.op).toEqual({ t: 'putBill', v })
    expect(await store.loadMedia(ref)).toBe(jpeg)
    expect((await store.exportLedger()).bills[0].photos).toEqual([jpeg])
    expect(store.getSnapshot().data.bills[0].photos).toEqual([ref])
    expect(service.routes.filter((x) => x === '/api/' + ref)).toHaveLength(2)
    expect(await indexedDB.databases()).toEqual([])
    service.intercept = () => new Response('<html></html>')
    await expect(store.exportLedger()).rejects.toThrow(/附件读取失败/)
  })
})
