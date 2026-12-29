import AxeBuilder from '@axe-core/playwright'
import { test, expect, button, open, closeSheet } from './support'

test('core views meet automated WCAG A and AA checks', async ({ page }) => {
  test.setTimeout(160000)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await open(page)
  const check = async (label: string) => {
    const result = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
    const issues = result.violations.map((v) => [
      v.id,
      v.nodes.length,
      v.nodes.slice(0, 4).map((n) => [n.target, n.failureSummary]),
    ])
    expect.soft(issues, label).toEqual([])
  }
  await check('home')
  for (const title of ['账目', '结算', '统计']) {
    await page.getByRole('link', { name: title, exact: true }).click()
    await expect(page.locator('main h1')).toContainText(title)
    await check(title)
  }
  await button(page, '设置').click()
  await expect(page.locator('.settings-columns')).toBeVisible()
  await check('settings')
  await page.setViewportSize({ width: 375, height: 812 })
  await button(page, '记一笔').click()
  await expect(page.locator('#amount')).toBeVisible()
  await check('mobile editor')
  await closeSheet(page)
  await page.getByRole('link', { name: '总览' }).click()
  await expect(page.locator('.overview-grid')).toBeVisible()
  await check('mobile home')
})

for (const lang of ['zh', 'en']) {
  test('no horizontal page overflow across phone, tablet and desktop in ' + lang, async ({ page }) => {
    test.setTimeout(110000)
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: lang === 'en' ? 'dark' : 'light' })
    await page.addInitScript((value) => localStorage.setItem('fz.lang', value), lang)
    await open(page)
    const check = async (view: string) => {
      for (const width of [320, 375, 390, 600, 768, 821, 960, 1200, 1440]) {
        await page.setViewportSize({ width, height: width < 768 ? 800 : 960 })
        await page.evaluate(
          () =>
            new Promise<void>((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
            ),
        )
        const result = await page.evaluate(() => {
          const elements = [
            document.documentElement,
            ...document.querySelectorAll(
              '.sheet,.sheet-body,.page-head,.editor-heading,.hero-copy,.sheet-foot',
            ),
          ]
          return elements
            .filter((el) => el.scrollWidth - el.clientWidth > 2)
            .map((el) => [el.className, el.scrollWidth, el.clientWidth])
        })
        expect.soft(result, view + ' ' + width).toEqual([])
      }
    }
    const routes =
      lang === 'en' ? ['Overview', 'Entries', 'Settle', 'Insights'] : ['总览', '账目', '结算', '统计']
    for (const name of routes) {
      await page.getByRole('link', { name, exact: true }).click()
      await expect(page.locator('main h1')).toBeVisible()
      await check(name)
    }
    await button(page, lang === 'zh' ? '设置' : 'Settings').click()
    await expect(page.locator('.settings-columns')).toBeVisible()
    await check('settings')
    await page.keyboard.press('n')
    await page.locator('#amount').fill('99999')
    await check('editor')
  })
}
