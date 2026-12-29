import { test, expect, button, open, closeSheet } from './support'

test('undoing a scanned bill restores the prior amount, split, attachment and saved draft', async ({
  page,
}) => {
  test.setTimeout(220000)
  await page.setViewportSize({ width: 375, height: 812 })
  await open(page)
  await button(page, '记一笔').click()
  await page.locator('#amount').fill('500+93')
  await page.locator('#place').fill('手填的店名')
  await button(page, '按比例').click()
  const ratio = page.getByLabel('刘汝晖 按比例', { exact: true })
  await ratio.fill('2')
  await button(page, '备注与照片').click()
  await page.getByLabel('备注', { exact: true }).fill('先保留这个版本')
  await page
    .getByLabel('添加照片', { exact: true })
    .setInputFiles('data/media/receipts/mwhpol5x215oc.jpg')
  const attachments = page.locator('.receipt-thumb img')
  await expect(attachments).toHaveCount(1)
  const first = await attachments.first().getAttribute('src')

  await page.getByLabel('拍摄或选择小票').setInputFiles('data/media/receipts/mw8v39xlkp25c.jpg')
  await expect(page.locator('#scan-amount')).toHaveValue('682', { timeout: 125000 })
  await page.getByRole('checkbox', { name: /按识别的/ }).check()
  await page.getByLabel('店名', { exact: true }).fill('本次扫描结果')
  await button(page, '填入账目').click()
  await expect(page.locator('#amount')).toHaveValue('682')
  await expect(page.locator('#place')).toHaveValue('本次扫描结果')
  await expect(button(page, '按菜分')).toHaveAttribute('aria-pressed', 'true')
  await expect(attachments).toHaveCount(2)

  await button(page, '撤销填入').click()
  const restored = async () => {
    await expect(page.locator('#amount')).toHaveValue('500+93')
    await expect(page.locator('#place')).toHaveValue('手填的店名')
    await expect(button(page, '按比例')).toHaveAttribute('aria-pressed', 'true')
    await expect(ratio).toHaveValue('2')
    await expect(page.getByLabel('备注', { exact: true })).toHaveValue('先保留这个版本')
    await expect(attachments).toHaveCount(1)
    expect((await attachments.first().getAttribute('src')) === first).toBe(true)
    await expect(button(page, '撤销填入')).toHaveCount(0)
  }
  await restored()
  await closeSheet(page)
  await page.reload()
  await button(page, '记一笔').click()
  await expect(page.getByText('已恢复上次的草稿')).toBeVisible()
  await restored()
})

test('pasting or dropping a screenshot opens a local review without overwriting the form', async ({
  page,
}) => {
  await open(page)
  await button(page, '记一笔').click()
  const amount = page.locator('#amount')
  await amount.fill('108+6')
  const fire = (type: 'paste' | 'dragover' | 'drop', count: number) =>
    amount.evaluate(
      async (field, { type, count }) => {
        const data = new DataTransfer()
        if (count) {
          const image = await (await fetch('./data/media/receipts/mw8v39xlkp25c.jpg')).blob()
          for (let i = 0; i < count; i++)
            data.items.add(new File([image], 'copy-' + i + '.jpg', { type: 'image/jpeg' }))
        } else data.setData('text/plain', '180+42')
        // Browser automation cannot populate the user's system clipboard. Mimic
        // the file list supplied by an explicit paste or drag gesture.
        const event = new Event(type, { bubbles: true, cancelable: true })
        Object.defineProperty(event, type === 'paste' ? 'clipboardData' : 'dataTransfer', {
          value: data,
        })
        return field.dispatchEvent(event)
      },
      { type, count },
    )

  expect(await fire('paste', 0)).toBe(true)
  await expect(page.locator('.scan-sheet')).toHaveCount(0)
  expect(await fire('dragover', 2)).toBe(false)
  await expect(page.locator('.receipt-drop')).toBeVisible()
  expect(await fire('drop', 2)).toBe(false)
  await expect(page.locator('.receipt-drop')).toHaveCount(0)
  await expect(page.getByRole('alert')).toContainText('一次识别一张')
  expect(await fire('paste', 1)).toBe(false)
  await expect(page.locator('.scan-sheet')).toBeVisible()
  await closeSheet(page)
  await expect(amount).toHaveValue('108+6')
  await expect(page.locator('.receipt-thumb')).toHaveCount(0)
  expect(await fire('drop', 1)).toBe(false)
  await button(page, '仅附照片').click()
  await expect(page.locator('.receipt-thumb img')).toHaveCount(1)
  await expect(amount).toHaveValue('108+6')
  await button(page, '还款').click()
  expect(await fire('paste', 1)).toBe(true)
  await expect(page.locator('.scan-sheet')).toHaveCount(0)
})
