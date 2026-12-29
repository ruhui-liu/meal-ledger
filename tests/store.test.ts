import { IDBFactory } from 'fake-indexeddb'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bill, Ledger, Member } from '../src/types'
import { planSettlement, settlementPayments } from '../src/settlement'
import original from '../data/ledger.json'
import rates from '../data/rates.json'

const a = { id: 'a', name: '甲', short: 'A' }
const b = { id: 'b', name: '乙', short: 'B' }
const first: Bill = {
  id: 'first',
  kind: 'meal',
  date: '2026-08-12',
  meal: '午餐',
  title: '咖喱屋',
  amount: 2250,
  currency: 'JPY',
  payer: 'a',
  method: '现金',
  split: { mode: 'equal', members: ['a', 'b'] },
  note: '晴',
}
const bill = (id: string): Bill => ({ ...first, id, title: id })
const seed: Ledger = {
  version: 1,
  members: [a, b],
  methods: ['现金', 'PayPay'],
  bills: [first],
  payments: [],
}
const picture = 'data:image/jpeg;base64,' + btoa('\xff\xd8\xff' + 'a photo')
const remote = { owner: 'example', repo: 'meal-ledger', branch: 'main', token: 'fake-local-only' }
const settlement = (data: Ledger) => {
  const plan = planSettlement(data, { kind: 'all', mode: 'split', simplified: true })
  const rows = settlementPayments(data, plan, { date: '2026-12-31' })
  return { t: 'batch' as const, ops: rows.map((v) => ({ t: 'putPayment' as const, v })) }
}
const main = 'data/ledger.json'
const json = (data: unknown, status = 200) => Response.json(data, { status })
const encode = (data: unknown) => Buffer.from(JSON.stringify(data)).toString('base64')
const decode = (b64: string) => JSON.parse(Buffer.from(b64, 'base64').toString('utf8'))

class BrowserStorage {
  map = new Map<string, string>()
  quota = Infinity
  getItem(key: string) {
    return this.map.get(key) ?? null
  }
  setItem(key: string, value: string) {
    if (value.length > this.quota) throw new DOMException('quota', 'QuotaExceededError')
    this.map.set(key, value)
  }
  set(key: string, value: unknown) {
    this.setItem(key, JSON.stringify(value))
  }
}

type Body = { content: string; sha?: string; message: string; branch: string }
type Request = { path: string; token?: string; url: string; body?: Body }
type File = { sha: string; data: unknown }

// No test can reach a real API. This stub checks SHA preconditions, handles
// retryable races and can delay or drop the response after accepting a PUT.
class Repository {
  files = new Map<string, File>()
  media = new Map<string, string>()
  commits = new Map<string, unknown>()
  requests: Request[] = []
  local: unknown = seed
  offline = false
  failRead?: number
  sequence = 0
  beforePut?: (path: string, body: Body) => Promise<Response | undefined>
  afterPut?: (path: string) => void
  tree: { path: string; content?: string; sha?: string }[] = []
  blobs = new Map<string, string>()
  refs: { force: boolean; sha: string }[] = []
  beforeRef?: () => Response | undefined
  afterRef?: () => void

  constructor() {
    this.set(main, seed)
    this.set('data/rates.json', rates)
  }

  get data() {
    return this.files.get(main)?.data as Ledger
  }
  get writes() {
    return this.requests.filter((req) => !!req.body)
  }
  get saves() {
    return this.writes.filter((req) => req.path === main)
  }
  set(path: string, data: unknown) {
    const sha = 'sha' + ++this.sequence
    this.files.set(path, { sha, data: structuredClone(data) })
    this.commits.set(sha, data)
  }

  fetch = vi.fn(async (url: string, init?: RequestInit): Promise<Response> => {
    const parsed = new URL(url, 'https://local.invalid/')
    const path = decodeURIComponent(parsed.pathname.split('/contents/').at(-1)!)
    const headers = new Headers(init?.headers)
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Body) : undefined
    this.requests.push({ path, url, token: headers.get('Authorization') ?? undefined, body })
    if (this.offline) throw new TypeError('offline')
    if (url === './data/ledger.json') return json(this.local)
    if (url === './data/rates.json') return json(rates)
    if (url.startsWith('./data/media/')) {
      const bytes = this.media.get(url.slice(2))
      return bytes ? new Response(Buffer.from(bytes, 'base64')) : new Response('<html>fallback</html>')
    }
    if (parsed.hostname === 'raw.githubusercontent.com') return json(this.local)
    if (parsed.hostname !== 'api.github.com') return json(null, 404)
    if (url.includes('/git/ref/heads/')) return json({ object: { sha: 'head' + this.sequence } })
    if (url.includes('/git/commits/')) return json({ tree: { sha: 'base' + this.sequence } })
    if (url.endsWith('/git/blobs') && init?.method === 'POST') {
      const content = JSON.parse(String(init.body)).content
      const sha = [...this.blobs].find(([, bytes]) => bytes === content)?.[0] ?? 'blob' + this.blobs.size
      this.blobs.set(sha, content)
      return json({ sha })
    }
    if (url.endsWith('/git/trees') && init?.method === 'POST') {
      this.tree = JSON.parse(String(init.body)).tree
      return json({ sha: 'tree' + this.sequence })
    }
    if (url.endsWith('/git/commits') && init?.method === 'POST')
      return json({ sha: 'commit' + this.sequence })
    if (url.includes('/git/refs/heads/') && init?.method === 'PATCH') {
      this.refs.push(JSON.parse(String(init.body)))
      const stop = this.beforeRef?.()
      if (stop) return stop
      for (const file of this.tree) {
        if (file.sha) this.media.set(file.path, this.blobs.get(file.sha)!)
        else this.set(file.path, JSON.parse(file.content!))
      }
      this.afterRef?.()
      return json({ object: { sha: 'head' + this.sequence } })
    }
    if (url.includes('/commits?')) {
      return json([
        {
          sha: 'sha3',
          parents: [{ sha: 'sha1' }],
          commit: {
            message: 'test\nbody',
            author: { name: 'author', date: '2026-05-26T09:00:00Z' },
          },
        },
      ])
    }
    if (!url.includes('/contents/')) return json({ private: true, permissions: { push: true } })
    if (this.failRead && !body) return json(null, this.failRead)
    const file = this.files.get(path)
    if (body) {
      const early = await this.beforePut?.(path, body)
      if (early) return early
      const current = this.files.get(path)
      if (current?.sha !== body.sha) return json({}, 409)
      this.set(path, decode(body.content))
      this.afterPut?.(path)
      return json({ content: { sha: this.files.get(path)?.sha } })
    }
    if (headers.get('Accept')?.includes('raw')) {
      const raw = this.media.get(path)
      return raw ? new Response(Buffer.from(raw, 'base64')) : json(null, 404)
    }
    const at = this.commits.get(parsed.searchParams.get('ref') ?? '')
    return file ? json({ sha: file.sha, content: encode(at ?? file.data) }) : json({}, 404)
  })
}

let ls: BrowserStorage
let server: Repository
let browser: EventTarget
let online: { onLine: boolean }

beforeEach(() => {
  ls = new BrowserStorage()
  server = new Repository()
  browser = new EventTarget()
  online = { onLine: true }
  vi.stubGlobal('window', browser)
  vi.stubGlobal('navigator', online)
  vi.stubGlobal('localStorage', ls)
  vi.stubGlobal('location', { hostname: 'localhost', pathname: '/' })
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('fetch', server.fetch)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

async function open() {
  vi.resetModules()
  const store = await import('../src/store')
  await store.init()
  return store
}

async function openGit() {
  ls.set('fz.config', remote)
  const store = await open()
  expect(store.getSnapshot()).toMatchObject({ status: 'ok', pending: 0, mode: 'github' })
  return store
}

describe('本地账本、迁移与历史', () => {
  it('exports all historical receipt and QR files inline without changing the v1 shape or stored references', async () => {
    server.local = original
    const store = await open()
    const expected = structuredClone(store.getSnapshot().data)
    const embedded = (ref: string) => {
      if (ref.startsWith('data:')) return ref
      const bytes = readFileSync(new URL('../data/' + ref, import.meta.url)).toString('base64')
      server.media.set('data/' + ref, bytes)
      const mime = ref.endsWith('.png') ? 'png' : ref.endsWith('.webp') ? 'webp' : 'jpeg'
      return 'data:image/' + mime + ';base64,' + bytes
    }
    for (const member of expected.members) {
      if (member.qr) for (const key of Object.keys(member.qr)) member.qr[key] = embedded(member.qr[key])
    }
    for (const row of expected.bills) if (row.photos) row.photos = row.photos.map(embedded)
    const portable = await store.exportLedger()
    expect(portable).toEqual(expected)
    expect(server.requests.filter((row) => row.url.startsWith('./data/media/'))).toHaveLength(
      server.media.size,
    )
    expect(store.getSnapshot().data).toEqual(original)
    const id = await store.createLedger('恢复备份', { copyMembers: false })
    await store.switchLedger(id)
    server.offline = true
    await store.commit({ t: 'replaceAll', v: JSON.parse(JSON.stringify(portable)) }, '导入')
    const recovered = await store.exportLedger()
    expect({ ...recovered, updatedAt: expected.updatedAt }).toEqual(expected)
  })

  it('rejects incomplete backups when a missing image returns an HTML fallback with HTTP 200', async () => {
    server.local = { ...seed, bills: [{ ...first, photos: ['media/receipts/missing.jpg'] }] }
    const store = await open()
    await expect(store.exportLedger()).rejects.toThrow('missing.jpg')
    expect(store.getSnapshot().data).toEqual(server.local)
    expect(server.writes).toHaveLength(0)
  })

  it('does not seed a new writable copy over unreadable legacy records', async () => {
    ls.setItem('fz.local', '{bad json')
    const store = await open()
    expect(store.getSnapshot().status).toBe('error')
    expect(store.canWrite()).toBe(false)
    expect(ls.getItem('fz.local')).toBe('{bad json')
    await expect(store.commit({ t: 'putBill', v: bill('new') }, '新账')).rejects.toThrow()
  })

  it('loads the original ledger byte-for-byte in value and publishes stable React snapshots', async () => {
    server.local = original
    const store = await open()
    const current = store.getSnapshot()
    expect(current.status).toBe('ok')
    expect(current.data).toEqual(original)
    expect(current.rates).toEqual(rates.rates)
    expect(store.getSnapshot()).toBe(current)
    const listener = vi.fn()
    const unsubscribe = store.subscribe(listener)
    await store.init()
    expect(listener).not.toHaveBeenCalled()
    await store.saveConfig({ me: 'rh' })
    expect(store.getSnapshot()).not.toBe(current)
    expect(listener).toHaveBeenCalledOnce()
    unsubscribe()
    await store.saveConfig({ me: 'zq' })
    expect(listener).toHaveBeenCalledOnce()
    expect(server.writes).toHaveLength(0)
  })

  it('migrates v1 main and secondary books, local edits, photos, preferences and rates once', async () => {
    ls.set('fz.local', { ...seed, bills: [] })
    ls.set('fz.local:trip', { ...seed, bills: [bill('trip')] })
    ls.set('fz.local.ledgers', [{ id: 'trip', name: '旅行' }])
    ls.set('fz.ledger', 'trip')
    ls.set('fz.pending:trip', [{ op: { t: 'putBill', v: bill('queued') }, msg: '离线' }])
    ls.set('fz.unionpay', { '2026-11-08': 0.045 })
    ls.set('fz.config', { me: 'a' })
    server.offline = true
    const store = await open()
    expect(store.ledgerName()).toBe('旅行')
    expect(store.getConfig()).toMatchObject({ me: 'a', path: 'data/ledgers/trip.json' })
    expect(store.getSnapshot().data.bills.map((row) => row.id)).toEqual(['trip', 'queued'])
    expect(store.getSnapshot().rates).toEqual({ '2026-11-08': 0.045 })
    await store.commit({ t: 'delBill', id: 'queued' }, '删除')
    const ref = await store.putMedia(picture, 'receipts')
    await store.commit({ t: 'putBill', v: { ...bill('photo'), photos: [ref] } }, '小票')
    await store.switchLedger('')
    expect(store.getSnapshot().data.bills).toEqual([])
    await store.switchLedger('trip')
    const reboot = await open()
    expect(reboot.getSnapshot().data.bills.map((row) => row.id)).toEqual(['trip', 'photo'])
    expect(reboot.getSnapshot().data.bills[1].photos).toEqual([picture])
    expect(reboot.getSnapshot().pending).toBe(0)
  })

  it('merges independent windows and rejects stale edits and deletes to the same record', async () => {
    const one = await open(),
      two = await open(),
      three = await open()
    const edited = { ...first, title: '已改名' }
    await one.commit({ t: 'putBill', v: edited }, '改名')
    await expect(two.commit({ t: 'delBill', id: 'first' }, '过期删除')).rejects.toThrow('其他修改')
    await expect(three.commit({ t: 'putBill', v: { ...first, amount: 1 } }, '过期编辑')).rejects.toThrow(
      '其他修改',
    )
    await two.commit({ t: 'putBill', v: bill('second') }, '新记一笔')
    expect(two.getSnapshot().data.bills).toEqual([edited, bill('second')])
    await one.refresh()
    await one.commit({ t: 'delBill', id: 'first' }, '删除')
    await expect(
      two.commit({ t: 'putBill', v: { ...edited, note: 'old' } }, '过期编辑'),
    ).rejects.toThrow('其他修改')
    expect((await open()).getSnapshot().data.bills).toEqual([bill('second')])
  })

  it('checks a form snapshot after refresh and rejects a stale settlement or a form from another ledger', async () => {
    const store = await open()
    const expected = store.getSnapshot().data
    const payment = settlement(expected)
    await store.commit({ t: 'putBill', v: { ...first, amount: 500 } }, '改金额')
    await expect(store.commit(payment, '旧的结清清单', expected)).rejects.toThrow('重新结清')
    await expect(store.commit({ t: 'delBill', id: first.id }, '旧表单', expected)).rejects.toThrow(
      '其他修改',
    )
    const ledger = await store.createLedger('旅途')
    await store.switchLedger(ledger)
    await expect(store.commit({ t: 'putBill', v: first }, '错账本', expected)).rejects.toThrow('已切换')
    expect(store.getSnapshot().data.bills).toHaveLength(0)
  })

  it('accepts a new member added by an open editor after its snapshot was captured', async () => {
    const store = await open()
    const expected = store.getSnapshot().data
    await store.commit({ t: 'putMember', v: { id: 'friend', name: '朋友', short: 'F' } }, '添加朋友')
    const changed = { ...first, split: { ...first.split, members: ['a', 'b', 'friend'] } }
    await store.commit({ t: 'putBill', v: changed }, '增加参与人', expected)
    expect(store.getSnapshot().data.bills[0]).toEqual(changed)
    expect(store.getSnapshot().data.members.at(-1)?.id).toBe('friend')
  })

  it('keeps sibling local deployments separate and treats index.html as the same deployment', async () => {
    vi.stubGlobal('location', { hostname: 'localhost', pathname: '/one/' })
    const store = await open()
    await store.commit({ t: 'putBill', v: bill('local') }, '本地')
    vi.stubGlobal('location', { hostname: 'localhost', pathname: '/two/' })
    expect((await open()).getSnapshot().data.bills).toEqual([first])
    vi.stubGlobal('location', { hostname: 'localhost', pathname: '/one/index.html' })
    expect((await open()).getSnapshot().data.bills).toEqual([first, bill('local')])
  })

  it('persists ordered history and undoes just one change without clobbering later work', async () => {
    const store = await open()
    await store.commit(
      {
        t: 'batch',
        ops: [
          { t: 'putBill', v: bill('second') },
          { t: 'putBill', v: bill('third') },
        ],
      },
      '添加两笔',
    )
    await store.commit({ t: 'delBill', id: 'second' }, '删除第二笔')
    await store.commit({ t: 'putBill', v: { ...first, note: '后来修改' } }, '更新第一笔')
    const next = await open()
    const [, deletion] = await next.history()
    expect(deletion.message).toBe('删除第二笔')
    expect((await next.ledgerAt(deletion.parent!)).bills).toEqual([first, bill('second'), bill('third')])
    await next.undo(deletion)
    expect(next.getSnapshot().data.bills).toEqual([
      { ...first, note: '后来修改' },
      bill('second'),
      bill('third'),
    ])
    await expect(next.undo(deletion)).rejects.toThrow('无可撤销')
    const last = (await next.history())[0]
    await next.commit({ t: 'putBill', v: { ...bill('second'), amount: 1300 } }, '改金额')
    await expect(next.undo(last)).rejects.toThrow('其他修改')
    expect(next.getSnapshot().data.bills[1].amount).toBe(1300)
  })

  it('keeps 40 undoable revisions, removes old versions and restores complete imports', async () => {
    const store = await open()
    for (let i = 0; i < 43; i++) {
      await store.commit({ t: 'putBill', v: { ...first, note: String(i) } }, '编辑 ' + i)
    }
    const entries = await store.history(100)
    expect(entries).toHaveLength(40)
    expect((await store.ledgerAt(entries.at(-1)!.parent!)).bills[0].note).toBe('2')
    const before = store.getSnapshot().data
    await store.commit({ t: 'replaceAll', v: store.emptyData() }, '恢复空备份')
    await store.undo((await store.history())[0])
    const restored = store.getSnapshot().data
    expect({ ...restored, updatedAt: before.updatedAt }).toEqual(before)
  })

  it('keeps books isolated through creation, rename, archive, stale switch and undo', async () => {
    const store = await open()
    await store.commit({ t: 'putBill', v: bill('second') }, '主账本')
    const [history] = await store.history()
    const id = await store.createLedger('旅行')
    const switching = store.switchLedger(id)
    const staleSave = store.commit({ t: 'putBill', v: bill('stale') }, '过期')
    await switching
    await expect(staleSave).rejects.toThrow('已切换')
    expect(store.getSnapshot().data).toMatchObject({
      members: seed.members,
      methods: seed.methods,
      bills: [],
    })
    await expect(store.undo(history)).rejects.toThrow('已切换')
    await store.renameLedger(id, '旅行 2')
    await store.hideLedger(id, true)
    await store.switchLedger('')
    expect(store.getSnapshot().data.bills).toEqual([first, bill('second')])
    expect(store.getSnapshot().ledgers).toContainEqual(
      expect.objectContaining({ id, name: '旅行 2', hidden: true }),
    )
    await store.hideLedger(id, false)
    await store.renameLedger('', '日常')
    await expect(store.hideLedger('', true)).rejects.toThrow()
    await expect(store.switchLedger('../wrong')).rejects.toThrow()
    const empty = await store.createLedger('新账本', { copyMembers: false })
    await store.switchLedger(empty)
    expect(store.getSnapshot().data.members).toHaveLength(0)
    expect(store.ledgerName('')).toBe('日常')
  })

  it('rejects malformed imports, dangling members, unsafe images and quota errors without changing state', async () => {
    vi.stubGlobal('indexedDB', undefined)
    const store = await open()
    const before = store.getSnapshot()
    await expect(store.commit({ t: 'delMember', id: 'a' }, '错误')).rejects.toThrow()
    await expect(
      store.commit({ t: 'replaceAll', v: { ...seed, bills: [first, first] } }, '重复'),
    ).rejects.toThrow()
    await expect(store.putMedia('data:image/svg+xml;base64,WA==', 'qr')).rejects.toThrow()
    expect(store.mediaUrl('media/receipts/../file.jpg')).toBe('')
    expect(store.mediaUrl('https://invalid.test/img')).toBe('')
    expect(store.mediaUrl('media/qr/mine.jpg')).toBe('./data/media/qr/mine.jpg')
    ls.quota = 1
    await expect(store.commit({ t: 'putBill', v: bill('no-space') }, '配额')).rejects.toThrow('空间不足')
    expect(store.getSnapshot()).toBe(before)
    expect((await open()).getSnapshot().data).toEqual(seed)
  })
})

describe('GitHub 同步、冲突、离线与切换', () => {
  it('exports authenticated attachments once per file and never includes a credential in a portable ledger', async () => {
    const path = 'media/receipts/photo.jpg'
    server.set(main, { ...seed, bills: [{ ...first, photos: [path, path] }] })
    server.media.set('data/' + path, picture.split(',')[1])
    const store = await openGit()
    const backup = await store.exportLedger()
    expect(backup.bills[0].photos).toEqual([picture, picture])
    expect(JSON.stringify(backup)).not.toContain(remote.token)
    expect(server.requests.filter((item) => item.path === 'data/' + path)).toHaveLength(1)
    expect(store.getSnapshot().data.bills[0].photos).toEqual([path, path])
    expect(server.writes).toHaveLength(0)
  })

  it('only falls back to an anonymous raw URL when the unauthenticated API is rate-limited', async () => {
    ls.set('fz.config', { ...remote, token: '' })
    server.failRead = 403
    const store = await open()
    expect(store.getSnapshot().data).toEqual(seed)
    const raw = server.requests.filter((row) => row.url.startsWith('https://raw.githubusercontent.com/'))
    expect(raw.length).toBeGreaterThan(0)
    expect(raw.every((item) => !item.token)).toBe(true)
    server.requests = []
    await store.saveConfig({ token: remote.token })
    expect(store.getSnapshot().status).toBe('error')
    expect(server.requests.every((item) => item.url.startsWith('https://api.github.com/'))).toBe(true)
  })
  it('detects Pages in read-only mode and never sends a sibling project token', async () => {
    vi.stubGlobal('location', { hostname: 'my-user.github.io', pathname: '/project/' })
    ls.set('fz.config', { owner: 'my-user', repo: 'other-project', token: 'must-not-be-sent' })
    ls.set('fz.pending', [{ op: { t: 'delBill', id: 'first' } }])
    const store = await open()
    expect(store.getSnapshot()).toMatchObject({ mode: 'readonly', data: seed, pending: 0 })
    expect(store.getConfig()).toMatchObject({ owner: 'my-user', repo: 'project', token: '' })
    expect(server.requests.every((req) => !req.token)).toBe(true)
    await expect(store.commit({ t: 'delBill', id: 'first' }, '删除')).rejects.toThrow('只读')
    await store.saveConfig({ owner: '', repo: '', token: '' })
    expect(store.canWrite()).toBe(true)
    expect((await open()).getSnapshot().mode).toBe('local')
  })

  it('never writes the local seed to a newly configured repository, isolates caches and clears stale auth', async () => {
    const store = await open()
    await store.commit({ t: 'putBill', v: bill('local') }, '本地')
    await store.saveConfig(remote)
    expect(store.getSnapshot().data).toEqual(seed)
    expect(server.writes).toHaveLength(0)
    expect(await store.testConnection()).toMatchObject({ ok: true, canPush: true, private: true })
    expect(store.mediaUrl('media/qr/mine.jpg')).toBe(
      'https://raw.githubusercontent.com/example/meal-ledger/main/data/media/qr/mine.jpg',
    )
    const staleWindow = await open()
    await store.saveConfig({ token: '' })
    await expect(staleWindow.commit({ t: 'delBill', id: first.id }, '不得发送')).rejects.toThrow(
      '其他窗口',
    )
    await store.saveConfig({ owner: 'other', repo: 'other-repo' })
    expect(store.getConfig().token).toBe('')
    expect(server.writes).toHaveLength(0)
    await store.saveConfig({ owner: '', repo: '' })
    expect(store.getSnapshot().data.bills.map((row) => row.id)).toEqual(['first', 'local'])
  })

  it('replays legacy pending edits only once and preserves credentials across switching ledgers', async () => {
    ls.set('fz.config', { ...remote, me: 'a' })
    ls.set('fz.cache', seed)
    ls.set('fz.pending', [
      { op: { t: 'putBill', v: bill('legacy') }, at: new Date().toISOString(), msg: '迁移' },
    ])
    const store = await open()
    expect(store.getSnapshot().pending).toBe(0)
    expect(server.data.bills).toEqual([first, bill('legacy')])
    expect(server.saves[0].body?.message).toBe('迁移 (by A)')
    const id = await store.createLedger('旅行')
    await store.switchLedger(id)
    expect(store.getConfig().path).toBe('data/ledgers/' + id + '.json')
    await store.commit({ t: 'putBill', v: bill('trip') }, '旅行餐')
    expect(server.data.bills).toEqual([first, bill('legacy')])
    await store.switchLedger('')
    const reboot = await open()
    expect(reboot.getSnapshot().data).toEqual(server.data)
    expect(server.saves).toHaveLength(1)
    await reboot.saveConfig({ token: '' })
    expect(ls.getItem('fz.config')).not.toContain(remote.token)
    expect((await open()).getSnapshot().mode).toBe('readonly')
  })

  it('creates the book and index in one non-forced ref update after a racing branch change', async () => {
    const store = await openGit()
    server.beforeRef = () => {
      if (server.refs.length > 1) return
      server.set('data/ledgers.json', { ledgers: [{ id: 'remote', name: '其他同学的行程' }] })
      return json({}, 422)
    }
    const id = await store.createLedger('日本行')
    expect(server.refs).toEqual([
      { force: false, sha: 'commit2' },
      { force: false, sha: 'commit3' },
    ])
    expect(server.tree.map((row) => row.path)).toEqual([
      'data/ledgers/' + id + '.json',
      'data/ledgers.json',
    ])
    expect(store.getSnapshot().ledgers.map((row) => row.id)).toEqual(['remote', id])
    expect(server.files.get('data/ledgers/' + id + '.json')?.data).toMatchObject({
      members: seed.members,
      bills: [],
    })
    expect(server.data).toEqual(seed)
  })

  it('keeps a failed book creation invisible and verifies the ref after an interrupted response', async () => {
    const store = await openGit()
    server.beforeRef = () => json({}, 403)
    await expect(store.createLedger('失败')).rejects.toThrow('403')
    expect([...server.files.keys()]).toEqual([main, 'data/rates.json'])
    expect(store.getSnapshot().ledgers).toEqual([])
    server.beforeRef = undefined
    server.afterRef = () => {
      throw new TypeError('lost')
    }
    const id = await store.createLedger('成功')
    expect(store.getSnapshot().ledgers.map((row) => row.id)).toEqual([id])
  })

  it.each([409, 422])(
    'refetches after HTTP %i and rebases independent remote edits before saving',
    async (status) => {
      const store = await openGit()
      server.beforePut = async () => {
        if (server.saves.length > 1) return
        server.set(main, { ...seed, bills: [first, bill('remote')] })
        return json({}, status)
      }
      expect(await store.commit({ t: 'putBill', v: bill('mine') }, '本机')).toBe(true)
      expect(server.saves).toHaveLength(2)
      expect(server.saves[0].body?.sha).not.toBe(server.saves[1].body?.sha)
      expect(server.data.bills).toEqual([first, bill('remote'), bill('mine')])
      expect(store.getSnapshot().data).toEqual(server.data)
    },
  )

  it('does not double-settle when two devices independently confirm the same balances', async () => {
    const store = await openGit()
    const local = settlement(seed)
    const other = settlement(seed)
    server.set(main, store.applyOp(seed, other))
    expect(await store.commit(local, '结清')).toBe(false)
    expect(server.saves).toHaveLength(0)
    expect(store.getSnapshot().error).toContain('重新结清')
    await store.discardPending()
    expect(store.getSnapshot().data.payments).toEqual(other.ops.map((op) => op.v))
  })

  it('can commit and undo a settlement atomically, including all its allocation metadata', async () => {
    const store = await open()
    const op = settlement(seed)
    expect(await store.commit(op, '结清')).toBe(true)
    expect(store.getSnapshot().data.payments).toEqual(op.ops.map((row) => row.v))
    await store.undo((await store.history())[0])
    expect(store.getSnapshot().data.payments).toHaveLength(0)
  })

  it.each(['edit', 'delete', 'restore'])(
    'protects conflicting remote records against local %s and can discard safely',
    async (type) => {
      const store = await openGit()
      server.set(main, { ...seed, bills: [{ ...first, amount: 4500 }] })
      const result =
        type === 'edit'
          ? await store.commit({ t: 'putBill', v: { ...first, note: 'changed' } }, '修改')
          : type === 'delete'
            ? await store.commit({ t: 'delBill', id: 'first' }, '删除')
            : await store.commit({ t: 'replaceAll', v: store.emptyData() }, '导入')
      expect(result).toBe(false)
      expect(store.getSnapshot()).toMatchObject({ status: 'error', pending: 1 })
      expect(store.getSnapshot().error).toContain('其他修改')
      expect(server.saves).toHaveLength(0)
      await expect(store.saveConfig({ branch: 'different' })).rejects.toThrow('先同步')
      await expect(store.switchLedger('other')).rejects.toThrow('先同步')
      await expect(store.createLedger('旅行')).rejects.toThrow('先同步')
      await store.discardPending()
      expect(store.getSnapshot()).toMatchObject({ pending: 0, data: server.data })
    },
  )

  it('persists new edits immediately during an in-flight PUT, then drains each exactly once', async () => {
    const store = await openGit()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    server.beforePut = async () => {
      if (server.saves.length === 1) await gate
      return undefined
    }
    const saving = store.commit({ t: 'putBill', v: bill('one') }, '一')
    await vi.waitFor(() => expect(server.saves).toHaveLength(1))
    const next = store.commit({ t: 'putBill', v: bill('two') }, '二')
    await vi.waitFor(() => expect(store.getSnapshot().pending).toBe(2))
    expect(store.getSnapshot().data.bills).toEqual([first, bill('one'), bill('two')])
    await expect(store.discardPending()).rejects.toThrow('正在同步')
    release()
    expect(await Promise.all([saving, next])).toEqual([true, true])
    expect(server.saves).toHaveLength(2)
    expect(server.data.bills).toEqual([first, bill('one'), bill('two')])
    expect(store.getSnapshot().pending).toBe(0)
  })

  it('protects a conflicting second edit even when the first batch already saw the other writer', async () => {
    const store = await openGit()
    server.set(main, { ...seed, bills: [{ ...first, note: 'remote' }] })
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    server.beforePut = async () => {
      await gate
      return undefined
    }
    const saving = store.commit({ t: 'putBill', v: bill('one') }, '一')
    await vi.waitFor(() => expect(server.saves).toHaveLength(1))
    const next = store.commit({ t: 'putBill', v: { ...first, note: 'mine' } }, '二')
    await vi.waitFor(() => expect(store.getSnapshot().pending).toBe(2))
    release()
    await Promise.all([saving, next])
    expect(server.saves).toHaveLength(1)
    expect(server.data.bills[0].note).toBe('remote')
    expect(store.getSnapshot().data.bills[0].note).toBe('mine')
    expect(store.getSnapshot().pending).toBe(1)
  })

  it('does not disconnect a stale tab from a repository with offline edits in another tab', async () => {
    const writer = await openGit(),
      other = await open()
    online.onLine = false
    await writer.commit({ t: 'putBill', v: bill('offline') }, '待同步')
    await expect(other.saveConfig({ owner: '', repo: '' })).rejects.toThrow('先同步')
    expect(other.getConfig().repo).toBe(remote.repo)
    online.onLine = true
    expect(await writer.flush()).toBe(true)
  })

  it('stages receipts offline, restores on restart and publishes attachments with the ledger after retry', async () => {
    const store = await openGit()
    const photo = await store.putMedia(picture, 'receipts')
    expect(server.writes).toHaveLength(0)
    online.onLine = false
    server.offline = true
    const v = { ...bill('image'), photos: [photo] }
    expect(await store.commit({ t: 'putBill', v }, '附小票')).toBe(false)
    expect(store.getSnapshot().data.bills[1]).toEqual(v)
    browser = new EventTarget()
    vi.stubGlobal('window', browser)
    const reboot = await open()
    expect(reboot.getSnapshot()).toMatchObject({ pending: 1, status: 'error' })
    expect(reboot.getSnapshot().data.bills[1]).toEqual(v)
    online.onLine = true
    server.offline = false
    server.beforeRef = () => json(null, 500)
    expect(await reboot.flush()).toBe(false)
    expect(server.media.size).toBe(0)
    expect(server.blobs.size).toBe(1)
    expect(server.data.bills).toEqual([first])
    expect(reboot.getSnapshot().pending).toBe(1)
    server.beforeRef = undefined
    browser.dispatchEvent(new Event('online'))
    await vi.waitFor(() => expect(reboot.getSnapshot().pending).toBe(0))
    const ref = server.data.bills[1].photos![0]
    expect(ref).toMatch(/^media\/receipts\/[a-z0-9]+\.jpg$/)
    expect(server.media.size).toBe(1)
    expect(server.media.get('data/' + ref)).toBe(picture.split(',')[1])
    expect(await reboot.loadMedia(ref)).toBe(picture)
    expect(server.requests.every((req) => !req.url.includes(remote.token))).toBe(true)
    expect(server.writes.every((req) => req.token === 'Bearer ' + remote.token)).toBe(true)
  })

  it('does not publish detached photos when the ledger edit conflicts during upload', async () => {
    const store = await openGit()
    server.beforeRef = () => {
      server.set(main, { ...seed, bills: [{ ...first, amount: 5000 }] })
      return json({}, 422)
    }
    expect(await store.commit({ t: 'putBill', v: { ...first, photos: [picture] } }, '添加小票')).toBe(
      false,
    )
    expect(server.refs).toHaveLength(1)
    expect(server.media.size).toBe(0)
    expect(store.getSnapshot().data.bills[0].photos).toEqual([picture])
    const review = await store.reviewPending()
    expect(await store.resolvePending(review, { 'bills:first': 'remote' })).toBe(true)
    expect(server.media.size).toBe(0)
    expect(store.getSnapshot().data.bills[0].amount).toBe(5000)
  })

  it('reuses a staged QR blob when another writer advances the branch', async () => {
    const store = await openGit()
    server.beforeRef = () => {
      if (server.refs.length > 1) return
      server.set(main, { ...seed, bills: [first, bill('remote')] })
      return json({}, 409)
    }
    const next = { ...a, qr: { PayPay: picture } }
    expect(await store.commit({ t: 'putMember', v: next }, '收款码')).toBe(true)
    expect(server.refs).toHaveLength(2)
    expect(server.writes.filter((row) => row.url.endsWith('/git/blobs'))).toHaveLength(1)
    expect(server.media.size).toBe(1)
    expect(server.data.members[0].qr?.PayPay).toMatch(/^media\/qr\/[a-z0-9]+\.jpg$/)
    expect(server.data.bills).toEqual([first, bill('remote')])
  })

  it('recognizes a published image commit after losing the response and never creates a duplicate', async () => {
    const store = await openGit()
    server.afterRef = () => {
      throw new TypeError('response missing')
    }
    const row = { ...bill('photo'), photos: [picture] }
    expect(await store.commit({ t: 'putBill', v: row }, '含小票')).toBe(false)
    server.afterRef = undefined
    expect(await store.flush()).toBe(true)
    expect(server.refs).toHaveLength(1)
    expect(server.data.bills.map((entry) => entry.id)).toEqual(['first', 'photo'])
    expect(server.media.size).toBe(1)
  })

  it('survives a lost PUT response, rechecks the head, and never duplicates an accepted save', async () => {
    const store = await openGit()
    server.afterPut = () => {
      throw new TypeError('lost connection')
    }
    expect(await store.commit({ t: 'putBill', v: bill('accepted') }, '录入')).toBe(false)
    expect(store.getSnapshot().pending).toBe(1)
    server.afterPut = undefined
    expect(await store.flush()).toBe(true)
    expect(server.saves).toHaveLength(1)
    expect(store.getSnapshot().pending).toBe(0)
    expect(store.getSnapshot().data).toEqual(server.data)
  })

  it('keeps pending changes when retries are exhausted or a required remote file disappears', async () => {
    const store = await openGit()
    server.beforePut = async () => json(null, 422)
    expect(await store.commit({ t: 'putBill', v: bill('later') }, '录入')).toBe(false)
    expect(server.saves).toHaveLength(4)
    server.beforePut = undefined
    server.files.delete(main)
    expect(await store.flush()).toBe(false)
    expect(server.saves).toHaveLength(4)
    expect(store.getSnapshot().pending).toBe(1)
    expect(store.getSnapshot().data.bills[1]).toEqual(bill('later'))
    server.set(main, seed)
    await store.refresh()
    expect(store.getSnapshot().pending).toBe(0)
  })

  it('validates configuration without sending secrets to arbitrary origins or writing to missing paths', async () => {
    const store = await open()
    const count = server.requests.length
    for (const patch of [
      { path: '../ledger.json' },
      { branch: '../bad' },
      { path: 'data/rates.json' },
      { owner: 'a/b' },
    ]) {
      await expect(store.saveConfig({ ...remote, ...patch })).rejects.toThrow()
    }
    expect(server.requests).toHaveLength(count)
    await store.saveConfig({ ...remote, path: 'missing/ledger.json' })
    expect(store.canWrite()).toBe(false)
    expect(store.getSnapshot()).toMatchObject({ loaded: true, status: 'error' })
    await expect(store.commit({ t: 'delBill', id: 'first' }, '删除')).rejects.toThrow('未加载')
    expect(server.writes).toHaveLength(0)
    expect(
      server.requests.every((req) => !req.token || req.url.startsWith('https://api.github.com/')),
    ).toBe(true)
  })

  it('loads remote history and restores a selected edit while retaining unrelated cashflows', async () => {
    const store = await openGit()
    const member: Member = { id: 'third', name: '丙', short: 'C' }
    server.set(main, { ...seed, members: [a, b, member] }) // sha3
    server.set(main, { ...server.data, bills: [first, bill('new')] })
    await store.refresh()
    const [entry] = await store.history()
    expect(entry).toMatchObject({ message: 'test', sha: 'sha3', parent: 'sha1', author: 'author' })
    expect(await store.undo(entry)).toBe(true)
    expect(server.data.members).toEqual(seed.members)
    expect(server.data.bills).toEqual([first, bill('new')])
  })
})

describe('逐笔核对冲突', () => {
  it.each(['local', 'remote'] as const)(
    'asks before merging possible duplicate bills with distinct IDs (%s)',
    async (choice) => {
      const store = await openGit()
      const mine = { ...first, id: 'new', title: '拉面店' }
      const other = { ...mine, id: 'theirs', title: ' 拉面 店 ', note: 'another device' }
      server.set(main, { ...seed, bills: [first, other] })
      expect(await store.commit({ t: 'putBill', v: mine }, '可能重复')).toBe(false)
      const review = await store.reviewPending()
      expect(review.conflicts).toHaveLength(1)
      expect(review.conflicts[0].local).toContain('两笔都保留')
      expect(review.conflicts[0].remote).toContain('只保留')
      await store.resolvePending(review, { 'bills:new': choice })
      expect(server.data.bills).toEqual(choice === 'remote' ? [first, other] : [first, other, mine])
    },
  )

  it('checks a concurrent repayment without blocking an already-known repeat', async () => {
    const store = await openGit()
    const payment = {
      id: 'p1',
      date: first.date,
      from: 'a',
      to: 'b',
      amount: 11,
      currency: 'CNY' as const,
      note: '',
      method: '',
    }
    server.set(main, { ...seed, payments: [payment] })
    await store.commit({ t: 'putPayment', v: { ...payment, id: 'p2' } }, '还款')
    const review = await store.reviewPending()
    expect(review.conflicts[0].id).toBe('payments:p2')
    await store.resolvePending(review, { 'payments:p2': 'remote' })
    expect(await store.commit({ t: 'putPayment', v: { ...payment, id: 'p3' } }, '确认另一次还款')).toBe(
      true,
    )
    expect(server.data.payments.map((row) => row.id)).toEqual(['p1', 'p3'])
  })

  it('keeps one local version and one remote version while preserving unrelated changes on both sides', async () => {
    server.set(main, { ...seed, bills: [first, bill('second')] })
    const store = await openGit()
    online.onLine = false
    const photo = { ...bill('independent'), photos: [picture] }
    await store.commit({ t: 'putBill', v: { ...first, amount: 777 } }, '改金额')
    await store.commit({ t: 'delBill', id: 'second' }, '删除')
    await store.commit({ t: 'putBill', v: photo }, '新增')
    const remoteEdit = { ...first, amount: 111 }
    server.set(main, { ...seed, bills: [remoteEdit, { ...bill('second'), amount: 200 }, bill('extra')] })
    online.onLine = true
    expect(await store.flush()).toBe(false)
    expect(store.getSnapshot().conflict).toBe(true)
    const review = await store.reviewPending()
    expect(review.pending).toBe(3)
    expect(review.conflicts.map((item) => item.id)).toEqual(['bills:first', 'bills:second'])
    expect(review.conflicts[0].local).toContain('777')
    expect(review.conflicts[0].remote).toContain('111')
    expect(review.conflicts[1].local).toContain('已删除')
    await expect(store.resolvePending(review, { 'bills:first': 'local' })).rejects.toThrow('逐项')
    expect(server.writes).toHaveLength(0)
    expect(
      await store.resolvePending(review, { 'bills:first': 'remote', 'bills:second': 'local' }),
    ).toBe(true)
    expect(server.data.bills.map((row) => row.id)).toEqual(['first', 'extra', 'independent'])
    expect(server.data.bills[0]).toEqual(remoteEdit)
    expect(server.media.size).toBe(1)
    expect(server.data.bills[2].photos?.[0]).toMatch(/^media\/receipts\//)
    expect(store.getSnapshot()).toMatchObject({ pending: 0, conflict: false, status: 'ok' })
    await expect(store.resolvePending(review, {})).rejects.toThrow('重新核对')
  })

  it('preserves a frozen review only until the remote SHA or the local queue changes', async () => {
    const store = await openGit()
    server.set(main, { ...seed, bills: [{ ...first, title: '线上修改' }] })
    await store.commit({ t: 'putBill', v: { ...first, amount: 20 } }, '本地修改')
    const oldRemote = await store.reviewPending()
    server.set(main, { ...seed, bills: [{ ...first, title: '又一次修改' }] })
    await expect(store.resolvePending(oldRemote, { 'bills:first': 'local' })).rejects.toThrow('重新核对')
    const oldLocal = await store.reviewPending()
    await store.commit({ t: 'putBill', v: bill('fresh') }, '另一笔')
    await expect(store.resolvePending(oldLocal, { 'bills:first': 'remote' })).rejects.toThrow('重新核对')
    expect(store.getSnapshot().pending).toBe(2)
    expect(server.saves).toHaveLength(0)
    const fresh = await store.reviewPending()
    await store.resolvePending(fresh, { 'bills:first': 'local' })
    expect(server.data.bills[0].amount).toBe(20)
    expect(server.data.bills[1].id).toBe('fresh')
  })

  it('prevents stale settlement overrides, even if a UI flag is changed, and keeps independent pending bills', async () => {
    const store = await openGit()
    online.onLine = false
    await store.commit(settlement(seed), '结清')
    await store.commit({ t: 'putBill', v: bill('new') }, '新账')
    const otherDevice = store.applyOp(seed, settlement(seed))
    server.set(main, otherDevice)
    online.onLine = true
    expect(await store.flush()).toBe(false)
    const review = await store.reviewPending()
    expect(review.conflicts).toHaveLength(1)
    const conflict = review.conflicts[0]
    expect(conflict).toMatchObject({ kind: 'settlement', allowLocal: false })
    conflict.allowLocal = true
    await expect(store.resolvePending(review, { [conflict.id]: 'local' })).rejects.toThrow('逐项')
    expect(await store.resolvePending(review, { [conflict.id]: 'remote' })).toBe(true)
    expect(server.data.payments).toEqual(otherDevice.payments)
    expect(server.data.bills).toEqual([first, bill('new')])
  })

  it('keeps remote changes to an imported ledger and lets the user choose methods separately', async () => {
    const store = await openGit()
    server.set(main, { ...seed, bills: [first, bill('extra')], methods: ['微信支付'] })
    const restored = { ...seed, bills: [{ ...first, note: 'from backup' }], methods: ['刷卡'] }
    await store.commit({ t: 'replaceAll', v: restored }, '恢复')
    const review = await store.reviewPending()
    expect(review.conflicts.map((row) => row.kind)).toEqual(['import', 'methods'])
    expect(await store.resolvePending(review, { import: 'remote', methods: 'local' })).toBe(true)
    expect(server.data.methods).toEqual(['刷卡'])
    expect(server.data.bills).toEqual([restored.bills[0], bill('extra')])
  })

  it('reviews a deleted participant together with a new dependent bill and rejects orphaned choices', async () => {
    const c = { id: 'c', name: '丙', short: 'C' }
    server.set(main, { ...seed, members: [a, b, c] })
    const store = await openGit()
    server.set(main, seed)
    const withFriend = { ...bill('new'), payer: 'c' }
    expect(await store.commit({ t: 'putBill', v: withFriend }, '丙请客')).toBe(false)
    expect(store.getSnapshot().conflict).toBe(true)
    const review = await store.reviewPending()
    expect(review.conflicts.map((item) => item.id)).toEqual(['members:c', 'bills:new'])
    await expect(
      store.resolvePending(review, { 'members:c': 'remote', 'bills:new': 'local' }),
    ).rejects.toThrow()
    expect(server.writes).toHaveLength(0)
    expect(await store.resolvePending(review, { 'members:c': 'local', 'bills:new': 'local' })).toBe(true)
    expect(server.data.members).toEqual([a, b, c])
    expect(server.data.bills).toEqual([first, withFriend])
  })

  it('does not write if the reviewed remote version wins every conflict', async () => {
    const store = await openGit()
    server.set(main, { ...seed, bills: [{ ...first, title: '另一窗口' }] })
    await store.commit({ t: 'delBill', id: 'first' }, '删除')
    const review = await store.reviewPending()
    expect(await store.resolvePending(review, { 'bills:first': 'remote' })).toBe(true)
    expect(server.writes).toHaveLength(0)
    expect(store.getSnapshot()).toMatchObject({
      pending: 0,
      conflict: false,
      status: 'ok',
      data: server.data,
    })
  })
})
