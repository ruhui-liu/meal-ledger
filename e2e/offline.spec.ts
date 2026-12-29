import { test, expect, button, open, readyOffline, choose, closeSheet, search } from './support'

test('a private mobile install caches the canonical homepage despite index.html redirects', async ({
  page,
  context,
  origin,
}) => {
  origin.privateHost = true
  await page.setViewportSize({ width: 390, height: 844 })
  expect((await context.request.get(origin.url + 'manifest.webmanifest')).status()).toBe(401)
  await context.addCookies([{ name: 'test-session', value: 'active', url: origin.url, httpOnly: true }])
  await open(page, '', origin.url)
  await readyOffline(page)
  const shell = await page.evaluate(async () => {
    const name = (await caches.keys()).find((key) => key.startsWith('onigiri:/:shell:'))!
    const cache = await caches.open(name)
    const home = await cache.match(location.origin + '/')
    const manifest = await cache.match(new URL('./manifest.webmanifest', location.href))
    return {
      redirect: home?.redirected,
      status: home?.status,
      app: (await manifest?.json())?.short_name,
    }
  })
  origin.disconnected = true
  await context.setOffline(true)
  await page.reload()
  await expect(page.locator('.sum')).toHaveText('62,952')
  await page.goto(origin.url + 'index.html#/add')
  await expect(page.locator('#amount')).toBeVisible()
  expect(shell).toEqual({ redirect: false, status: 200, app: '饭团记' })
  await expect(page.locator('link[rel=manifest]')).toHaveAttribute('crossorigin', 'use-credentials')
})

test('static install, local entry, all lazy routes available after an offline reload', async ({
  page,
  context,
}) => {
  const models: string[] = []
  page.on('request', (req) => {
    if (req.url().includes('/ocr/')) models.push(req.url())
  })
  await open(page)
  await readyOffline(page)
  await expect(page.getByText('有新版本可用')).toHaveCount(0)
  expect(models).toEqual([])
  const manifest = await page.evaluate(
    async () =>
      await (await fetch((document.querySelector('link[rel=manifest]') as HTMLLinkElement).href)).json(),
  )
  expect(manifest.short_name).toBe('饭团记')
  expect(manifest.icons.some((item: { purpose: string }) => item.purpose === 'maskable')).toBe(true)
  await context.setOffline(true)
  await page.reload()
  await expect(page.locator('.sum')).toContainText('62,952')
  await button(page, '记一笔').click()
  await page.locator('#amount').fill('100+33')
  await page.locator('#place').fill('本地拉面')
  await choose(page, '付款人', '刘汝晖')
  await button(page, '保存账目').click()
  await expect(page.getByText('本地拉面', { exact: true })).toBeVisible()
  await page.reload()
  for (const title of ['账目', '结算', '统计']) {
    await page.getByRole('link', { name: title, exact: true }).click()
    await expect(page.locator('main h1')).toContainText(title)
  }
  await button(page, '设置').click()
  await button(page, /修改历史/).click()
  await expect(page.getByText(/记账.*本地拉面/)).toBeVisible()
  expect(models).toEqual([])
})

test('receipt review is local, cached for a second scan offline and only saves on confirmation', async ({
  page,
  context,
  baseURL,
}) => {
  test.setTimeout(220000)
  await page.setViewportSize({ width: 390, height: 844 })
  const external: string[] = []
  context.on('request', (req) => {
    if (req.url().startsWith('http') && new URL(req.url()).origin !== new URL(baseURL!).origin)
      external.push(req.url())
  })
  await open(page)
  await readyOffline(page)
  const scan = async () => {
    await button(page, '记一笔').click()
    await page.getByLabel('拍摄或选择小票').setInputFiles('data/media/receipts/mw8v39xlkp25c.jpg')
    await expect(page.locator('#scan-amount')).toHaveValue('682', { timeout: 92000 })
    await expect(page.locator('.scan-sheet input[type=date]')).toHaveValue('2026-11-09')
  }
  await scan()
  await expect(button(page, '查看小票金额原图')).toBeVisible()
  await expect(page.locator('.receipt-strip canvas')).toBeVisible()
  await page.locator('#scan-amount').fill('')
  await expect(button(page, '填入账目')).toBeDisabled()
  await page.locator('#scan-amount').fill('0.3')
  await expect(button(page, '填入账目')).toBeDisabled()
  await expect(page.locator('.review')).toContainText('整数日元')
  await page.locator('#scan-amount').fill('682')
  await page.getByRole('checkbox', { name: /按识别的/ }).check()
  await expect(page.getByLabel('菜价 1')).toHaveValue('583')
  await expect(page.getByLabel('菜价 2')).toHaveValue('99')
  await page.getByLabel('菜价 2').fill('80')
  await expect(page.locator('.review-items')).toContainText('请核对差额')
  await button(page, '裁剪').click()
  await expect(page.locator('.crop-area')).toBeVisible()
  await button(page, '取消裁剪').click()
  await expect(page.getByLabel('菜价 2')).toHaveValue('80')
  await closeSheet(page)
  await expect(page.locator('#amount')).toHaveValue('')
  await closeSheet(page)
  const cached = await page.evaluate(async () => {
    const key = (await caches.keys()).find((k) => k.includes(':models:'))
    return key ? (await (await caches.open(key)).keys()).map((k) => k.url) : []
  })
  expect(cached.some((url) => url.endsWith('recognition.onnx.gz'))).toBe(true)
  expect(cached.some((url) => url.endsWith('ort.wasm.gz'))).toBe(true)
  expect(cached.some((url) => url.endsWith('detection.ort.gz'))).toBe(true)
  await context.setOffline(true)
  await page.reload()
  await scan()
  await page.getByLabel('店名', { exact: true }).fill('食堂核对')
  await button(page, '填入账目').click()
  await expect(page.locator('#amount')).toHaveValue('682')
  await expect(page.locator('#place')).toHaveValue('食堂核对')
  await expect(page.locator('.receipt-thumb img')).toBeVisible()
  await choose(page, '付款人', '刘汝晖')
  await button(page, '保存账目').click()
  const keep = button(page, '仍然保存')
  await expect(keep.or(page.locator('.toast.success')).first()).toBeVisible()
  if (await keep.isVisible()) await keep.click()
  await expect(page.locator('.editor-sheet')).toHaveCount(0)
  await page.reload()
  await search(page, '食堂核对')
  await page.getByText('食堂核对', { exact: true }).first().click()
  await expect(page.getByRole('dialog').last().locator('.thumb img')).toBeVisible()
  expect(external).toEqual([])
})

test('a nested deployment can prepare and remove the offline scanner independently of ledger data', async ({
  page,
  context,
}) => {
  test.setTimeout(120000)
  await open(page, 'meal-ledger/#/settings')
  await readyOffline(page)
  await button(page, /小票识别/).click()
  await expect(button(page, /下载离线识别包/)).toBeVisible()
  await button(page, /下载离线识别包/).click()
  await expect(page.getByText('已可离线识别')).toBeVisible({ timeout: 45000 })
  await closeSheet(page)
  await context.setOffline(true)
  await page.reload()
  await button(page, /小票识别/).click()
  await expect(page.getByText('已可离线识别')).toBeVisible()
  await button(page, /移除离线识别包/).click()
  await button(page, '移除').click()
  await expect(button(page, /下载离线识别包/)).toBeVisible()
  await closeSheet(page)
  await page.getByRole('link', { name: '总览' }).click()
  await expect(page.locator('.sum')).toHaveText('62,952')
  const cacheNames = await page.evaluate(() => caches.keys())
  expect(cacheNames.some((name) => name.startsWith('onigiri:/meal-ledger/:shell:'))).toBe(true)
  expect(cacheNames.some((name) => name.startsWith('onigiri:/meal-ledger/:models:'))).toBe(false)
  await button(page, '记一笔').click()
  await page.getByLabel('拍摄或选择小票').setInputFiles('data/media/receipts/mw8v39xlkp25c.jpg')
  await expect(page.getByRole('alert')).toContainText('首次使用需要联网', { timeout: 30000 })
  await button(page, '仅附照片').click()
  await expect(page.locator('#amount')).toHaveValue('')
  await expect(page.locator('.receipt-thumb img')).toBeVisible()
  await closeSheet(page)
  await expect(page.locator('.sum')).toHaveText('62,952')
})

test('the scanner panel refreshes when a slow first install finishes', async ({ page }) => {
  await page.addInitScript(() => {
    const sw = navigator.serviceWorker
    const register = sw.register.bind(sw)
    const wait = new Promise<void>((resolve) =>
      window.addEventListener('resume-install', () => resolve(), { once: true }),
    )
    sw.register = async (...args) => {
      await wait
      return register(...args)
    }
  })
  await open(page, '#/settings')
  await button(page, /小票识别/).click()
  await expect(page.getByText(/离线缓存还没就绪/)).toBeVisible()
  await page.evaluate(() => window.dispatchEvent(new Event('resume-install')))
  await readyOffline(page)
  await expect(button(page, /下载离线识别包/)).toBeVisible()
  expect(await page.evaluate(() => caches.keys())).not.toContainEqual(
    expect.stringContaining(':models:'),
  )
  await closeSheet(page)
})
