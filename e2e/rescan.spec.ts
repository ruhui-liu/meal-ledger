import { expect, button, test, open, closeSheet, backups, downloadText, choose } from './support'
import original from '../data/ledger.json' with { type: 'json' }

test('re-reading the partially covered Korean restaurant receipt retains manual fields and its single attachment', async ({
  page,
}) => {
  test.setTimeout(260000)
  await page.setViewportSize({ width: 390, height: 844 })
  const entry = original.bills.find((b) => b.photos?.includes('media/receipts/mwbzd6g8rxekp.jpg'))!
  await open(page, '#/edit/' + entry.id)
  await expect(page.locator('#amount')).toHaveValue('26950')
  const meal = button(page, /^餐别/)
  await expect(meal).toContainText(entry.meal!)
  // The printed time would normally suggest dinner. Make a different
  // manual selection so passing this assertion requires preserving it.
  await choose(page, '餐别', '夜宵')
  const photo = page.locator('.receipt-thumb img')
  const src = await photo.getAttribute('src')
  expect(src).toContain(entry.photos![0])
  await button(page, '识别').click()
  await expect(page.locator('#scan-amount')).toHaveValue('26950', { timeout: 160000 })
  await expect(page.locator('.scan-sheet input[type=date]')).toHaveValue('2026-11-11')
  const time = page.locator('.scan-sheet input[type=time]')
  await expect(time).toHaveValue('19:31')
  await expect(time).toHaveAttribute('readonly', '')
  await expect(page.locator('.receipt-strip canvas')).toBeVisible()
  await expect(button(page, '仅附照片')).toHaveCount(0)
  const place = page.getByLabel('店名', { exact: true })
  await expect(place).toHaveValue(entry.title)
  await button(page, /^改用识别名/).click()
  await expect(place).not.toHaveValue(entry.title)
  await button(page, /^恢复原店名/).click()
  await expect(place).toHaveValue(entry.title)
  await page.getByRole('checkbox', { name: /按识别的 8 项/ }).check()
  const prices = [19200, 1880, 3300, 1060, 370, 400, 370, 370]
  for (const [i, value] of prices.entries()) {
    await expect(page.getByLabel('菜价 ' + (i + 1), { exact: true })).toHaveValue(String(value))
  }
  await expect(page.locator('.review-items')).toContainText('与实付一致')
  await button(page, '填入账目').click()
  await expect(button(page, '按菜分')).toHaveAttribute('aria-pressed', 'true')
  await expect(meal).toContainText('夜宵')
  await expect(page.locator('#place')).toHaveValue(entry.title)
  await expect(photo).toHaveCount(1)
  await expect(photo).toHaveAttribute('src', src!)
  await button(page, '撤销填入').click()
  await expect(button(page, '平均分')).toHaveAttribute('aria-pressed', 'true')
  await expect(photo).toHaveAttribute('src', src!)
  await expect(meal).toContainText('夜宵')
  await choose(page, '餐别', entry.meal!)
  await closeSheet(page)
  await expect(page.locator('.editor-sheet')).toHaveCount(0)
  await backups(page)
  const exported = JSON.parse(await downloadText(page, '导出原始账本 JSON'))
  expect(JSON.stringify(exported) === JSON.stringify(original)).toBe(true)
})
