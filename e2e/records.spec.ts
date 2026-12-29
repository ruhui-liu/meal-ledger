import { test, expect, button, open } from './support'
import { allEntries, titleOf } from '../src/ledger'
import { parseLedger } from '../src/validation'
import original from '../data/ledger.json' with { type: 'json' }

test('the first batch has full monthly totals, searches offscreen records and scrolls through all entries in order', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await open(page, '#/bills')
  const book = parseLedger(original)
  const expected = allEntries(book).map((entry) => titleOf(entry, book, 'zh'))
  const rows = page.locator('.record-months .entry-row')
  await expect(rows).toHaveCount(16)
  await expect(page.locator('.filter-result')).toContainText('共 ' + expected.length + ' 条记录')
  const november = page.locator('.month-panel').filter({ hasText: '2026年11月' })
  await expect(november.locator('.counter')).toHaveText('18')
  await expect(november.locator('.month-expenses')).toContainText('135,406')
  await page.locator('.search-input input').fill('Excel 总账结转')
  await expect(rows).toHaveCount(3)
  await expect(rows.first()).toContainText('Excel')
  await button(page, '重置筛选').click()
  await expect(rows).toHaveCount(16)
  const more = page.locator('.load-more')
  for (let n = 16; n < expected.length; n += 16) {
    await more.evaluate((node) => node.scrollIntoView({ block: 'end', behavior: 'instant' }))
    await expect(rows).toHaveCount(Math.min(n + 16, expected.length), { timeout: 25000 })
  }
  await expect(more).toHaveCount(0)
  expect(await page.locator('.record-months .entry-title b').allTextContents()).toEqual(expected)
  await expect(november.locator('.month-expenses')).toContainText('135,406')
})

test('older clients can load more records with the keyboard without an observer', async ({ page }) => {
  await page.addInitScript(() =>
    Object.defineProperty(window, 'IntersectionObserver', { value: undefined }),
  )
  await open(page, '#/bills')
  const rows = page.locator('.record-months .entry-row')
  await expect(rows).toHaveCount(16)
  const more = button(page, '加载更多')
  await more.focus()
  await page.keyboard.press('Enter')
  await expect(rows).toHaveCount(32)
})
