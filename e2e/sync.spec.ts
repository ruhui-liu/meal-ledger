import type { Page, Route } from '@playwright/test'
import type { Ledger } from '../src/types'
import { test as base, expect, button, choose, closeSheet, downloadText, open } from './support'

const owner = 'sync-fixture'
const project = 'meal-ledger'
const api = 'https://api.github.com/repos/' + owner + '/' + project
const pages = 'https://' + owner + '.github.io'
const write = 'local-example-writer'
const limited = 'local-example-reader'
const initial: Ledger = {
  version: 1,
  members: [
    { id: 'lin', name: '阿林', short: '林' },
    { id: 'mei', name: '小梅', short: '梅' },
  ],
  methods: ['现金', 'PayPay'],
  bills: [
    {
      id: 'lunch',
      kind: 'meal',
      date: '2026-12-10',
      meal: '午餐',
      title: '模拟食堂',
      currency: 'JPY',
      amount: 2500,
      payer: 'lin',
      method: '现金',
      note: '',
      split: { mode: 'equal', members: ['lin', 'mei'] },
    },
  ],
  payments: [],
}
const file = 'data/ledger.json'
const encode = (data: unknown) => Buffer.from(JSON.stringify(data)).toString('base64')
const headers = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, content-type, cache-control, pragma',
  'access-control-allow-methods': 'GET, OPTIONS, PUT, POST, PATCH',
}

// Emulate the two ways the app writes a ledger. Single-file PUT checks the
// current file SHA. Photos and JSON become visible together on a ref update.
class Repository {
  isPrivate = true
  unavailable = false
  beforeNextPut?: () => void
  writes: string[] = []
  auth = new Set<string>()
  revisions = [{ data: structuredClone(initial), message: '初始账本', sha: 'head0' }]
  get latest() {
    return this.revisions.at(-1)!
  }
  get data() {
    return this.latest.data
  }
  commit(data: Ledger, message: string) {
    this.revisions.push({ data, message, sha: 'head' + this.revisions.length })
  }
  rename(index: number, name: string) {
    const data = structuredClone(this.data)
    data.members[index].name = name
    this.commit(data, '另一台设备修改成员')
  }
  blob = ''
  tree: { path: string; sha?: string; content?: string }[] = []
  message = ''
  async respond(route: Route) {
    const request = route.request()
    const url = new URL(request.url())
    const method = request.method()
    const path = url.pathname.slice(new URL(api).pathname.length)
    const json = (json: unknown, status = 200) => route.fulfill({ json, status, headers })
    if (method === 'OPTIONS') return json({})
    if (this.unavailable) return route.abort('connectionfailed')
    const auth = (await request.headerValue('authorization')) || ''
    this.auth.add(auth)
    if (auth && !['Bearer ' + write, 'Bearer ' + limited].includes(auth)) return json({}, 401)
    const canPush = auth === 'Bearer ' + write
    if (method !== 'GET') {
      this.writes.push(method + ' ' + path)
      if (!canPush) return json({}, 403)
    }
    const body = request.postDataJSON()
    if (method === 'GET' && path === '')
      return json({ permissions: { push: canPush }, private: this.isPrivate })
    if (method === 'GET' && path === '/contents/' + file) {
      const ref = url.searchParams.get('ref')
      const rev = ref === 'main' ? this.latest : this.revisions.find((r) => r.sha === ref)
      if (!rev) return json({}, 404)
      return json({ sha: 'file-' + rev.sha, content: encode(rev.data) })
    }
    if (path === '/contents/data/rates.json')
      return json({ sha: 'rates', content: encode({ rates: { '2026-12-10': 0.045 } }) })
    if (path === '/contents/data/ledgers.json')
      return json({ sha: 'index', content: encode({ ledgers: [] }) })
    if (method === 'PUT' && path === '/contents/' + file) {
      expect(body.branch).toBe('main')
      this.beforeNextPut?.()
      this.beforeNextPut = undefined
      if (body.sha !== 'file-' + this.latest.sha) return json({}, 409)
      this.commit(JSON.parse(Buffer.from(body.content, 'base64').toString()), body.message)
      return json({ commit: { sha: this.latest.sha } })
    }
    if (method === 'GET' && path === '/commits') {
      expect(url.searchParams.get('path')).toBe(file)
      return json(
        this.revisions
          .map(({ sha, message }, i) => ({
            sha,
            parents: i ? [{ sha: this.revisions[i - 1].sha }] : [],
            commit: { message, author: { name: '测试成员', date: '2026-12-30T02:00:00Z' } },
          }))
          .reverse(),
      )
    }
    if (method === 'GET' && path === '/git/ref/heads/main')
      return json({ object: { sha: this.latest.sha } })
    if (method === 'GET' && path === '/git/commits/' + this.latest.sha)
      return json({ tree: { sha: 'base-tree' } })
    if (method === 'POST' && path === '/git/blobs') {
      this.blob = body.content
      return json({ sha: 'image' })
    }
    if (method === 'POST' && path === '/git/trees') {
      expect(body.base_tree).toBe('base-tree')
      this.tree = body.tree
      return json({ sha: 'new-tree' })
    }
    if (method === 'POST' && path === '/git/commits') {
      expect(body).toMatchObject({ tree: 'new-tree', parents: [this.latest.sha] })
      this.message = body.message
      return json({ sha: 'head' + this.revisions.length })
    }
    if (method === 'PATCH' && path === '/git/refs/heads/main') {
      expect(body).toEqual({ force: false, sha: 'head' + this.revisions.length })
      this.commit(JSON.parse(this.tree.find((entry) => entry.path === file)!.content!), this.message)
      return json({ object: { sha: this.latest.sha } })
    }
    if (method === 'GET' && path === '/contents/data/' + this.data.members[0].qr?.PayPay) {
      expect(canPush).toBe(true)
      return route.fulfill({
        body: Buffer.from(this.blob, 'base64'),
        contentType: 'image/jpeg',
        headers,
      })
    }
    throw new Error('Unexpected API call ' + method + ' ' + path)
  }
}

// Every browser request is intercepted, including those on the simulated
// Pages origin. Only the local production preview can receive real traffic.
const test = base.extend<{ repo: Repository }>({
  repo: [
    async ({ context, baseURL }, use) => {
      const repo = new Repository()
      const preview = new URL(baseURL!)
      expect(preview.hostname).toBe('127.0.0.1')
      await context.route('**/*', async (route) => {
        const request = route.request()
        const url = new URL(request.url())
        if (url.href === api || url.href.startsWith(api + '/')) return repo.respond(route)
        expect(await request.headerValue('authorization')).toBeNull()
        if (url.origin === preview.origin) return route.continue()
        if (url.origin === pages && url.pathname.startsWith('/meal-ledger/')) {
          const response = await context.request.get(preview.origin + url.pathname + url.search, {
            maxRedirects: 0,
          })
          return route.fulfill({ response })
        }
        throw new Error('Unexpected origin ' + url.origin)
      })
      await use(repo)
    },
    { auto: true },
  ],
})
test.use({ serviceWorkers: 'block', reducedMotion: 'reduce', viewport: { width: 1080, height: 790 } })

const dialog = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true })
const click = (page: Page, label: string | RegExp) => button(page, label).click()

async function openConnection(page: Page, token: string) {
  await click(page, /存储与同步/)
  await click(page, '连接 GitHub')
  await page.getByLabel('仓库所有者').fill(owner)
  await page.getByLabel('仓库名').fill(project)
  await page.getByLabel('GitHub Token').fill(token)
}
async function connect(page: Page, token = write) {
  await open(page, '#/settings')
  await openConnection(page, token)
  await click(page, '保存连接')
  if (token === limited) await expect(dialog(page, '确认连接？')).toContainText('尚未确认写权限')
  await click(page, '连接')
  await expect(button(page, '已同步')).toBeVisible()
}
async function addMethod(page: Page, name: string) {
  await click(page, /支付方式/)
  await page.getByLabel('新支付方式').fill(name)
  await click(page, '添加')
  await click(page, '保存')
  await expect(dialog(page, '支付方式')).toHaveCount(0)
}
async function editPerson(page: Page) {
  await click(page, /成员与收款码/)
  await dialog(page, '成员与收款码').getByRole('button', { name: /阿林/ }).click()
  await expect(dialog(page, '编辑成员')).toBeVisible()
}
async function savePerson(page: Page) {
  await click(page, '保存成员')
  await expect(dialog(page, '成员与收款码')).toBeVisible()
  await closeSheet(page)
}

test('test and cancel are read-only, switching storage preserves independent device edits', async ({
  page,
  repo,
}) => {
  repo.isPrivate = false
  await open(page, '#/settings')
  await addMethod(page, '本地专属')
  await openConnection(page, 'local-example-expired')
  await click(page, '测试连接')
  await expect(page.getByRole('alert')).toContainText('Token 无效或已过期 (HTTP 401)')
  await page.getByLabel('GitHub Token').fill(write)
  await click(page, '测试连接')
  await expect(dialog(page, '连接 GitHub')).toContainText('连接成功，账本可读取。')
  await click(page, '保存连接')
  const warning = dialog(page, '确认连接？')
  await expect(warning).toContainText('不会自动上传')
  await expect(warning).toContainText('这是公开仓库')
  await click(page, '取消')
  await expect(dialog(page, '连接 GitHub')).toBeVisible()
  await click(page, '保存连接')
  await click(page, '连接')
  await expect(button(page, '已同步')).toBeVisible()
  expect(repo.writes).toEqual([])
  await addMethod(page, '交通卡')
  expect(repo.data.methods).toEqual(['现金', 'PayPay', '交通卡'])
  await page.reload()
  await click(page, '已同步')
  await click(page, '断开连接，使用本地账本')
  await click(page, '切换到本地')
  await expect(button(page, '本地保存')).toBeVisible()
  await click(page, /支付方式/)
  await expect(button(page, '移除 本地专属')).toBeVisible()
  await expect(button(page, '移除 交通卡')).toHaveCount(0)
  expect(repo.writes).toEqual(['PUT /contents/' + file])
})

test('offline payment code survives reload and syncs atomically, full backup embeds the image', async ({
  page,
  context,
  repo,
}) => {
  await connect(page)
  await editPerson(page)
  const chooser = page.waitForEvent('filechooser')
  await click(page, 'PayPay')
  await (
    await chooser
  ).setFiles({
    name: 'example.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    ),
  })
  await expect(page.getByRole('img', { name: 'PayPay' })).toBeVisible()
  await context.setOffline(true)
  await savePerson(page)
  await click(page, '离线')
  await expect(dialog(page, '存储与同步')).toContainText('有 1 项修改尚未上传。')
  await expect(button(page, '断开连接，使用本地账本')).toBeDisabled()
  await closeSheet(page)
  repo.unavailable = true
  await context.setOffline(false)
  await expect(button(page, '待同步 1')).toBeVisible()
  await page.reload()
  await expect(button(page, '待同步 1')).toBeVisible()
  expect(repo.writes).toEqual([])
  await context.setOffline(true)
  await expect(button(page, '离线')).toBeVisible()
  repo.unavailable = false
  await context.setOffline(false)
  await expect(button(page, '已同步')).toBeVisible()
  const code = repo.data.members[0].qr?.PayPay
  expect(code).toMatch(/^media\/qr\/[^/]+\.jpg$/)
  expect(repo.tree.map((x) => x.path).sort()).toEqual([file, 'data/' + code])
  expect(repo.tree.find((x) => x.sha === 'image')?.path).toBe('data/' + code)
  expect(repo.writes).toEqual([
    'POST /git/blobs',
    'POST /git/trees',
    'POST /git/commits',
    'PATCH /git/refs/heads/main',
  ])
  await click(page, /备份与导入/)
  const backup = await downloadText(page, '下载完整备份')
  expect(backup).not.toContain(write)
  expect(JSON.parse(backup).members[0].qr.PayPay).toBe('data:image/jpeg;base64,' + repo.blob)
  expect(JSON.parse(await downloadText(page, '导出原始账本 JSON'))).toEqual(repo.data)
})

test('stale conflict review cannot overwrite newer edits and keeping remote preserves other pending edits', async ({
  page,
  repo,
}) => {
  await connect(page)
  await editPerson(page)
  repo.rename(0, '远端阿林')
  await page.getByLabel('姓名或昵称').fill('本机阿林')
  await savePerson(page)
  await expect(button(page, '待同步 1')).toBeVisible()
  await addMethod(page, '联名卡')
  await click(page, '待同步 2')
  await click(page, '核对待同步修改')
  const review = dialog(page, '核对待同步修改')
  await expect(review).toContainText('共 2 项本机修改，发现 1 处冲突。')
  await expect(button(page, '合并并同步')).toBeDisabled()
  await review.getByRole('radio', { name: /保留本机.*本机阿林/ }).check()
  repo.rename(1, '远端小梅')
  await click(page, '合并并同步')
  await click(page, '确认合并')
  await expect(review.getByRole('alert')).toContainText('本机或远端记录已变更，请重新核对。')
  expect(repo.writes).toEqual([])
  await click(page, '返回')
  await click(page, '核对待同步修改')
  await review.getByRole('radio', { name: /保留远端.*远端阿林/ }).check()
  await click(page, '合并并同步')
  await click(page, '确认合并')
  await expect(button(page, '已同步')).toBeVisible()
  expect(repo.data.members.map((m) => m.name)).toEqual(['远端阿林', '远端小梅'])
  expect(repo.data.methods).toContain('联名卡')
  expect(repo.writes).toEqual(['PUT /contents/' + file])
})

test('a denied write stays queued through a cancelled discard and a credential change', async ({
  page,
  repo,
}) => {
  await connect(page, limited)
  await addMethod(page, '尚待上传')
  await click(page, '待同步 1')
  await expect(dialog(page, '存储与同步').getByRole('alert')).toContainText(
    '权限不足或请求次数超限 (HTTP 403)',
  )
  await click(page, '放弃全部待同步修改')
  await click(page, '取消')
  await expect(button(page, '断开连接，使用本地账本')).toBeDisabled()
  expect(repo.data.methods).not.toContain('尚待上传')
  await click(page, '管理连接')
  await expect(page.getByLabel('GitHub Token')).toHaveValue('')
  await page.getByLabel('GitHub Token').fill(write)
  await click(page, '保存连接')
  await expect(button(page, '已同步')).toBeVisible()
  expect(repo.data.methods).toEqual(['现金', 'PayPay', '尚待上传'])
  expect(repo.revisions).toHaveLength(2)
})

test('Pages auto-detection opens the project as read-only without credentials', async ({
  page,
  repo,
}) => {
  await page.goto(pages + '/meal-ledger/#/settings')
  await click(page, '只读')
  const sync = dialog(page, '存储与同步')
  await expect(sync).toContainText(owner + '/' + project)
  await expect(sync).toContainText('main · data/ledger.json · 只读')
  await closeSheet(page)
  await click(page, /支付方式/)
  await expect(dialog(page, '支付方式')).toContainText('PayPay')
  await expect(page.getByLabel('新支付方式')).toHaveCount(0)
  await expect(button(page, '保存')).toHaveCount(0)
  await closeSheet(page)
  await click(page, /成员与收款码/)
  await expect(dialog(page, '成员与收款码')).toContainText('阿林')
  await expect(button(page, '新增成员')).toHaveCount(0)
  await closeSheet(page)
  await click(page, /备份与导入/)
  await expect(button(page, '下载完整备份')).toBeVisible()
  await expect(button(page, '从 JSON 恢复')).toHaveCount(0)
  expect([...repo.auth]).toEqual([''])
  expect(repo.writes).toEqual([])
})

test('an expense survives a 409 race and can be undone without reverting unrelated changes', async ({
  page,
  repo,
}) => {
  await connect(page)
  await click(page, '返回总览')
  await click(page, '记一笔')
  await page.locator('#amount').fill('720')
  await page.locator('#place').fill('北口拉面')
  await choose(page, '付款人', '阿林')
  repo.beforeNextPut = () => repo.rename(1, '远端小梅')
  await click(page, '保存账目')
  await expect(button(page, '已同步')).toBeVisible()
  await expect(page.getByText('北口拉面', { exact: true })).toBeVisible()
  expect(repo.writes).toEqual(['PUT /contents/' + file, 'PUT /contents/' + file])
  expect(repo.data.bills).toHaveLength(2)
  expect(repo.data.bills.find((b) => b.title === '北口拉面')).toMatchObject({
    payer: 'lin',
    amount: 720,
  })
  await click(page, '设置')
  await addMethod(page, '银联卡')
  await click(page, '修改历史')
  const row = page.locator('.manage-row').filter({ hasText: '北口拉面' })
  await row.getByRole('button', { name: '撤销' }).click()
  await click(page, '确认撤销')
  await expect(dialog(page, '修改历史')).toContainText('撤销 记账')
  expect(repo.data.bills).toEqual(initial.bills)
  expect(repo.data.members[1].name).toBe('远端小梅')
  expect(repo.data.methods).toEqual(['现金', 'PayPay', '银联卡'])
})
