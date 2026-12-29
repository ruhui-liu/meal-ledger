import { test, expect, button, open, backups, downloadText, closeSheet, readyOffline } from './support'
import { readFileSync } from 'node:fs'
import type { Ledger } from '../src/types'
import original from '../data/ledger.json' with { type: 'json' }

test('a private install can export its unopened original receipts and payment codes while offline', async ({
  page,
  context,
  origin,
}) => {
  await open(page, '', origin.url)
  await readyOffline(page)
  origin.disconnected = true
  await context.setOffline(true)
  await page.reload()
  await expect(page.locator('.sum')).toHaveText('62,952')
  await backups(page)
  const copy: Ledger = JSON.parse(await downloadText(page, '下载完整备份'))
  const check = (ref: string, image?: string) => {
    expect(
      !!image && Buffer.from(image.split(',')[1], 'base64').equals(readFileSync('data/' + ref)),
    ).toBe(true)
  }
  for (const expense of original.bills) {
    expense.photos?.forEach((ref, i) =>
      check(ref, copy.bills.find((b) => b.id === expense.id)?.photos?.[i]),
    )
  }
  for (const member of original.members) {
    for (const [name, ref] of Object.entries(member.qr ?? {}))
      check(ref, copy.members.find((m) => m.id === member.id)?.qr?.[name])
  }
})

test('full backup embeds original files, rejects broken JSON, restores in a separate empty ledger, and undo is selective', async ({
  page,
}) => {
  await open(page)
  await backups(page)
  const raw = await downloadText(page, '导出原始账本 JSON')
  const full = await downloadText(page, '下载完整备份')
  const csv = await downloadText(page, '导出 CSV 明细')
  const copy: Ledger = JSON.parse(full)
  const data: Ledger = JSON.parse(raw)
  expect(copy.bills).toHaveLength(original.bills.length)
  expect(data.payments).toHaveLength(original.payments.length)
  expect(copy.members).toHaveLength(original.members.length)
  expect(full).not.toContain('media/qr/')
  expect(full).not.toContain('media/receipts/')
  expect(full).not.toContain('fz.config')
  const images = [
    ...copy.members.flatMap((m) => Object.values(m.qr || {})),
    ...copy.bills.flatMap((b) => b.photos || []),
  ]
  expect(images.length).toBeGreaterThanOrEqual(7)
  expect(images.every((src) => /^data:image\/(jpeg|png|webp);base64,/.test(src))).toBe(true)
  expect(csv.startsWith('\uFEFF')).toBe(true)
  expect(csv).toContain('"实际抵扣"')
  await closeSheet(page)
  await button(page, /切换和管理账本/).click()
  await button(page, '新建账本').click()
  await page.getByLabel('账本名称').fill('备份校验')
  await page.getByRole('checkbox').uncheck()
  await button(page, '创建并打开').click()
  await expect(page.locator('.book-title')).toHaveText('备份校验')
  await expect(page.locator('.first-meal')).toContainText('今天和谁一起吃饭')
  await backups(page)
  const restore = async (text: string) =>
    page
      .locator('.backup-panel input[type=file]')
      .setInputFiles({ name: 'test.json', mimeType: 'application/json', buffer: Buffer.from(text) })
  await restore('{"members":false}')
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(button(page, '确认替换')).toHaveCount(0)
  await restore(full)
  await expect(page.getByText('替换当前账本？')).toBeVisible()
  await button(page, '取消').click()
  await expect(page.locator('.backup-panel .setting-inset')).toContainText('0 名成员')
  await restore(full)
  await button(page, '确认替换').click()
  await expect(page.locator('.backup-panel')).toHaveCount(0)
  await page.reload()
  await backups(page)
  const restored: Ledger = JSON.parse(await downloadText(page, '下载完整备份'))
  expect(restored.members).toEqual(copy.members)
  expect(restored.bills).toEqual(copy.bills)
  expect(restored.payments).toEqual(copy.payments)
  await closeSheet(page)
  await button(page, /修改历史/).click()
  await button(page, '撤销').click()
  await button(page, '确认撤销').click()
  await expect(page.locator('.revision-list .manage-row')).toHaveCount(2)
  await closeSheet(page)
  await button(page, /切换和管理账本/).click()
  await button(page, /^日常聚餐/).click()
  await expect(page.locator('.sum')).toHaveText('62,952')
  await button(page, /切换账本/).click()
  await button(page, /归档 备份校验/).click()
  await button(page, '归档').click()
  await expect(button(page, /恢复 备份校验/)).toBeVisible()
  await button(page, /恢复 备份校验/).click()
  await expect(button(page, /归档 备份校验/)).toBeVisible()
})

test('local profile, appearance, app language and rate calculator work through reload', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await open(page, '#/settings')
  await button(page, /选择我的身份/).click()
  await button(page, '刘汝晖').click()
  await expect(button(page, '我的身份 · 刘汝晖')).toBeVisible()
  await button(page, /汇率换算/).click()
  await page.getByLabel('汇率日期').fill('2026-12-29')
  await page.getByLabel('换算金额').fill('10000')
  await expect(page.locator('.rate-converter output')).toContainText('412.28')
  await button(page, '交换币种').click()
  await expect(page.locator('.rate-converter output')).toContainText('10,000')
  await closeSheet(page)
  await button(page, '外观').click()
  await button(page, '深色').click()
  await button(page, '抹茶').click()
  await closeSheet(page)
  await button(page, 'English').click()
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-resolved', 'dark')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'mint')
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  await expect(button(page, 'My profile · 刘汝晖')).toBeVisible()
  await page.getByRole('link', { name: 'Overview' }).click()
  await expect(page.locator('.hero')).toContainText('Spent this month')
  await button(page, 'Hide amounts').click()
  await expect(page.locator('.sum')).toHaveText('••••')
  await expect(page.locator('.hero')).not.toContainText('2,621.30')
})

test('manage payment methods and members, including safe hiding and removing only unused profiles', async ({
  page,
}) => {
  await open(page, '#/settings')
  await button(page, /支付方式/).click()
  await page.getByLabel('新支付方式').fill('交通卡')
  await button(page, '添加').click()
  await button(page, '保存').click()
  await button(page, /成员与收款码/).click()
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /刘汝晖/ })
    .click()
  await expect(button(page, '删除成员')).toHaveCount(0)
  await expect(page.locator('.code-thumb')).toHaveCount(3)
  await closeSheet(page)
  await button(page, '新增成员').click()
  await page.getByLabel('姓名或昵称').fill('新朋友')
  await page.getByLabel('简称').fill('PY')
  await button(page, '保存成员').click()
  await button(page, /新朋友/).click()
  await page.getByRole('checkbox', { name: /隐藏成员/ }).check()
  await button(page, '保存成员').click()
  await expect(page.locator('.people-list').last()).toContainText('新朋友')
  await button(page, /新朋友/).click()
  await button(page, '删除成员').click()
  await button(page, '删除').click()
  await expect(button(page, /新朋友/)).toHaveCount(0)
  await closeSheet(page)
  await page.reload()
  await button(page, /支付方式/).click()
  await expect(button(page, '移除 交通卡')).toBeVisible()
})

test('two local tabs see committed changes without overwriting one another during an edit', async ({
  page,
  context,
}) => {
  await open(page)
  const second = await context.newPage()
  await open(second)
  const row = (tab: typeof page) => tab.locator('.entry-row').filter({ hasText: '九年十班' }).first()
  const startEdit = async (tab: typeof page) => {
    await row(tab).click()
    await button(tab, '编辑').click()
    await expect(tab.locator('#amount')).toBeVisible()
  }
  await startEdit(page)
  await page.locator('#amount').fill('3333')
  await button(page, '保存修改').click()
  await expect(row(second)).toContainText('3,333')
  await closeSheet(page)
  await startEdit(page)
  await startEdit(second)
  await second.locator('#amount').fill('3900')
  await page.locator('#amount').fill('3500')
  await button(page, '保存修改').click()
  await expect(page.locator('.detail-sheet')).toContainText('3,500')
  await expect(second.locator('#amount')).toHaveValue('3900')
  await button(second, '保存修改').click()
  await expect(second.getByRole('alert')).toContainText(/修改|冲突/)
  await closeSheet(second)
  await button(second, '放弃修改').click()
  await closeSheet(second)
  await expect(row(second)).toContainText('3,500')
  await second.reload()
  await expect(row(second)).toContainText('3,500')
  await second.close()
})
