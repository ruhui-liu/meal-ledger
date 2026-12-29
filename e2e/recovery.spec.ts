import { test, expect, open, button, choose, closeSheet, backups, downloadText } from './support'
import type { Ledger } from '../src/types'

test('an interrupted commit restores the draft, an interrupted cleanup never duplicates the expense', async ({
  page,
}) => {
  test.setTimeout(190000)
  const name = '草稿中断测试'
  const amount = page.locator('#amount')
  const place = page.locator('#place')
  await open(page)
  await button(page, '记一笔').click()
  await amount.fill('2400/3')
  await place.fill(name)
  await choose(page, '付款人', '刘汝晖')
  await expect(page.locator('.draft-state')).toBeVisible()

  // Fail the ledger transaction itself. All reads, autosaves and the UI
  // still run through the real IndexedDB implementation.
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args) {
      const result = put.apply(this, args)
      if (this.transaction.db.name === 'meal-ledger-v2' && this.name === 'documents') {
        IDBObjectStore.prototype.put = put
        this.transaction.abort()
      }
      return result
    }
  })
  await button(page, '保存账目').click()
  await expect(page.getByRole('alert')).toContainText('存储')
  await page.reload()
  await expect(page.locator('.sum')).toHaveText('62,952')
  await button(page, '记一笔').click()
  await expect(amount).toHaveValue('2400/3')
  await expect(place).toHaveValue(name)

  // Next let the ledger commit, but simulate a browser closing before its
  // separate draft cleanup transaction finishes. The reload removes the hook.
  await page.evaluate(() => {
    const remove = IDBObjectStore.prototype.delete
    IDBObjectStore.prototype.delete = function (key) {
      const result = remove.call(this, key)
      if (this.transaction.db.name === 'onigiri-drafts' && this.name === 'entries') {
        IDBObjectStore.prototype.delete = remove
        sessionStorage.setItem('interrupted-cleanup', 'yes')
        this.transaction.abort()
      }
      return result
    }
  })
  await button(page, '保存账目').click()
  await expect(page.locator('.editor-sheet')).toHaveCount(0)
  expect(await page.evaluate(() => sessionStorage.getItem('interrupted-cleanup'))).toBe('yes')
  await page.reload()
  await expect(page.locator('.sum')).toHaveText('63,752')
  await button(page, '记一笔').click()
  await expect(amount).toHaveValue('')
  await expect(place).toHaveValue('')
  await closeSheet(page)
  await backups(page)
  const parsed: Ledger = JSON.parse(await downloadText(page, '导出原始账本 JSON'))
  expect(parsed.bills.filter((bill) => bill.title === name).map((bill) => bill.amount)).toEqual([800])
})
