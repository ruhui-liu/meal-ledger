import { test as base, expect, type BrowserContext, type Page } from '@playwright/test'
import { PNG } from 'pngjs'
import jsQR from 'jsqr'
import sharp from 'sharp'
import AxeBuilder from '@axe-core/playwright'
import { join } from 'node:path'
import { startSharedSite } from './shared-fixture'
import { button, closeSheet, backups, downloadText } from './support'

type Site = Awaited<ReturnType<typeof startSharedSite>>
type Role = 'owner' | 'bob' | 'cat' | 'other'
const test = base.extend<{
  site: Site
  device: (role: Role, width?: number, height?: number) => Promise<Page>
}>({
  site: async ({}, use) => {
    const site = await startSharedSite()
    try {
      await use(site)
    } finally {
      await site.close()
    }
  },
  device: async ({ site, browser }, use) => {
    const sessions: BrowserContext[] = []
    const errors: string[] = []
    try {
      await use(async (role, width = 390, height = 844) => {
        const context = await browser.newContext({
          viewport: { width, height },
          locale: 'zh-CN',
          timezoneId: 'Asia/Tokyo',
          hasTouch: width < 800,
        })
        sessions.push(context)
        await context.addCookies([{ name: 'test-user', value: role, url: site.origin }])
        const page = await context.newPage()
        page.on('pageerror', (err) => errors.push(err.message))
        page.on('console', (e) => {
          if (e.text().startsWith('CSP violation ')) errors.push(e.text())
        })
        await page.addInitScript(() => {
          document.addEventListener('securitypolicyviolation', (e) =>
            console.error('CSP violation ' + e.effectiveDirective),
          )
        })
        return page
      })
    } finally {
      await Promise.all(sessions.map((c) => c.close()))
      expect(errors).toEqual([])
    }
  },
})
const shot = async (p: Page, name: string) => {
  if (process.env.TEST_TOG_SCREENSHOTS) {
    await p.evaluate(() => document.fonts.ready.then(() => true))
    await p.screenshot({
      path: join(process.env.TEST_TOG_SCREENSHOTS, name + '.png'),
      animations: 'disabled',
    })
  }
}
const title = (p: Page, text: string) => p.getByRole('heading', { name: text, exact: true })
const sign = async (p: Page, url: string) => {
  await p.goto(url)
  await expect(p.getByRole('link', { name: '使用 ChatGPT 登录' })).toHaveAttribute('target', '_top')
  expect(p.url()).not.toContain('/join/')
  await p.getByRole('link', { name: '使用 ChatGPT 登录' }).click()
}
const home = async (p: Page) => {
  await expect(p.locator('.overview-grid')).toBeVisible()
  await expect(p.locator('.profile')).toBeVisible()
}
async function codeFrom(p: Page) {
  const qr = p.getByAltText('加入账本二维码')
  await expect(qr).toBeVisible()
  const bytes = await qr.getAttribute('src')
  const png = PNG.sync.read(Buffer.from(bytes!.split(',')[1], 'base64'))
  const decoded = jsQR(new Uint8ClampedArray(png.data), png.width, png.height)
  expect(decoded?.data).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/#\/join\/[A-Za-z0-9_-]{43}$/)
  return decoded!.data
}
async function invite(p: Page, id = '', email = '') {
  await p.locator('.invite-shortcut').click()
  if (id) {
    await button(p, /专属码/).click()
    await p.getByLabel('选择账本成员').selectOption(id)
    if (email) await p.getByPlaceholder('name@example.com').fill(email)
  }
  await button(p, '生成邀请二维码').click()
  return codeFrom(p)
}
const expense = async (p: Page, title: string, amt: string, photo = false) => {
  await button(p, '记一笔').click()
  await p.locator('#amount').fill(amt)
  await p.locator('#place').fill(title)
  if (photo) {
    await button(p, '备注与照片').click()
    await p.getByLabel('添加照片').setInputFiles('public/icons/icon-192.png')
    await expect(p.getByAltText('小票 1')).toBeVisible()
  }
}
const row = (p: Page, name: string) => p.locator('.entry-row').filter({ hasText: name }).first()
const checkWidth = async (page: Page) => {
  const overflow = await page.evaluate(() =>
    Math.max(
      document.documentElement.scrollWidth - window.innerWidth,
      ...Array.from(document.querySelectorAll('.sheet-body,.welcome-copy,.top-inner')).map(
        (el) => el.scrollWidth - el.clientWidth,
      ),
    ),
  )
  expect(overflow).toBeLessThanOrEqual(1)
}

test('public login shell contains no ledger, anonymous and uninvited sessions cannot open it', async ({
  site,
  device,
}) => {
  const outsider = await device('other', 390, 844)
  const requests: string[] = []
  outsider.on('request', (r) => {
    if (r.url().includes('/api/')) requests.push(new URL(r.url()).pathname)
  })
  await outsider.goto(site.origin)
  await expect(title(outsider, '这顿饭，一起记')).toBeVisible()
  await expect(outsider.locator('.welcome-art img')).toBeVisible()
  await shot(outsider, 'login')
  await checkWidth(outsider)
  expect(requests).toEqual(['/api/session'])
  await outsider.setViewportSize({ width: 1366, height: 800 })
  await checkWidth(outsider)
  await shot(outsider, 'desktop')
  await button(outsider, 'English').click()
  await expect(outsider.getByRole('link', { name: 'Sign in with ChatGPT' })).toBeVisible()
  await button(outsider, '中文').click()
  await outsider.getByRole('link', { name: '使用 ChatGPT 登录' }).click()
  await expect(title(outsider, '需要账本邀请')).toBeVisible()
  await expect(outsider.locator('body')).not.toContainText('原账午餐')
  await expect(outsider.locator('body')).not.toContainText('成员二')
  expect(requests).toEqual(['/api/session', '/api/session'])
  const r = await outsider.context().request.get(site.origin + '/api/ledger', {
    headers: { 'X-Onigiri': 'together', 'X-Onigiri-Account': 'admin' },
  })
  expect(r.status()).toEqual(401)
  expect(r.headers()['cache-control']).toContain('no-store')
  await outsider.getByRole('link', { name: '切换 ChatGPT 账号' }).click()
  await expect(title(outsider, '这顿饭，一起记')).toBeVisible()
  await outsider.goBack()
  await expect(title(outsider, '这顿饭，一起记')).toBeVisible()
})

test('one-shot QR, email restriction, a real photo, shared editing and revocation', async ({
  site,
  device,
}) => {
  const host = await device('owner')
  await sign(host, site.origin)
  await home(host)
  await shot(host, 'overview')
  await checkWidth(host)
  const url = await invite(host, 'b', 'bob@example.org')
  await shot(host, 'personal-code')
  await checkWidth(host)
  const wrong = await device('other')
  await sign(wrong, url)
  await expect(wrong.getByRole('alert')).toContainText('其他邮箱')
  const bob = await device('bob', 375, 812)
  await sign(bob, url)
  await expect(title(bob, '确认你的身份')).toBeVisible()
  await expect(bob.locator('.welcome-name')).toHaveText('成员二')
  await shot(bob, 'confirm')
  await button(bob, '确认加入').click()
  await home(bob)
  await expect(bob.locator('.profile')).toHaveAccessibleName(/成员二/)
  await expect(bob.locator('.invite-shortcut')).toHaveCount(0)
  expect(await bob.evaluate(() => sessionStorage.getItem('onigiri.join'))).toBeNull()
  await closeSheet(host)
  await row(bob, '原账午餐').click()
  await expect(button(bob, '编辑')).toHaveCount(0)
  await expect(button(bob, '删除')).toHaveCount(0)
  await closeSheet(bob)
  await expense(bob, '扫码加入的朋友记账', '3280', true)
  await button(bob, '保存账目').click()
  await expect(row(bob, '扫码加入的朋友记账')).toContainText('3,280')
  await expect(row(host, '扫码加入的朋友记账')).toContainText('3,280')
  await row(host, '扫码加入的朋友记账').click()
  await expect(host.getByAltText('小票 1')).toBeVisible()
  await expect(host.getByAltText('小票 1')).toHaveAttribute('src', /^data:image\/jpeg;base64,/)
  expect(site.BUCKET.items.size).toBe(1)
  await closeSheet(host)
  await bob.reload()
  await home(bob)
  await row(bob, '扫码加入的朋友记账').click()
  await button(bob, '编辑').click()
  await bob.locator('#amount').fill('2880')
  await button(bob, '保存修改').click()
  await expect(row(host, '扫码加入的朋友记账')).toContainText('2,880')
  await closeSheet(bob)
  await wrong.goto(url)
  await expect(wrong.getByRole('alert')).toContainText('失效')
  await host.locator('.invite-shortcut').click()
  await button(host, /已加入/).click()
  await expect(host.getByText('bob@example.org')).toBeVisible()
  await button(host, '移除').click()
  await button(host, '移除权限').click()
  await expect(title(bob, '需要账本邀请')).toBeVisible()
  await expect(bob.locator('.entry-row')).toHaveCount(0)
  await closeSheet(host)
  await expect(row(host, '扫码加入的朋友记账')).toBeVisible()
  const account = site.DB.sql.prepare("SELECT id FROM accounts WHERE role='member'").get()
  const file = await bob
    .context()
    .request.get(site.origin + '/api/' + [...site.BUCKET.items.keys()][0], {
      headers: { 'X-Onigiri': 'together', 'X-Onigiri-Account': String(account?.id) },
    })
  expect(file.status()).toBe(401)
  await backups(host)
  const backup = JSON.parse(await downloadText(host, '下载完整备份'))
  expect(backup.bills.at(-1).photos[0]).toMatch(/^data:image\/jpeg;base64,/)
  expect(JSON.stringify(backup)).not.toContain('bob@example.org')
})

test('group code requires approval, supports new profiles, refuses a second guest', async ({
  site,
  device,
}) => {
  const host = await device('owner', 390, 844)
  await sign(host, site.origin)
  await home(host)
  await host.locator('.invite-shortcut').click()
  await expect(button(host, '生成邀请二维码')).toBeVisible()
  await shot(host, 'group-options')
  await button(host, '生成邀请二维码').click()
  const url = await codeFrom(host)
  await shot(host, 'group-qr')
  await closeSheet(host)
  await host.reload()
  await home(host)
  await host.locator('.invite-shortcut').click()
  await button(host, '显示当前二维码').click()
  expect(await codeFrom(host)).toBe(url)
  await closeSheet(host)
  const bob = await device('bob', 320, 690)
  const cat = await device('cat', 390, 844)
  await sign(bob, url)
  await checkWidth(bob)
  await expect(title(bob, '申请加入账本')).toBeVisible()
  await shot(bob, 'application-small')
  await bob.getByLabel('你的昵称').fill('同桌新朋友')
  await button(bob, '提交申请').click()
  await expect(title(bob, '已提交加入申请')).toBeVisible()
  await bob.reload()
  await expect(title(bob, '已提交加入申请')).toBeVisible()
  await expect(bob.locator('body')).not.toContainText('原账午餐')
  await sign(cat, url)
  await cat.getByLabel('你的昵称').fill('第二位朋友')
  await button(cat, '提交申请').click()
  await expect(host.locator('.invite-shortcut b')).toHaveText('2')
  await host.locator('.invite-shortcut').click()
  const bobRequest = host.locator('.team-request').filter({ hasText: '同桌新朋友' })
  const catRequest = host.locator('.team-request').filter({ hasText: '第二位朋友' })
  await expect(bobRequest.getByRole('button', { name: '同意加入' })).toBeDisabled()
  await shot(host, 'awaiting')
  await checkWidth(host)
  await bobRequest.getByRole('button', { name: '新增' }).click()
  await host.getByLabel('姓名或昵称').fill('新成员阿泽')
  await button(host, '保存成员').click()
  await expect(bobRequest.locator('option:checked')).toHaveText('新成员阿泽')
  await bobRequest.getByRole('button', { name: '同意加入' }).click()
  await expect(host.locator('.confirm')).toContainText('新成员阿泽')
  await button(host, '确认加入').click()
  await home(bob)
  await expect(bob.locator('.profile')).toHaveAccessibleName(/新成员阿泽/)
  await checkWidth(bob)
  await catRequest.getByRole('button', { name: '拒绝' }).click()
  await button(host, '拒绝申请').click()
  await expect(title(cat, '需要账本邀请')).toBeVisible()
  await expect(host.getByText('暂时没有新申请')).toBeVisible()
  await button(host, /已加入/).click()
  await expect(host.locator('.team-list')).toContainText('新成员阿泽')
  await button(host, '邀请好友').click()
  await button(host, '撤销').click()
  await button(host, '撤销邀请').click()
  await expect(host.locator('.team-list')).toHaveCount(0)
  await cat.goto(url)
  await expect(cat.getByRole('alert')).toContainText('失效')
  await expect(bob.locator('.overview-grid')).toBeVisible()
  await button(bob, '设置').click()
  await expect(button(bob, /备份与导入/)).toHaveCount(0)
  await expect(button(bob, /支付方式/)).toHaveCount(0)
  await button(bob, /我的共享账本/).click()
  await bob.getByRole('link', { name: '退出当前账号' }).click()
  await expect(title(bob, '这顿饭，一起记')).toBeVisible()
  await bob.goBack()
  await expect(bob.locator('.entry-row')).toHaveCount(0)
})

test('two signed-in tabs preserve both new expenses and reject conflicting edits', async ({
  site,
  device,
}) => {
  const a = await device('owner', 1280, 920)
  const b = await device('owner', 375, 812)
  await Promise.all([sign(a, site.origin), sign(b, site.origin)])
  await Promise.all([home(a), home(b)])
  await Promise.all([expense(a, '不同设备早餐', '990'), expense(b, '第二份便当', '1300')])
  await Promise.all([button(a, '保存账目').click(), button(b, '保存账目').click()])
  for (const p of [a, b]) {
    await expect(row(p, '不同设备早餐')).toContainText('990')
    await expect(row(p, '第二份便当')).toContainText('1,300')
    await row(p, '第二份便当').click()
    await button(p, '编辑').click()
  }
  await a.locator('#amount').fill('1550')
  await b.locator('#amount').fill('1700')
  await button(a, '保存修改').click()
  await expect(a.getByRole('dialog').last()).toContainText('1,550')
  await closeSheet(a)
  // A background refresh may have already delivered the first edit. In that
  // case the editor blocks the stale draft before making an HTTP request.
  const statuses: number[] = []
  b.on('response', (r) => {
    if (r.url().endsWith('/api/edits')) statuses.push(r.status())
  })
  await button(b, '保存修改').click()
  const message = b.getByRole('dialog').last().getByRole('alert')
  await expect(message).toBeVisible()
  if (!statuses.length) await expect(message).toContainText('其他地方修改')
  else expect(statuses).toEqual([409])
  await expect(b.locator('#amount')).toHaveValue('1700')
  await a.reload()
  await home(a)
  await expect(row(a, '第二份便当')).toContainText('1,550')
  await a.goto(site.origin + '/#/history')
  await expect(a.getByRole('dialog').last()).toContainText('第二份便当')
})

test('small and large layouts, logout and private cache boundaries', async ({ site, device }) => {
  const host = await device('owner', 320, 690)
  await sign(host, site.origin)
  await home(host)
  for (const width of [320, 360, 375, 390, 406, 414, 768, 821, 900, 946, 1024, 1131, 1440]) {
    await host.setViewportSize({ width, height: 810 })
    await checkWidth(host)
  }
  await host.setViewportSize({ width: 320, height: 680 })
  await host.locator('.invite-shortcut').click()
  await expect(button(host, '生成邀请二维码')).toBeVisible()
  await checkWidth(host)
  await button(host, /专属码/).click()
  await checkWidth(host)
  await shot(host, 'invite-small')
  await closeSheet(host)
  await host.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
  const requests = await host.evaluate(async () => {
    const result: string[] = []
    for (const key of await caches.keys()) {
      for (const r of await (await caches.open(key)).keys()) result.push(r.url)
    }
    return result
  })
  expect(requests.length).toBeGreaterThan(0)
  expect(requests.some((x) => /api\/|auth|signin|ledger\.json|\/media\//.test(x))).toBe(false)
  await host.locator('.profile').click()
  await button(host, /已加入/).click()
  await host.getByRole('link', { name: '退出当前账号' }).click()
  await expect(title(host, '这顿饭，一起记')).toBeVisible()
  await host.goBack()
  await expect(title(host, '这顿饭，一起记')).toBeVisible()
  await expect(host.locator('.entry-row')).toHaveCount(0)
})

test('receipt recognition stays on the phone before submission', async ({
  site,
  device,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'OCR accuracy is tested for the production engine in Chromium')
  test.setTimeout(200000)
  const host = await device('owner')
  await sign(host, site.origin)
  await home(host)
  const unexpected: string[] = []
  host.on('request', (r) => {
    if (r.method() !== 'GET' || (/^https?:/.test(r.url()) && !r.url().startsWith(site.origin + '/')))
      unexpected.push(r.method() + ' ' + new URL(r.url()).pathname.slice(0, 70))
  })
  await button(host, '记一笔').click()
  await host.getByLabel('拍摄或选择小票').setInputFiles('data/media/receipts/mw8v39xlkp25c.jpg')
  await expect(host.locator('#scan-amount')).toHaveValue('682', { timeout: 158000 })
  expect(site.BUCKET.items.size).toEqual(0)
  expect(unexpected).toEqual([])
  await button(host, '填入账目').click()
  await expect(host.locator('#amount')).toHaveValue('682')
  expect(site.BUCKET.items.size).toEqual(0)
})

test('a saved mobile invitation scans after resizing and has a time zone and no profile details', async ({
  site,
  device,
}) => {
  const host = await device('owner')
  // Capture labels drawn on a test canvas, never a user's own invitations.
  await host.addInitScript(() => {
    const draw = CanvasRenderingContext2D.prototype.fillText
    const labels: string[] = []
    Object.assign(window, { ticketLabels: labels })
    CanvasRenderingContext2D.prototype.fillText = function (...args) {
      if (this.canvas.width === 960 && this.canvas.height === 1320) labels.push(args[0])
      return draw.call(this, ...args)
    }
  })
  const capture = async (label: string, url: string) => {
    const [download] = await Promise.all([
      host.waitForEvent('download'),
      host.getByRole('link', { name: '保存图片' }).click(),
    ])
    const file = await download.path()
    expect(download.suggestedFilename()).toBe('Onigiri-Invitation.png')
    const picture = sharp(file)
    expect(await picture.metadata()).toMatchObject({ width: 960, height: 1320, format: 'png' })
    if (process.env.TEST_TOG_SCREENSHOTS)
      await download.saveAs(join(process.env.TEST_TOG_SCREENSHOTS, label + '.png'))
    for (const width of [480, 320]) {
      const { data, info } = await picture
        .clone()
        .resize(width)
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true })
      expect(jsQR(new Uint8ClampedArray(data), info.width, info.height)?.data).toBe(url)
    }
  }
  await sign(host, site.origin)
  await home(host)
  await capture('personal-download', await invite(host, 'b', 'bob@example.org'))
  await closeSheet(host)
  await capture('group-download', await invite(host))
  const labels = await host.evaluate(() =>
    (window as Window & { ticketLabels?: string[] }).ticketLabels?.join(' '),
  )
  expect(labels).toContain('仅限本人使用一次')
  expect(labels).toContain('等管理员确认')
  expect(labels).toContain('UTC+09:00')
  expect(labels).not.toMatch(/@|成员二|\/join\//)
})

test('shared login, invite, approval and membership screens pass automatic accessibility checks', async ({
  site,
  device,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Axe rules run in Chromium')
  const host = await device('owner', 375, 812)
  const guest = await device('bob', 320, 690)
  const check = async (p: Page, label: string) => {
    const result = await new AxeBuilder({ page: p })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
    expect
      .soft(
        result.violations.map((v) => [v.id, v.nodes.map((n) => [n.target, n.failureSummary])]),
        label,
      )
      .toEqual([])
  }
  await host.emulateMedia({ reducedMotion: 'reduce' })
  await guest.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' })
  await host.goto(site.origin)
  await expect(title(host, '这顿饭，一起记')).toBeVisible()
  await check(host, 'login')
  await host.getByRole('link', { name: '使用 ChatGPT 登录' }).click()
  await home(host)
  await check(host, 'member overview')
  await host.locator('.invite-shortcut').click()
  await expect(button(host, '生成邀请二维码')).toBeVisible()
  await check(host, 'invite options')
  await button(host, '生成邀请二维码').click()
  const url = await codeFrom(host)
  await check(host, 'group QR')
  await sign(guest, url)
  await guest.getByLabel('你的昵称').fill('新朋友')
  await check(guest, 'guest request')
  await button(guest, '提交申请').click()
  await expect(title(guest, '已提交加入申请')).toBeVisible()
  await check(guest, 'pending request')
  await button(host, /加入申请/).click()
  await expect(host.locator('.team-request')).toHaveCount(1)
  await check(host, 'approval')
  await button(host, /已加入/).click()
  await expect(host.getByRole('link', { name: '退出当前账号' })).toBeVisible()
  await check(host, 'members')
})
