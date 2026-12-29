import { test, expect, button, open, choose, closeSheet, search, downloadText, backups } from './support'
import type { Ledger } from '../src/types'
import { sharesOf } from '../src/calc'
import type { Page } from '@playwright/test'

const chooseParticipants = async (page: Page, people: string[]) => {
  const group = page.getByRole('group', { name: '参与分摊', exact: true })
  for (const chip of await group.locator('button[aria-pressed]').all()) {
    const name = (await chip.innerText()).trim().split('\n').pop()!
    if (((await chip.getAttribute('aria-pressed')) === 'true') !== people.includes(name))
      await chip.click()
  }
}
test('new expense autosaves a draft, validates, persists, detects duplicates, edits, and deletes', async ({
  page,
}) => {
  await open(page)
  await page.keyboard.press('n')
  await page.locator('#amount').fill('1/0')
  await button(page, '保存账目').click()
  await expect(page.getByRole('alert')).toContainText('金额')
  await page.locator('#amount').fill('９００+125')
  await page.locator('#place').fill('回归测试寿司')
  await choose(page, '付款人', '刘汝晖')
  await expect(page.locator('.draft-state')).toBeVisible()
  await closeSheet(page)
  await page.reload()
  await button(page, '记一笔').click()
  await expect(page.getByText('已恢复上次的草稿')).toBeVisible()
  await expect(page.locator('#amount')).toHaveValue('９００+125')
  await expect(page.locator('#place')).toHaveValue('回归测试寿司')
  await button(page, '保存账目').click()
  const row = page.locator('.entry-row').filter({ hasText: '回归测试寿司' })
  await expect(row).toContainText('1,025')
  await row.click()
  await button(page, '再记一笔').click()
  await button(page, '保存账目').click()
  await expect(page.getByText('可能已经记过了')).toBeVisible()
  await button(page, '取消').click()
  await closeSheet(page)
  await button(page, '编辑').click()
  await page.locator('#amount').fill('880')
  await button(page, '保存修改').click()
  await expect(page.getByRole('dialog').last()).toContainText('880')
  await button(page, '删除').click()
  await page.locator('.confirm .btn.danger').click()
  await expect(row).toHaveCount(0)
  await page.reload()
  await expect(page.locator('.overview-grid')).toBeVisible()
  await page.keyboard.press('Control+k')
  await page.locator('.search-sheet input').fill('回归测试寿司')
  await expect(page.getByText('没有匹配的账目')).toBeVisible()
})

test('multi-payer and by-item split with proportional service charges, verified in downloaded ledger', async ({
  page,
}) => {
  await open(page)
  await button(page, '记一笔').click()
  await page.locator('#amount').fill('1100')
  await page.locator('#place').fill('手作点心')
  await button(page, '多人付款').click()
  const payers = page.getByRole('group', { name: '选择付款人' })
  await payers.getByText('刘汝晖').click()
  await payers.getByText('王韬').click()
  await page.getByLabel('刘汝晖 付款金额').fill('600')
  await expect(page.getByLabel('王韬 付款金额')).toHaveAttribute('placeholder', '500')
  await chooseParticipants(page, ['刘汝晖', '王韬'])
  await button(page, '按菜分').click()
  await page.getByLabel('菜名 1').fill('茶')
  await page.getByLabel('菜价 1').fill('300')
  await page.getByRole('group', { name: '谁吃了第 1 项' }).getByText('刘汝晖').click()
  await button(page, /加.*菜/).click()
  await page.getByLabel('菜名 2').fill('点心')
  await page.getByLabel('菜价 2').fill('700')
  await page.getByRole('group', { name: '谁吃了第 2 项' }).getByText('王韬').click()
  await button(page, /查看每人分摊/).click()
  await expect(page.locator('.split-preview')).toContainText('330')
  await expect(page.locator('.split-preview')).toContainText('770')
  await button(page, '保存账目').click()
  await expect(page.getByText('手作点心', { exact: true })).toBeVisible()
  await backups(page)
  const d: Ledger = JSON.parse(await downloadText(page, '导出原始账本 JSON'))
  const bill = d.bills.find((b) => b.title === '手作点心')!
  expect(bill.split.mode).toBe('items')
  expect(bill.payers).toEqual([
    { id: 'rh', amount: 600 },
    { id: 't', amount: 500 },
  ])
  expect(sharesOf(bill)).toEqual({ rh: 330, t: 770 })
})

test('filters, matching entries, date range and stats drill-down', async ({ page }) => {
  await open(page)
  await button(page, 'JPY · 切换为CNY').click()
  await expect(page.locator('.sum')).toHaveText('2,621.30')
  await button(page, '上个月').click()
  await expect(page.locator('.month-current')).toContainText('2026年11月')
  await button(page, '下个月').click()
  await page.locator('.hero-foot').click()
  await expect(page.locator('.entry-row')).toHaveCount(7)
  await button(page, '更多筛选').click()
  await choose(page, '按币种筛选', 'CNY')
  await expect(page.locator('.entry-row')).toHaveCount(2)
  await page.locator('.search-input input').fill('火焰山')
  await expect(page.locator('.entry-row')).toHaveCount(1)
  await page.getByRole('link', { name: '统计' }).click()
  await button(page, /^选择时间/).click()
  await page.getByLabel('开始日期').fill('2026-12-01')
  await page.getByLabel('结束日期').fill('2026-11-30')
  await expect(button(page, '应用日期')).toBeDisabled()
  await page.getByLabel('结束日期').fill('2026-12-31')
  await button(page, '应用日期').click()
  await expect(page.locator('.metric-grid')).toContainText('62,952')
  await button(page, '分币种').click()
  await expect(page.locator('.metric-grid')).toContainText('36,730')
  await expect(page.locator('.metric-grid')).toContainText('1,093.43')
  await page.locator('.metric-grid button').click()
  await expect(page.locator('.entry-row')).toHaveCount(7)
})

test('a simplified all-member settlement clears every currency, and undo removes the entire group', async ({
  page,
}) => {
  await open(page, '#/balances')
  const rows = page.locator('.due-row')
  const before = await rows.count()
  expect(before).toBeGreaterThan(0)
  await button(page, '简化转账').click()
  await button(page, '人民币').click()
  await button(page, '核对并结清全部').click()
  await expect(button(page, '确认已结清')).toBeDisabled()
  await page.getByRole('checkbox', { name: /我已核对/ }).check()
  await button(page, '确认已结清').click()
  await expect(page.getByText('已全部结清')).toBeVisible()
  await button(page, '两两抵消').click()
  for (const option of ['日元', '分币种']) {
    await button(page, option).click()
    await expect(rows).toHaveCount(0)
  }
  await page.getByRole('link', { name: '账目' }).click()
  await page.locator('.entry-row').first().click()
  await button(page, '撤销结算').click()
  await page.locator('.confirm .btn.danger').click()
  await page.getByRole('link', { name: '结算' }).click()
  await expect(rows).toHaveCount(before)
})

test('search opens an existing entry and canceled changes do not get persisted', async ({ page }) => {
  await open(page)
  await search(page, '九年十班')
  await expect(page.locator('.search-sheet .entry-row').first()).toContainText('3,380')
  await page.locator('.search-sheet .entry-row').first().click()
  await button(page, '编辑').click()
  await page.locator('#place').fill('放弃输入')
  await closeSheet(page)
  await button(page, '放弃修改').click()
  await expect(page.getByRole('dialog').last()).toContainText('九年十班')
})
