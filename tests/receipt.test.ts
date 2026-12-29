import { describe, expect, it } from 'vitest'
import { ocr, parseReceipt, resizeImage } from '../src/media'
import { analyzeReceipt, itemCheck, timestampStatus } from '../src/ocr/parser'
import { decode, orientationSample } from '../src/ocr/engine'
import { detectBoxes, joinRows, turnBox, upright, type Box } from '../src/ocr/geometry'
import { detectorInput, localContrast, recognizerInput } from '../src/ocr/prepare'

const parse = (text: string) => parseReceipt(text, '2026-12-29')
const read = (text: string) =>
  analyzeReceipt(
    text.split('\n').map((text) => ({ text, confidence: 0.93 })),
    '2026-12-29',
  )

describe('receipt reading', () => {
  it('distinguishes a misread total from a product name that starts with the same glyphs', () => {
    expect(read('寿司 ￥420\n小計 ￥420\n合針 ￥462').amount).toBe(462)
    expect(read('合针套装 ￥360\n饼干 ￥40').amount).toBeNull()
  })
  it('uses a full card payment line when the total label is missing', () => {
    const result = read('餃子 ￥420\n拉麺 ￥890\n小計 ￥1,310\n口 ￥1,310\nクレジット支払 ￥1.310')
    expect(result.amount).toBe(1310)
    expect(result.candidates[0]?.label).toMatch(/クレジット支払/)
  })
  it('prefers the bill total over a partial card payment', () => {
    expect(read('カード支払 ￥400\n合計 ￥1,500').amount).toBe(1500)
  })
  it('does not use a till number or a payment reference as an expense', () => {
    expect(read('レジ 158\nクレジット支払番号 1378').amount).toBeNull()
  })

  it('recognizes a Japanese full-width receipt without treating tax, cash or change as the total', () => {
    const receipt = parse(`駅前食堂
営業時間 11:30〜21:00
２０２６年１１月３日 １９：３２：５８
しょうゆラーメン　￥１，１００
餃子　￥３００
小 計 ￥1,400
消費税 10%　￥140
合 計 （税込） ￥１，５４０
お預り ￥10,000
お釣り ￥8,460`)
    expect(receipt).toEqual({
      title: '駅前食堂',
      date: '2026-11-03',
      time: '19:32',
      amount: 1540,
      currency: 'JPY',
      items: [
        { name: 'しょうゆラーメン', price: 1100 },
        { name: '餃子', price: 300 },
      ],
    })
  })

  it('keeps a Chinese discount and the amount actually charged distinct', () => {
    const r = read(`成都面馆
时间：2026-07-20 8:03
红油抄手 2 15.00 30.00
冰粉 2 6.50 13.00
合计 43.00 元
优惠 5.50 元
实付：￥37.50
现金 ￥50
找零 ￥12.50`)
    expect(r).toMatchObject({
      currency: 'CNY',
      date: '2026-07-20',
      time: '08:03',
      amount: 37.5,
      title: '成都面馆',
    })
    expect(r.items).toEqual([
      { name: '红油抄手', price: 30 },
      { name: '冰粉', price: 13 },
    ])
    expect(r.candidates.map((c) => c.amount)).toEqual([37.5, 43])
    expect(r.candidates[0]).toMatchObject({ label: '实付:¥37.50', confidence: 0.93 })
    expect(r.text).toContain('实付：￥37.50')
    expect(r.confidence).toBeCloseTo(0.93)
  })

  it.each([
    ['味噌ラーメン ¥980\n焼き餃子 ¥380', 'unconfirmed'],
    ['雪の屋\nお弁当 ¥700\n小計 ¥700\n税額 ¥56', 'unconfirmed'],
    ['食堂\n2026\n11月24日', 'unconfirmed'],
    ['抹茶布丁 36元\n优惠合计 36元\n实付金额 ￥0.00', 'zero'],
    ['支付金额\n￥0.00\n合计 ￥199', 'zero'],
    ['微信支付\n账单详情\n商户全称 张家店\n+￥68.99\n当前状态 已全额退款', 'credit'],
    ['支付宝\n交易关闭\n交易金额 ￥29.50', 'credit'],
    ['微信支付\n+42.30\n商户名 良田店', 'credit'],
    ['炒飯 ￥960\n合計 -¥960', 'credit'],
    ['返品伝票\nお買上合計 ￥1880', 'credit'],
    ['DINER\nTOTAL $77.34\nCHANGE $2.66', 'currency'],
    ['Total 25.50 EUR', 'currency'],
  ])('does not prefill an unsafe payment for %s', (input, notice) => {
    expect(read(input)).toMatchObject({ notice, amount: null, candidates: [] })
  })

  it.each([
    ['炙り丼 ¥1,200\n値引合計 ¥750\n合計 ¥450', 450],
    ['合計 ¥880\n割引合計 ¥900', 880],
    ['折扣合计 18元\n优惠后实付 9元', 9],
    ['割引後合計 ¥830\n返品・交換は七日以内', 830],
    ['支付宝\n交易成功\n-22.00\n交易对方 冰城\n商家支持退款', 22],
    ['支付金额 -￥46.80\n交易时间 2026-11-07 09:03', 46.8],
    ['Discount total JPY 990\nGrand total JPY 500', 500],
    ['合計\n¥2,026', 2026],
    ['Total JPY 2026\nNo refunds', 2026],
    ['合计 58元\n优惠合计 0元\n实付金额 58元', 58],
    ['Soup ¥500\nTotal ¥500\nRefund policy available on request', 500],
    ['商品原价 USD 6\n支付金额 ￥42.77', 42.77],
  ])('distinguishes valid charges from adjustments in %s', (input, amount) => {
    const result = read(input)
    expect(result.amount).toBe(amount)
    expect(result.notice).toBeUndefined()
    expect(result.candidates.map((c) => c.amount)).toEqual([amount])
  })

  it('keeps a separately labelled tax total out of payment suggestions', () => {
    const r = read(
      '内税額合計 ￥135\n税额合計 ￥135\nTax total ¥135\n合計（税込） ¥1,485\nお預り ¥2,000',
    )
    expect(r.candidates.map((c) => c.amount)).toEqual([1485])
    expect(parse('合計税額 ￥135\nお預り ￥2,000').amount).toBeNull()
  })

  it('only checks price discrepancies against an explicit, undiscounted receipt total', () => {
    const lines = (...values: string[]) => values.map((text) => ({ text, confidence: 0.9 }))
    const food = ['珈琲 4220', '紅茶 ￥190']
    expect(itemCheck(lines(...food))).toBeUndefined()
    expect(itemCheck(lines(...food, '値引 ¥4,000', '合計 ￥410'))).toBeUndefined()
    expect(itemCheck(lines(...food, '合計 ￥410'))).toEqual({
      prices: [4220, 190],
      sum: 4410,
      total: 410,
    })
  })

  it('recognizes split total characters and faint yen symbols without double-counting a subtotal', () => {
    const r = parse(
      '浜の食堂\n味噌汁\nQ153x 2 V306\n焼き魚\n@720x 1 Y720\n小十 3点 ￥1,026\n合言十 ¥1,026',
    )
    expect(r).toMatchObject({
      amount: 1026,
      items: [
        { name: '味噌汁', price: 306 },
        { name: '焼き魚', price: 720 },
      ],
    })
    expect(parse('炒饭 25.00 元\n合讠十 ￥25.00')).toMatchObject({ currency: 'CNY', amount: 25 })
  })

  it.each(['合目計', '小 4点', '計4点'])(
    'checks damaged summary %s against the preceding dishes',
    (label) => {
      const r = parse('海老天\n©180× 2 ￥360\n味噌汁 ￥140\n' + label + ' ￥500\n合計 ￥500')
      expect(r.items).toEqual([
        { name: '海老天', price: 360 },
        { name: '味噌汁', price: 140 },
      ])
      expect(r.amount).toBe(500)
    },
  )

  it.each(['小籠包', '合鴨そば', '天丼', '計量カップ', '小時計'])(
    'keeps %s even when its price exactly matches the previous sum',
    (label) => {
      const r = parse('餃子 ¥280\n麦茶 ¥130\n' + label + ' ¥410\n合計 ¥820')
      expect(r.items.map((item) => item.price)).toEqual([280, 130, 410])
      expect(r.items[2].name).toBe(label)
    },
  )

  it('preserves a repeated dish price and an ambiguous quantity label without a matching sum', () => {
    const r = parse('寿司 ¥350\n寿司 ¥350\n小 2点 ¥200\n合計 ¥900')
    expect(r.items.map((item) => item.price)).toEqual([350, 350, 200])
  })

  it('flags unreadable calendar strips for a rescan while leaving phone numbers alone', () => {
    expect(timestampStatus('2025/04/0609:35')).toBe('readable')
    expect(timestampStatus('2025/14/06 09:35')).toBe('damaged')
    expect(timestampStatus('2025003/06 39:35')).toBe('damaged')
    expect(timestampStatus('2025/04/06 47:35')).toBe('damaged')
    expect(timestampStatus('2025/04/06 08:2O')).toBe('damaged')
    expect(timestampStatus('2025/04/06 08：S3')).toBe('damaged')
    expect(parse('2025/04/06 08：S3').time).toBeNull()
    expect(timestampStatus('0500-20-6211736')).toBe('other')
    expect(timestampStatus('¥5,200')).toBe('other')
  })

  it('retains item names with numbers in parentheses and the extended amount from the following line', () => {
    const receipt = parse(`木の葉亭
令和8年1月8日 18時05分
串焼き(1本)
@250x 3 ￥750
海鮮鍋(2〜3人前)
￥1,300 2点 ￥2,600
小計 5点 ￥3,350
合計
￥3.350
おつり ¥650`)
    expect(receipt).toMatchObject({ date: '2026-01-08', time: '18:05', amount: 3350, currency: 'JPY' })
    expect(receipt.items).toEqual([
      { name: '串焼き(1本)', price: 750 },
      { name: '海鮮鍋(2〜3人前)', price: 2600 },
    ])
  })

  it('reads English amounts and glued date/time while ignoring fees in dish totals', () => {
    const r = parse(`River Cafe
2026/11/1612:10
Soup JPY 850
Noodles JPY 2200
Sub Total JPY 3,050
Tax 10% JPY 305
Grand total JPY 3,355
Cash JPY 5,000
Change JPY 1,645`)
    expect(r).toMatchObject({
      title: 'River Cafe',
      date: '2026-11-16',
      time: '12:10',
      currency: 'JPY',
      amount: 3355,
    })
    expect(r.items.map((i) => i.price)).toEqual([850, 2200])
  })

  it.each([
    ['令和元年6月2日', '2019-06-02'],
    ['R8.12.03', '2026-12-03'],
    ['26/01/03', '2026-01-03'],
    ['2024-02-29', '2024-02-29'],
    ['2026-02-29', null],
    ['2026/12/31', null],
    ['2024-13-01', null],
    ['電話 03-2222-1111', null],
  ])('interprets %s as a valid past date only', (s, expected) => {
    expect(parse(s).date).toBe(expected)
  })

  it.each([
    [
      '09:41\n账单详情\n柚子茶\n-42.50\n商户全称 王家茶楼\n支付时间 2026年092915:40:31\n微信支付\n交易单号 123456789012',
      42.5,
      '王家茶楼',
      '2026-09-29',
      '15:40',
    ],
    [
      '12:03\n支付宝\n交易成功\n-128.90\n收款方\n南门书店\n付款时间 2026-12-2607:30\n订单号 123456789012',
      128.9,
      '南门书店',
      '2026-12-26',
      '07:30',
    ],
  ])(
    'uses the actual payment time and outgoing amount on a mobile payment screenshot',
    (input, amount, title, date, time) => {
      expect(parse(input)).toMatchObject({ amount, title, date, time, currency: 'CNY', items: [] })
    },
  )

  it('does not substitute an address or the device clock for missing information', () => {
    expect(parse('09:41\n账单详情\n支付成功\n店铺）武蔵野市1-3-8\n交易单号 99999999999')).toMatchObject({
      time: null,
      title: null,
      amount: null,
    })
  })

  it.each([
    ['合計 ￥1 200 内消費税 ￥109\n微信支付 ￥1,200', 1200, 'JPY'],
    ['实收 ￥100\n应收 ￥80\n找零 ￥20', 80, 'CNY'],
    ['合计 94.00 元\n优惠 10 元\n实收 84 元', 84, 'CNY'],
    ['合計 ￥1,400 消費稅 ￥127', 1400, 'JPY'],
    ['合计 2 990', 990, 'CNY'],
    ['￥ 45.20', 45.2, 'CNY'],
    ['−31.40', 31.4, 'CNY'],
    ['付款金额 17.50', 17.5, 'CNY'],
    ['2026.12.15\nTotal (incl. tax) ¥2,707', 2707, 'JPY'],
    ['Total (VAT included) JPY 644', 644, 'JPY'],
    ['合計 ￥３､５２０ 3件', 3520, 'JPY'],
    ['合計 ¥2。800 会員番号 785', 2800, 'JPY'],
  ])('resolves nearby prices in %s', (text, amount, currency) => {
    expect(parse(String(text))).toMatchObject({ amount, currency })
  })

  it('preserves the two-line Latin brand when the other branch label is unreadable', () => {
    const entry = analyzeReceipt(
      [
        { text: 'OAK', confidence: 0.99 },
        { text: 'KITCHEN', confidence: 0.99 },
        { text: 'ー口古支店', confidence: 0.5 },
        { text: '合計 990円', confidence: 0.99 },
      ],
      '2026-12-29',
    )
    expect(entry.title).toBe('OAK KITCHEN')
    expect(entry.amount).toBe(990)
  })

  it('leaves uncertain data blank and never infers a price from a date or phone number', () => {
    expect(parse('')).toEqual({
      date: null,
      time: null,
      title: null,
      amount: null,
      currency: 'JPY',
      items: [],
    })
    expect(parse('TEL 03-1234-5678\n2026/11/20 14:31\nお預り ¥20,000\nお釣り ¥5,500').amount).toBeNull()
    expect(parse('合計\n2026/11/17 12:35\n伝票番号\n123456').amount).toBeNull()
    expect(parse('订单号\n654321\n付款金额\n19:31').amount).toBeNull()
  })
})

describe('local OCR mechanics', () => {
  const box: Box = { x: 30, y: 20, width: 32, height: 12, angle: 0 }

  it.each([
    { forward: 0.94, reverse: 0.98, flipped: false, reads: 1 },
    { forward: 0.5, reverse: 0.91, flipped: true, reads: 2 },
    { forward: 0.71, reverse: 0.82, flipped: false, reads: 2 },
    { forward: 0.42, reverse: 0.62, flipped: false, reads: 2 },
  ])(
    'reuses the orientation batch for scores $forward vs $reverse',
    async ({ forward, reverse, flipped, reads }) => {
      const regions = Array.from({ length: 16 }, (_, i) => ({ ...box, width: 16 + i }))
      let count = 0
      const sample = await orientationSample(regions, async (batch) => {
        count++
        return batch.map((b) => ({ ...b, text: 'word', confidence: b.angle === 0 ? forward : reverse }))
      })
      expect(count).toBe(reads)
      expect(sample?.flipped).toBe(flipped)
      expect(sample?.words.map((w) => w.width)).toEqual([24, 25, 26, 27])
      expect(sample?.words.every((w) => w.angle === (flipped ? Math.PI : 0))).toBe(true)
      expect(regions.every((b) => b.angle === 0)).toBe(true)
    },
  )

  it('leaves a short receipt to one full recognition pass', async () => {
    expect(
      await orientationSample([box], async () => {
        throw new Error('Unexpected probe')
      }),
    ).toBeUndefined()
  })

  it('collapses repeated CTC classes while retaining duplicates separated by blanks', () => {
    const classes = [1, 1, 0, 1, 2, 2, 0]
    const p = new Float32Array(classes.length * 3)
    classes.forEach((v, i) => {
      p[i * 3 + v] = 0.9
    })
    const word = decode(p, ['', '8', '円'], box)
    expect(word.text).toBe('88円')
    expect(word.confidence).toBeCloseTo(0.9)
  })

  it('extracts distinct text regions and ignores sparse detector noise', () => {
    const image = { width: 64, height: 40 } as ImageData
    const p = new Float32Array(image.width * image.height)
    for (let i = 4; i < 10; i++) {
      p.fill(0.94, i * 64 + 4, i * 64 + 27)
      p.fill(0.91, i * 64 + 39, i * 64 + 51)
    }
    p[2044] = 0.95
    const boxes = detectBoxes(p, image.width, image.height, image)
    expect(boxes).toHaveLength(2)
    expect(boxes[0].x).toBeCloseTo(15.5)
    expect(boxes[0].width).toBeGreaterThan(23)
    expect(boxes[0].angle).toBeCloseTo(0)
  })

  it('aligns separated labels and amount columns on a rotated photograph', () => {
    const word = (x: number, y: number, text: string) => ({
      ...box,
      x,
      y,
      angle: Math.atan(-0.1),
      text,
      confidence: 0.94,
    })
    const lines = joinRows(
      [word(160, 18, '¥300'), word(160, 44, '¥650'), word(20, 58, '合計'), word(20, 32, 'お茶')],
      200,
      150,
    )
    expect(lines.map((v) => v.text)).toEqual(['お茶 ¥300', '合計 ¥650'])
  })

  it.each([1, -1, 2] as const)(
    'rotates sampling and reading order together by %i quarter turns',
    (turn) => {
      const measured = turnBox(box, turn)
      const fixed = upright({ ...measured, text: '42', confidence: 1 }, turn, { width: 100, height: 80 })
      expect(fixed.angle).toBeCloseTo(0)
      expect([fixed.width, fixed.height]).toEqual(turn === 2 ? [32, 12] : [12, 32])
      expect([fixed.x, fixed.y]).toEqual(turn === 1 ? [20, 70] : turn === -1 ? [60, 30] : [70, 60])
    },
  )

  it('prepares BGR inputs at detector stride and line height without a DOM canvas', () => {
    const image = { width: 64, height: 40, data: new Uint8ClampedArray(64 * 40 * 4) } as ImageData
    for (let i = 0; i < image.data.length; i += 4) image.data[i] = 255
    const det = detectorInput(image)
    expect(det.dims[2] % 32).toBe(0)
    expect(det.dims[3] % 32).toBe(0)
    const rec = recognizerInput(image, [box, box])
    expect(rec.dims.slice(0, 3)).toEqual([2, 3, 48])
    expect(rec.data[0]).toBe(-1)
    expect(rec.data[2 * 48 * rec.dims[3]]).toBe(1)
  })

  it('recovers faint ink independently of the paper brightness in each crop', () => {
    const data = new Float32Array(2 * 3 * 5 * 5)
    for (let plane = 0; plane < 6; plane++) {
      data.fill(plane < 3 ? -0.3 : 0.5, plane * 25, (plane + 1) * 25)
      data[plane * 25 + 12] -= 0.25
    }
    localContrast({ data, dims: [2, 3, 5, 5] }, 2, 3, 0.35)
    for (let i = 0; i < 75; i++) expect(data[i]).toBeCloseTo(data[i + 75])
    expect(data[0] - data[12]).toBeGreaterThan(0.65)
  })

  it('can abort before loading any model or reading a photo', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(ocr('', undefined, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('rejects non-photo uploads before trying to decode them', async () => {
    await expect(
      resizeImage(new File(['<svg/>'], 'wrong.svg', { type: 'image/svg+xml' })),
    ).rejects.toThrow()
  })
})
