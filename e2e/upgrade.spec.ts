import { test, expect, button, open, readyOffline, closeSheet, backups, downloadText } from './support'
import { statSync } from 'node:fs'
import type { Ledger } from '../src/types'

// Seed a previous installation without shipping the v1 app or touching a real browser profile.
test('upgrading preserves v1 offline edits, draft, identity and adjacent Pages caches', async ({
  page,
  context,
  origin,
}) => {
  await page.goto(origin.url + 'upgrade-fixture.html')
  await page.evaluate(async () => {
    const ledger = {
      version: 1,
      members: [
        { id: 'a', name: '春', short: '春' },
        { id: 'b', name: '夏', short: '夏' },
      ],
      bills: [],
      payments: [],
    }
    const bill = {
      id: 'old',
      date: '2026-12-11',
      amount: 700,
      currency: 'JPY',
      kind: 'meal',
      method: '现金',
      payer: 'a',
      meal: '午餐',
      title: '老店旧账',
      note: '',
      split: { mode: 'equal', members: ['a', 'b'] },
    }
    const draft = {
      at: Date.parse('2026-12-30T01:00:00Z'),
      f: { ...bill, date: '2026-12-30', title: '没写完的晚餐', amount: '2100/3', payerIds: ['b'] },
    }
    for (const [key, value] of Object.entries({
      'fz.local': ledger,
      'fz.pending': [{ op: { t: 'putBill', v: bill }, at: '2026-12-11T03:05:12Z', msg: '离线记账' }],
      'fz.config': { me: 'a' },
      'fz.draft': draft,
      'fz.prefs': { homeCur: 'JPY', lastCur: 'CNY' },
    })) {
      localStorage.setItem(key, JSON.stringify(value))
    }
    const cache = await caches.open('meal-ledger-v1')
    for (const key of ['./js/app.js?v=234', './another-app/js/app.js?v=234'])
      await cache.put(new URL(key, location.href).href, new Response('v1'))
    await cache.put(
      './data/media/receipts/previous.jpg',
      await fetch('./data/media/receipts/mw8v39xlkp25c.jpg'),
    )
    await cache.put('./data/ledger.json', new Response(JSON.stringify(ledger)))
    if ((await cache.keys()).length !== 4) throw new Error('Previous installation missing')
    // Control the transition explicitly. In ephemeral WebKit, navigating
    // with no service worker can evict all CacheStorage entries first.
    await navigator.serviceWorker.register('./sw.js')
  })
  await readyOffline(page)
  await open(page, '', origin.url)
  await readyOffline(page)
  await expect(page.locator('.sum')).toHaveText('700')
  await expect(button(page, '我的身份 · 春')).toBeVisible()
  await expect(page.locator('.entry-row')).toContainText('老店旧账')
  const keys = await page.evaluate(async () =>
    (await (await caches.open('meal-ledger-v1')).keys()).map((r) => new URL(r.url).pathname),
  )
  expect(keys.sort()).toEqual([
    '/another-app/js/app.js',
    '/data/ledger.json',
    '/data/media/receipts/previous.jpg',
  ])
  origin.disconnected = true
  await context.setOffline(true)
  const legacyImage = await page.evaluate(async () => {
    const r = await fetch('./data/media/receipts/previous.jpg')
    return [r.status, r.headers.get('content-type'), (await r.blob()).size]
  })
  expect(legacyImage).toEqual([
    200,
    'image/jpeg',
    statSync('data/media/receipts/mw8v39xlkp25c.jpg').size,
  ])
  origin.disconnected = false
  await context.setOffline(false)
  await button(page, '记一笔').click()
  await expect(page.getByText('已恢复上次的草稿')).toBeVisible()
  await expect(page.locator('#amount')).toHaveValue('2100/3')
  await expect(page.locator('#place')).toHaveValue('没写完的晚餐')
  await button(page, '保存账目').click()
  await expect(page.locator('.sum')).toHaveText('1,400')
  await page.reload()
  await expect(page.locator('.entry-row')).toHaveCount(2)
  await button(page, '记一笔').click()
  await expect(page.locator('#amount')).toHaveValue('')
  await closeSheet(page)
  await backups(page)
  const data: Ledger = JSON.parse(await downloadText(page, '导出原始账本 JSON'))
  expect(data.bills.map((b) => b.title)).toEqual(['老店旧账', '没写完的晚餐'])
  expect(data.bills.map((b) => b.payer)).toEqual(['a', 'a'])
  expect(data.members).toHaveLength(2)
})

test('a waiting update is opt-in and a saved draft survives the update', async ({ page }) => {
  await page.goto('./install.html')
  await page.evaluate(() =>
    navigator.serviceWorker.register('./installed-fixture.js').then(() => undefined),
  )
  await readyOffline(page)
  await open(page)
  await expect(page.getByText('有新版本可用')).toBeVisible({ timeout: 30000 })
  await button(page, '记一笔').click()
  await page.locator('#amount').fill('3940')
  await page.locator('#place').fill('更新中的草稿')
  await expect(page.locator('.draft-state')).toBeVisible()
  await closeSheet(page)
  await Promise.all([page.waitForEvent('load'), button(page, '刷新更新').click()])
  await expect(page.locator('.overview-grid')).toBeVisible()
  await expect(page.getByText('有新版本可用')).toHaveCount(0)
  expect(
    await page.evaluate(() => new URL(navigator.serviceWorker.controller!.scriptURL).pathname),
  ).toBe('/sw.js')
  await button(page, '记一笔').click()
  await expect(page.locator('#amount')).toHaveValue('3940')
  await expect(page.locator('#place')).toHaveValue('更新中的草稿')
})
