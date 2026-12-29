// Opt in with RUN_RECEIPT_OCR=1 npm test -- tests/receipt.browser.test.ts.
// This suite runs real CPU inference, with no remote API or mocked OCR results.
import type { Browser, Page } from '@playwright/test'
import { existsSync, readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { build } from 'vite'
import { takePhoto, conditions } from './camera'
import { receiptAssets } from '../src/ocr/vite'

const real = [
  { file: 'mw8v39xlkp25c.jpg', date: '2026-11-09', time: '15:07', amount: 682, prices: [583, 99] },
  {
    file: 'mwbzd6g8rxekp.jpg',
    date: '2026-11-11',
    time: '19:31',
    amount: 26950,
    prices: [19200, 1880, 3300, 1060, 370, 400, 370, 370],
  },
  {
    file: 'mwhpol5x215oc.jpg',
    date: '2026-11-15',
    time: '19:46',
    amount: 23760,
    prices: [19800, 1320, 2640],
  },
  {
    file: 'mwyqxrsq37g4p.jpg',
    date: '2026-11-27',
    time: '17:54',
    amount: 6072,
    prices: [1078, 594, 572, 418, 418, 418, 1496, 1078],
  },
]

interface Sample {
  label: string
  width: number
  height: number
  angle: number
  light: number
  font: number
  dark?: boolean
  lines: string[]
}

function drawSample({ width, height, angle, light, font, lines, dark }: Sample) {
  const canvas = document.createElement('canvas')
  const pad = angle % 90 ? Math.ceil((height * Math.abs(Math.sin((angle * Math.PI) / 180))) / 2) + 18 : 0
  canvas.width = Math.abs(angle) === 90 ? height : width + pad * 2
  canvas.height = Math.abs(angle) === 90 ? width : height + pad * 2
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#815236'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.translate(canvas.width / 2, canvas.height / 2)
  ctx.rotate((angle * Math.PI) / 180)
  ctx.translate(-width / 2, -height / 2)
  const gradient = ctx.createLinearGradient(0, 0, width, height)
  const color = (rgb: number[]) => 'rgb(' + rgb.map((v) => Math.round(v * light)).join(',') + ')'
  gradient.addColorStop(0, color([250, 249, 242]))
  gradient.addColorStop(0.55, color([255, 255, 255]))
  gradient.addColorStop(1, color([210, 210, 213]))
  ctx.fillStyle = dark ? '#18191c' : gradient
  ctx.fillRect(0, 0, width, height)
  ctx.fillStyle = dark ? '#f6f6ff' : '#1e1d18'
  const step = (height - font * 4) / lines.length
  lines.forEach((line, i) => {
    const parts = line.split('|')
    const title = i === 0 && !line.includes(':')
    const big = line.startsWith('-')
    ctx.font =
      (title || big ? 'bold ' : '') +
      Math.round(font * (big ? 2 : title ? 1.3 : 1)) +
      'px "Noto Sans CJK SC", sans-serif'
    parts.forEach((p, j) => {
      ctx.textAlign = parts.length === 1 ? 'center' : j === 0 ? 'left' : 'right'
      ctx.fillText(
        p,
        parts.length === 1
          ? width / 2
          : j === 0
            ? font
            : font + ((width - 2 * font) * j) / (parts.length - 1),
        font * 2.2 + i * step,
      )
    })
  })
  return canvas.toDataURL('image/jpeg', 0.87)
}

const samples = [
  {
    label: 'Chinese paper',
    width: 800,
    height: 1000,
    angle: 0,
    light: 1,
    font: 32,
    lines: `锦城川菜馆（人民路店）
就餐小票
2026-12-28 18:35:16
桌号 A12
菜品  数量  单价  金额
宫保鸡丁|2|28.00|56.00
担担面|1|18.00|18.00
酸梅汤|3|6.50|19.50
合计|￥93.50
优惠|￥5.00
实付金额|￥88.50
现金|￥100.00
找零|￥11.50`.split('\n'),
    expect: { date: '2026-12-28', time: '18:35', currency: 'CNY', amount: 88.5, prices: [56, 18, 19.5] },
  },
  {
    label: 'Japanese dim',
    width: 740,
    height: 1090,
    angle: -7,
    light: 0.6,
    font: 28,
    lines: `武蔵ラーメン 渋谷店
営業時間 11:00〜22:00
2026年11月22日 19:04
醤油ラーメン|￥950
味噌ラーメン|￥1,050
焼き餃子|￥480
小計|￥2,480
消費税 10%|￥248
合計（税込）|￥2,728
お預かり|￥5,000
お釣り|￥2,272
毎度ありがとうございます`.split('\n'),
    expect: {
      date: '2026-11-22',
      time: '19:04',
      currency: 'JPY',
      amount: 2728,
      prices: [950, 1050, 480],
    },
  },
  {
    label: 'WeChat bill',
    width: 620,
    height: 1050,
    angle: 0,
    light: 1,
    font: 26,
    lines: `09:41
账单详情
南风茶社
-48.50
当前状态|支付成功
支付时间|2026年12月28日 14:21:58
商品|柚子茶
商户全称|南风茶社
支付方式|零钱
微信支付
交易单号|202612281420000001
商户单号|A0001388`.split('\n'),
    expect: { date: '2026-12-28', time: '14:21', currency: 'CNY', amount: 48.5, prices: [] },
  },
  {
    label: 'Alipay bill',
    width: 660,
    height: 1170,
    angle: 0,
    light: 1,
    font: 27,
    lines: `12:34
支付宝
交易成功
园区便利店
-128.90
付款方式|招商银行储蓄卡 (1234)
商品说明|日用百货
收款方|园区便利店
交易时间|2026-12-27 08:20:12
订单号|202612270800009812
商家订单号|P123456789`.split('\n'),
    expect: { date: '2026-12-27', time: '08:20', currency: 'CNY', amount: 128.9, prices: [] },
  },
  {
    label: 'Low resolution',
    width: 380,
    height: 540,
    angle: 5,
    light: 0.9,
    font: 17,
    lines: `菊水食堂
2026/11/10 12:34
手作り定食|￥800
ウーロン茶|￥240
合計|￥1,040
お預り|￥2,000
おつり|￥960`.split('\n'),
    expect: { date: '2026-11-10', time: '12:34', currency: 'JPY', amount: 1040, prices: [800, 240] },
  },
  {
    label: 'English on paper',
    width: 720,
    height: 970,
    angle: 13,
    light: 0.8,
    font: 30,
    lines: `Pine Cafe
2026/12/15 07:40
Black Coffee|JPY 450
Croissant|JPY 320
Subtotal|JPY 770
Tax|JPY 77
Grand Total|JPY 847
Cash|JPY 1000
Change|JPY 153`.split('\n'),
    expect: { date: '2026-12-15', time: '07:40', currency: 'JPY', amount: 847, prices: [450, 320] },
  },
  {
    label: 'Rotated Chinese 2K',
    width: 1440,
    height: 2000,
    angle: -15,
    light: 0.72,
    font: 58,
    lines: `青石火锅（朝阳店）
收银小票
消费时间 2026-12-25 13:32:09
麻辣锅底|1|78.00|78.00
鲜切黄牛肉|3|58.00|174.00
茉莉花茶|2|16.50|33.00
小计|￥285.00
优惠|￥25.00
实付|￥260.00
微信支付|￥260.00
谢谢惠顾`.split('\n'),
    expect: { date: '2026-12-25', time: '13:32', currency: 'CNY', amount: 260, prices: [78, 174, 33] },
  },
  {
    label: 'Cropped total',
    width: 520,
    height: 126,
    angle: 0,
    light: 1,
    font: 31,
    lines: `合計|￥ 5,628`.split('\n'),
    expect: { date: null, time: null, currency: 'JPY', amount: 5628, prices: [] },
  },
  {
    label: 'Alipay transaction',
    width: 745,
    height: 1140,
    angle: 0,
    light: 1,
    font: 32,
    lines: `08:14
支付宝账单
交易成功
春雨早餐
-16.50
当前状态|支付成功
商品说明|早餐套餐
付款时间|2026-12-16 08:13:01
实付金额|16.50 元
优惠|￥2.50
付款方式|支付宝余额
订单号|2026121608135660697`.split('\n'),
    expect: { date: '2026-12-16', time: '08:13', currency: 'CNY', amount: 16.5, prices: [] },
  },
  {
    label: 'WeChat dark',
    width: 580,
    height: 920,
    angle: 0,
    light: 1,
    font: 26,
    dark: true,
    lines: `19:31
微信支付
支付成功
￥ 90.00
收款方|滨江披萨
商品|意式火腿披萨
支付时间|2026-12-19 18:47:58
支付方式|零钱
交易单号|2026121918475889890`.split('\n'),
    expect: { date: '2026-12-19', time: '18:47', currency: 'CNY', amount: 90, prices: [] },
  },
  {
    label: 'Long receipt',
    width: 600,
    height: 1860,
    angle: 3,
    light: 0.9,
    font: 30,
    lines: `魚市場 食堂
東京都港区
TEL 03-6666-5555
2026年12月20日 11:30
お品代
まぐろ|￥800
中トロ|￥900
サーモン|￥700
野菜天ぷら|￥580
お茶|￥250
うどん|￥600
親子丼|￥650
あさり汁|￥200
ソフトドリンク|￥360
小計|￥5,040
消費税額|￥504
合計|￥5,544
現金|￥10,000
お釣り|￥4,456
ご来店ありがとうございます`.split('\n'),
    expect: {
      date: '2026-12-20',
      time: '11:30',
      currency: 'JPY',
      amount: 5544,
      prices: [800, 900, 700, 580, 250, 600, 650, 200, 360],
    },
  },
  {
    label: 'Japanese payment after using points',
    width: 790,
    height: 1010,
    angle: 3,
    light: 0.91,
    font: 32,
    lines: [
      '若葉食堂',
      '2026年10月05日 18:21',
      '海老天丼|￥1,750',
      'うどん|￥850',
      '合計|￥2,600',
      'ポイント利用|￥300',
      'お支払金額|￥2,300',
      'お支払方法|クレジットカード',
      'お支払回数|1回',
      'またのご来店をお待ちしております',
    ],
    expect: { date: '2026-10-05', time: '18:21', currency: 'JPY', amount: 2300, prices: [1750, 850] },
  },
  {
    label: 'Chinese voucher and change',
    width: 780,
    height: 915,
    angle: 0,
    light: 0.85,
    font: 32,
    lines: [
      '春日食堂',
      '2026-12-03 11:39',
      '红烧牛肉面|￥36.00',
      '桂花冰粉|￥9.00',
      '商品合计|￥45.00',
      '优惠券|￥8.00',
      '应付金额|￥37.00',
      '实收|￥50.00',
      '找零|￥13.00',
    ],
    expect: { date: '2026-12-03', time: '11:39', currency: 'CNY', amount: 37, prices: [36, 9] },
  },
  {
    label: 'Japanese inclusive tax on the same row',
    width: 840,
    height: 820,
    angle: 0,
    light: 0.96,
    font: 34,
    lines: [
      '桜カフェ',
      '2026/12/11 09:06',
      'サンドイッチ|￥880',
      'ミルクティー|￥660',
      'ご請求額|￥1,540（内税 ￥140）',
      '現金|￥2,000',
      'お釣り|￥460',
    ],
    expect: { date: '2026-12-11', time: '09:06', currency: 'JPY', amount: 1540, prices: [880, 660] },
  },
]

const orientations = [
  { ...samples[1], label: 'Japanese clockwise', angle: 90 },
  { ...samples[0], label: 'Chinese counterclockwise', angle: -90 },
  { ...samples[2], label: 'WeChat upside down', angle: 180 },
]

declare global {
  interface Window {
    receiptMedia: typeof import('../src/media')
  }
}

describe.runIf(process.env.RUN_RECEIPT_OCR === '1')(
  'production receipt worker on a Pages subpath',
  () => {
    let server: Server
    let browser: Browser
    let page: Page
    const unexpected: string[] = []
    const fetched: string[] = []
    beforeAll(async () => {
      const { chromium } = await import('@playwright/test')
      const bundle = await build({
        configFile: false,
        base: './',
        plugins: [receiptAssets()],
        logLevel: 'silent',
        build: {
          write: false,
          rolldownOptions: {
            input: 'src/media.ts',
            preserveEntrySignatures: 'strict',
            output: { entryFileNames: 'media.js' },
          },
        },
      })
      const output = Array.isArray(bundle) ? bundle[0] : bundle
      if (!('output' in output)) throw new Error('Build did not return assets')
      const files = new Map<string, string | Uint8Array>([
        [
          '/meal-ledger/',
          '<!doctype html><link rel="icon" href="data:,"><script type="module">window.receiptMedia=await import("./media.js")</script>',
        ],
      ])
      for (const file of output.output)
        files.set('/meal-ledger/' + file.fileName, file.type === 'chunk' ? file.code : file.source)
      for (const sample of real) {
        const path = 'data/media/receipts/' + sample.file
        files.set('/meal-ledger/' + path, readFileSync(path))
      }
      server = createServer((request, response) => {
        const path = request.url ?? ''
        const body = files.get(path)
        if (request.method !== 'GET' || body === undefined) {
          unexpected.push((request.method ?? '') + ' ' + path)
          response.writeHead(404).end()
          return
        }
        fetched.push(path)
        response.setHeader(
          'Content-Type',
          path.endsWith('/')
            ? 'text/html'
            : path.endsWith('.jpg')
              ? 'image/jpeg'
              : path.endsWith('js')
                ? 'text/javascript'
                : 'application/octet-stream',
        )
        // Exercise static hosts that decode .gz and hosts that serve it unchanged in the same build.
        if (path.endsWith('wasm.gz')) response.setHeader('Content-Encoding', 'gzip')
        response.setHeader('Cache-Control', 'max-age=600')
        response.end(body)
      })
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('Expected TCP listener')
      const origin = 'http://127.0.0.1:' + address.port
      browser = await chromium.launch({
        executablePath:
          process.env.CHROMIUM_PATH ||
          (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined),
      })
      page = await browser.newPage()
      await page.context().route(/^https?:\/\/(?!127\.0\.0\.1:)/, (route) => {
        unexpected.push(new URL(route.request().url()).origin)
        return route.abort()
      })
      await page.goto(origin + '/meal-ledger/')
      await page.waitForFunction(() => !!window.receiptMedia)
      expect(fetched.filter((p) => p.includes('/ocr/'))).toEqual([])
    }, 60000)

    afterAll(async () => {
      await browser?.close()
      server?.close()
      expect(unexpected).toEqual([])
    })

    async function scan(source: string) {
      return page.evaluate(async (url) => {
        const progress: number[] = []
        const result = await window.receiptMedia.recognizeReceipt(url, '2026-12-29', (p) =>
          progress.push(p),
        )
        if (progress.at(-1) !== 1 || progress.some((v, i) => i > 0 && v < progress[i - 1]))
          throw new Error('Invalid progress')
        if (!result.text || result.confidence <= 0 || result.confidence > 1)
          throw new Error('Incorrect result metadata')
        if (result.candidates[0]?.amount !== result.amount)
          throw new Error(`Missing candidate (${result.notice || 'none'})`)
        for (const candidate of result.candidates) {
          const r = candidate.region
          if (
            !r ||
            !(
              r.width > 0 &&
              r.height > 0 &&
              r.x >= 0 &&
              r.x <= 1 &&
              r.y >= 0 &&
              r.y <= 1 &&
              Number.isFinite(r.angle)
            )
          )
            throw new Error('Invalid receipt evidence coordinates')
        }
        const { date, time, amount, currency, items } = result
        return { date, time, amount, currency, prices: items.map((i) => i.price) }
      }, source)
    }

    it('rejects arbitrary remote sources and unreadable input before loading OCR, in both languages', async () => {
      const errors = await page.evaluate(async () => {
        const messages: string[] = []
        for (const [locale, source] of [
          ['zh', 'https://example.invalid/random.jpg'],
          ['en', 'data:image/jpeg;base64,AAAA'],
        ]) {
          localStorage.setItem('fz.lang', locale)
          try {
            await window.receiptMedia.ocr(source)
          } catch (error) {
            messages.push((error as Error).message)
          }
        }
        localStorage.removeItem('fz.lang')
        return messages
      })
      expect(errors).toEqual([
        expect.stringContaining('无法读取'),
        expect.stringContaining('Unable to read'),
      ])
      expect(fetched.filter((p) => p.includes('/ocr/'))).toEqual([])
    })

    it.each(real)(
      'reads the historical photo from $date',
      async ({ file, ...expected }) => {
        expect(await scan('./data/media/receipts/' + file)).toEqual({ ...expected, currency: 'JPY' })
      },
      120000,
    )

    // Model a second capture entirely in memory. A correct total and date here
    // do not imply that every printed item name was recognized correctly.
    it.each(
      conditions.flatMap((profile) => real.map((row) => ({ ...row, profile, label: profile.name }))),
    )(
      'reads $label photo from $date',
      async ({ file, date, time, amount, profile }) => {
        const source = await page.evaluate(takePhoto, { file, profile })
        const actual = await scan(source)
        expect(actual).toMatchObject({ date, time, amount, currency: 'JPY' })
        expect(actual.prices.reduce((total, price) => total + price, 0)).toBe(amount)
      },
      150000,
    )

    it.each([...samples, ...orientations])(
      'reads $label',
      async (sample) => {
        const source = await page.evaluate(drawSample, sample)
        expect(await scan(source)).toEqual(sample.expect)
      },
      120000,
    )

    it.each([
      {
        label: 'partial menu without a total',
        lines: ['横浜の食堂', '味噌ラーメン|￥980', '焼き餃子|￥380', '烏龍茶|￥280'],
        notice: 'unconfirmed',
      },
      {
        label: 'refunded payment',
        lines: [
          '微信支付',
          '账单详情',
          '+68.90',
          '当前状态|已全额退款',
          '商户全称|青松茶馆',
          '交易时间|2026-12-16 10:35',
        ],
        notice: 'credit',
      },
      {
        label: 'pending order',
        lines: [
          '交易详情',
          '尚未扣款',
          '付款金额|￥82.00',
          '当前状态|待支付',
          '商户全称|柳溪茶室',
          '交易时间|2026-12-15 19:00',
        ],
        notice: 'credit',
      },
      {
        label: 'fully discounted meal',
        lines: [
          '老街饭店',
          '菜品|金额',
          '回锅肉|38.00',
          '合计|￥38.00',
          '优惠|￥38.00',
          '实付金额|￥0.00',
        ],
        notice: 'zero',
      },
      {
        label: 'unsupported currency',
        lines: ['Orchard Kitchen', 'Garden Salad|USD 14.00', 'Soup|USD 4.95', 'Total|USD 18.95'],
        notice: 'currency',
      },
    ])(
      'does not suggest an expense for a $label',
      async ({ label, lines, notice }) => {
        const source = await page.evaluate(drawSample, {
          label,
          lines,
          width: 710,
          height: lines.length * 98 + 100,
          angle: 0,
          light: 0.95,
          font: 31,
        })
        const result = await page.evaluate(
          async (url) => window.receiptMedia.recognizeReceipt(url, '2026-12-29'),
          source,
        )
        expect(result.text.length).toBeGreaterThan(10)
        expect(result, result.text).toMatchObject({ amount: null, notice, candidates: [] })
      },
      120000,
    )

    it('resizes, centre crops and flattens transparency for image attachments', async () => {
      const actual = await page.evaluate(async () => {
        const canvas = document.createElement('canvas')
        canvas.width = 400
        canvas.height = 200
        const ctx = canvas.getContext('2d')!
        ctx.fillStyle = 'red'
        ctx.fillRect(0, 0, 100, 200)
        const blob = await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b!)))
        const file = new File([blob], 'sample.png', { type: blob.type })
        const image = new Image()
        image.src = await window.receiptMedia.resizeImage(file, { max: 128, square: true })
        await image.decode()
        ctx.drawImage(image, 0, 0)
        return [
          image.src.startsWith('data:image/jpeg;base64,'),
          image.width,
          image.height,
          ctx.getImageData(12, 24, 1, 1).data[1] > 248,
        ]
      })
      expect(actual).toEqual([true, 128, 128, true])
    })

    it('returns no invented information for a blank image', async () => {
      const result = await page.evaluate(() => {
        const image = document.createElement('canvas').toDataURL()
        return window.receiptMedia.recognizeReceipt(image, '2026-12-29')
      })
      expect(result).toMatchObject({
        text: '',
        confidence: 0,
        date: null,
        time: null,
        amount: null,
        title: null,
        items: [],
        candidates: [],
      })
    }, 60000)

    it('aborts live model work', async () => {
      const outcome = await page.evaluate(async (src) => {
        const stop = new AbortController()
        try {
          await window.receiptMedia.ocr(
            src,
            (p) => {
              if (p > 0) stop.abort()
            },
            stop.signal,
          )
          return 'completed'
        } catch (e) {
          return (e as Error).name
        }
      }, './data/media/receipts/' + real[0].file)
      expect(outcome).toBe('AbortError')
    }, 20000)
  },
)
