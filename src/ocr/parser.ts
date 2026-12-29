import type { Currency, Item } from '../types'
import type { Line } from './geometry'

export type Receipt = {
  date: string | null
  time: string | null
  title: string | null
  amount: number | null
  currency: Currency
  items: Pick<Item, 'name' | 'price'>[]
}

export interface ReceiptResult extends Receipt {
  text: string
  /** The receipt is still available for review, but it is not safe to prefill a charge. */
  notice?: 'unconfirmed' | 'credit' | 'zero' | 'currency'
  /** Mean recognition score, not a probability that the bill is correct. */
  confidence: number
  candidates: { amount: number; label: string; confidence: number; region?: Line['region'] }[]
}

function normalize(text: string) {
  return (
    text
      .normalize('NFKC')
      .trim()
      .replace(/\\(?=\s*\d)/g, '¥')
      .replace(/(\d)、(?=\d)/g, '$1,')
      .replace(/(\d)。(?=\d)/g, '$1.')
      .replace(/([\u3040-\u30ff\u4e00-\u9fff])\s+(?=[\u3040-\u30ff\u4e00-\u9fff])/g, '$1')
      .replace(/\s+/g, ' ')
      // Faint thermal print can split 計 into its radicals or lose the left stroke before a count.
      .replace(
        /^([小合総总])([言讠])十(?=\s*[¥\d(:])/,
        (_, prefix, side) => prefix + (side === '言' ? '計' : '计'),
      )
      .replace(/^([小合総])十(?=\s*\d+\s*点)/, '$1計')
      // 針/针 and 計/计 share their right radical. Narrow the repair to a
      // standalone currency-marked sum, keeping product names intact.
      .replace(/^合[針针](?=\s*(?:¥|JPY|CNY|RMB)\s*[\d,.]+\s*(?:円|元)?$)/i, '合計')
      // The lower strokes of a yen symbol sometimes disappear on a low-resolution price column.
      .replace(/(\d[x×]?\s+)[VY](?=\s*\d[\d,.]+\s*$)/i, '$1¥')
      // A faint comma may be recognized as a gap. Restrict this to marked prices to avoid joining quantities.
      .replace(/((?:¥|JPY|CNY|RMB)\s*\d{1,3}) (\d{3})(?!\d)/gi, '$1,$2')
      // OCR often joins the date and local time when there is no printed delimiter.
      .replace(/(\d{2,4}[./-]\d{1,2}[./-]\d\d)(?=\d\d?:\d\d)/g, '$1 ')
      .replace(/(20\d\d年)\s*(\d\d)月?\s*(\d\d)日?\s*(?=\d\d:\d\d)/g, '$1$2月$3日 ')
      .replace(/(20\d\d)(\d\d)(\d\d)\s*(?=\d\d:\d\d)/g, '$1-$2-$3 ')
      .replace(/[−–—]/g, '-')
  )
}

const pad = (n: number) => String(n).padStart(2, '0')
const datePattern =
  /(?:^|[^\d])(?:(2?0\d\d|\d\d)|(?:令和|R)(元|\d{1,2}))[年/.-](\d{1,2})[月/.-](\d{1,2})(?!\d)/i
const clockPattern = /(?:^|\D)([01]?\d|2[0-3])\s*[:時时]\s*([0-5]\d)(?!\d)/

function dateTime(lines: string[], today: string | undefined, electronic: boolean) {
  let date: string | null = null
  let time: string | null = null
  let priority = 0
  for (const [index, line] of lines.entries()) {
    if (
      /営業|open|定休|受付|ラストオーダー|有効期限|有效期|营业时间|\d:\d{2}\s*[~〜－ー-]\s*\d{1,2}:\d{2}|電話|tel|订单号/i.test(
        line,
      )
    )
      continue
    const m = line.replace(/\s*([年./月-])\s*/g, '$1').match(datePattern)
    const labeled = /(?:支付|付款|交易|消费|结账|下单)(?:时间|日期)/.test(line)
    const rank = labeled ? 3 : m ? 2 : 1
    if (m) {
      // Japanese era dates, two-digit years, and the occasionally clipped leading 2 in 20xx.
      const y = m[2] ? 2018 + (m[2] === '元' ? 1 : +m[2]) : 2000 + (+m[1] % 100)
      const d = `${y}-${pad(+m[3])}-${pad(+m[4])}`
      const iso = new Date(d)
      if (y < 2015 || (today && d > today) || isNaN(iso.getTime()) || !iso.toISOString().startsWith(d))
        continue
      if (!date || labeled) date = d
    }
    const t = line.match(clockPattern)
    if (t && rank > priority && !(electronic && !m && !labeled && index === 0)) {
      // Some tills place AM/PM directly against the last digit. Also
      // accept local-language clock prefixes and the 12 o'clock boundary.
      const hour = /(?:^|[^a-z])p\.?m\.?\b|下午|晚上|午後/i.test(line)
        ? (+t[1] % 12) + 12
        : /(?:^|[^a-z])a\.?m\.?\b|上午|凌晨|午前/i.test(line)
          ? +t[1] % 12
          : +t[1]
      time = `${pad(hour)}:${t[2]}`
      priority = rank
    }
    if (m && t && (!electronic || labeled)) break
  }
  return { date, time }
}

// Blurred digits in a time can be recognized as letters. Re-read the strip instead of substituting digits.
export const clockFragment = /\d[:：][\dA-Z]{2}(?![\dA-Z])/i

/** Only retry a strip that actually resembles a date. Never infer missing digits from the calendar. */
export function timestampStatus(raw: string) {
  const text = normalize(raw)
  const shaped = /(?:^|\D)\d{3,4}[年/.-]\d{1,2}[月/.-]\d{1,2}(?!\d)/.test(text)
  const fused = /\d{4,8}[/.-]\d{1,2}\s+\d{1,2}:\d{2}/.test(text)
  if (!shaped && !fused) return 'other'
  const { date, time } = dateTime([text], undefined, false)
  return date && (!clockFragment.test(text) || time) ? 'readable' : 'damaged'
}

const meta =
  /レシート|領収|明細|電話|\btel\b|〒|http|www|\d[ -]?\d{2,4}-\d{3,4}|登録番号|インボイス|毎度|ありがとう|いらっしゃい|日付|担当|レジ|No\.|伝票|発行|様|人数|テーブル|取引|カード|現金|PayPay|ポイント|点数|住所|丁目|東京都|本社|地址|欢迎|谢谢|小票|日期|时间|订单|桌号|单号|收银|营业|发票|商品名|税号|invoice|receipt|thank you|welcome|server|cashier|address/i
const paymentScreen =
  /微信支付|支付宝|[账帐]单详情|交易详情|支付成功|付款成功|交易成功|支付时间|付款时间|交易时间/
const merchant =
  /^(?:店名|店舗名|店铺名称|商户名称|门店名称|商家名称|商户全称|收款方|收款商户|交易对方)\s*[:：]?\s*(.*)$/
const paid =
  /实付|实际(?:支付|付款|收款)|已支付|支付金额|付款金额|收款金额|折后金额|お支払(?:い)?(?:金額|額|合計)?|決済金額|grand total|amount paid|total due/i
const total =
  /合[計计]|(?:総|总)[計计額额]|お会計|ご請求|お買上|ご利用(?:金)?額|支払金額|\btotal\b|总金额|应付|实收|应收|消费金额|结账金额|amount due|\bpaid\b/i
const subtotal = /小[計计]|sub[ -]?total/i
const change =
  /お釣|おつり|釣銭|預り|お預|ポイント|割引|値引|change|找零|优惠|折扣|抹零|退款|现金收款|^现金|^cash\b|一人様?当たり/i
const tax = /対[象旬]|对象|内消費|[内外][税稅]|[税稅][额額率]|消[费費][税稅](?!込)|\btax\b|\bvat\b/i
const inclusiveTax =
  /(?:\bincl(?:uded)?\.?\s*(?:tax|vat)|(?:tax|vat)\s*incl(?:uded)?\.?|消費[税稅]含む|\(\s*内[税稅](?:\s*\d+%)?\s*\))/gi

function storeName(lines: Line[]) {
  for (const [i, line] of lines.entries()) {
    const m = line.text.match(merchant)
    if (!m || line.confidence < 0.8) continue
    const title = m[1] || lines[i + 1]?.text
    if (
      title &&
      title.length <= 50 &&
      /\p{L}/u.test(title) &&
      !paymentScreen.test(title) &&
      !meta.test(title)
    )
      return title
  }
  // A short Latin logo and the brand below it may be two independent detection boxes.
  if (
    /^[A-Z]{2,4}$/.test(lines[0]?.text ?? '') &&
    /^[A-Z]{3,15}$/.test(lines[1]?.text ?? '') &&
    Math.min(lines[0].confidence, lines[1].confidence) > 0.95 &&
    !meta.test(lines[1].text)
  ) {
    return lines[0].text + ' ' + lines[1].text
  }
  let bestScore = 2
  let best: string | null = null
  for (const [i, { text: line, confidence }] of lines.slice(0, 10).entries()) {
    if (paid.test(line) || total.test(line) || subtotal.test(line)) break
    const title = line
      .replace(/^[^\p{L}\d]+|[^\p{L}\d)]+$/gu, '')
      .replace(/^(?:店名|商户名称|门店|商户)[: ]+/, '')
    if (
      confidence < 0.78 ||
      title.length < 2 ||
      title.length > 40 ||
      meta.test(line) ||
      paymentScreen.test(line) ||
      /店[舗铺][)章]|\d+-\d+-\d+|当前状态|商品说明|支付方式|付款方式|收款码|^完成$/.test(line) ||
      datePattern.test(line) ||
      /[:時]\s*\d|¥|円|\d{4}|\d{2,}$|\dF$/i.test(line) ||
      /^(?:料理|restaurant|cafe|bar|dining|kitchen|shop|store)$/i.test(title)
    )
      continue
    const letters = title.match(/\p{L}/gu)?.length ?? 0
    if (letters < 2) continue
    const suffix =
      /店|屋|亭|堂|館|馆|餐厅|食堂|ラーメン|寿司|すし|焼|カフェ|cafe|restaurant|酒場|居酒屋/i.test(title)
    const score = Math.min(12, letters * 2) + (suffix ? 10 : 0) - i * 1.8
    if (score > bestScore) {
      best = title
      bestScore = score
    }
  }
  return best
}

// Dots and commas can both stand for the thousands separator on Japanese receipts.
const numberPattern = /\d{1,3}(?:[,.]\s*\d{3})+(?:\.\d\d?)?|\d+(?:\.\d\d?)?/g
function prices(line: string) {
  const result: { index: number; value: number; marked: boolean; trailing: boolean }[] = []
  for (const m of line.matchAll(numberPattern)) {
    const before = line.slice(0, m.index)
    const after = line.slice(m.index + m[0].length)
    if (/^\s*[%点個名本人件份杯瓶盒皿枚回x×:/]/i.test(after)) continue
    const value = Number(m[0].replace(/\s/g, '').replace(/[,.](?=\d{3}(?:\D|$))/g, ''))
    if (value <= 0 || value >= 10000000) continue
    const marked =
      /(?:¥|(?:^|\s)Y|JPY|CNY|RMB)\s*$/i.test(before) || /^\s*(?:円|元|JPY|CNY|RMB)/i.test(after)
    const trailing = /^\s*(?:円|元|JPY|CNY|RMB)?\s*$/i.test(after)
    result.push({ index: m.index, value, marked, trailing })
  }
  return result
}

function paymentPrice(line: string) {
  const values = prices(line)
  return values.filter((v) => v.marked).at(-1) ?? values.at(-1)
}

const singlePrice = /^-?\s*(?:¥|JPY|CNY|RMB)?\s*[\d,. ]+\s*(?:元|円|JPY|CNY|RMB)?$/i
// レジ can be a till number or part of クレジット. Only accept a complete payment line.
const cardPayment =
  /^(?:(?:クレジット(?:カード)?|カード|電子マネー|PayPay)\s*)?(?:支払(?:い)?|払い|決済|ご利用額)\s*[: ]?\s*(?:¥|JPY)?\s*[\d,.]+\s*(?:円|JPY)?$/i
const walletPayment =
  /^(?:微信(?:支付)?|支付宝)(?:支付|付款)?\s*[: ]?\s*(?:¥|CNY|RMB)?\s*[\d,.]+\s*(?:元|CNY|RMB)?$/i
const otherCurrency =
  /[$€£₩]|\b(?:USD|EUR|GBP|KRW|HKD|TWD|AUD|CAD|SGD|THB|INR)\b|美元|美金|港币|港幣|欧元|台幣|台币|韓元|韩元/i
const incompleteStatus =
  /(?:^|交易状态|当前状态|订单状态|支付状态|付款状态)\s*[: ]?\s*(?:未(?:付款|支付)|待(?:支付|付款)|已关闭|取消支付|支付取消|未決済|未払い|not paid|payment pending|unpaid)\s*$/im
const creditStatus =
  /退款成功|已(?:全额|部分)?退款|已退回|交易关闭|已撤销|已取消|支付失败|付款失败|交易失败|收款成功|已收款|到账通知|入账成功|返金済|返品伝票|全額返金|取消済|^(?:返品|返金|取消|払い戻し|refund|void)\s*(?:[:¥$€£\d]|$)|\b(?:refunded|cancelled|canceled|payment declined|payment failed)\b/im
const zeroPrice = /^(?:金[额額])?\s*[:=]?\s*(?:¥|JPY|RMB|CNY)?\s*0+(?:\.0{1,2})?\s*(?:円|元)?$/i

// “割引合計” is the discount, whereas “割引後合計” is the final price.
// A tax total is not the same thing as a total that includes tax either.
function adjustment(text: string, label: RegExpMatchArray) {
  const prefix = text.slice(0, label.index).replace(inclusiveTax, '')
  return (
    tax.test(prefix) ||
    /^(?:方法|方式|回数|区分|番号|明細|数量|件数|点数|個数|人数|笔数|items?\b|qty\b|quantity\b|points?\b)/i.test(
      text.slice(label.index! + label[0].length).trim(),
    ) ||
    /(?:原价|定価|税抜|items?)\s*$/i.test(prefix) ||
    /(?:割引|値引|ポイント|优惠|折扣|退款|discounts?|savings?)(?:金额|金額|額|额|分)?\s*$/i.test(
      prefix,
    ) ||
    /^(?:合[計计]|total)\s*(?:割引|値引|优惠|折扣|discounts?|savings?)/i.test(text)
  )
}

// A minus sign on a wallet screen usually means a debit. The same sign
// directly after a printed total can indicate a return or a voided sale.
function paymentWarning(lines: string[], electronic: boolean): ReceiptResult['notice'] {
  const all = lines.join('\n')
  if (
    creditStatus.test(all) ||
    incompleteStatus.test(all) ||
    /(?:退款金额|返金(?:金額|額))\s*[: ]?\s*(?:¥|CNY|RMB|JPY)?\s*(?=\d*[1-9]|\d*\.\d*[1-9])/i.test(
      all,
    ) ||
    ((electronic || lines.length === 1) && /^\s*\+\s*¥?\s*[\d,.]+(?:\s*元)?\s*$/m.test(all))
  )
    return 'credit'
  if (
    !electronic &&
    /(?:合[計计]|总计|お会計|ご請求(?:金額)?|\btotal)\s*[:=]?\s*(?:[-▲△]\s*¥?|¥\s*[-▲△])\s*\d/i.test(all)
  )
    return 'credit'
  for (const [i, line] of lines.entries()) {
    const label = line.match(paid) ?? line.match(total)
    if (!label || adjustment(line, label) || subtotal.test(line)) continue
    const rest = line.slice(label.index! + label[0].length).trim()
    if (zeroPrice.test(rest || lines[i + 1] || '')) return 'zero'
  }
  return undefined
}

function paymentWeight(
  text: string,
  labeled: boolean,
  marked: boolean,
  electronic: boolean,
  cashChange: boolean,
) {
  const single = singlePrice.test(text)
  if (electronic && single && /^-/.test(text)) return 11
  if (cardPayment.test(text) || walletPayment.test(text)) return 7
  if (paid.test(text)) return 10
  // A cash receipt may call the tendered amount 实收, even when some of it was returned.
  if (/实收/.test(text)) return cashChange ? 6 : 9
  if (/应付|应收|amount due/i.test(text)) return 8.75
  if (/^(?:商品|菜品|消费前|折前)(?:合计|总计|总额|总金额)/.test(text)) return 6
  if (subtotal.test(text)) return 5
  if (labeled) return 8
  if (single) return 3
  return marked ? 2 : 0
}

function amounts(
  lines: Line[],
  currency: Currency,
  itemSum: number,
  electronic: boolean,
): Pick<ReceiptResult, 'amount' | 'notice' | 'candidates'> {
  type Candidate = ReceiptResult['candidates'][number] & { weight: number; seen: number }
  const candidates = new Map<number, Candidate>()
  const cashChange = lines.some((line) => /找零|找回/.test(line.text))
  for (const [i, { text, confidence }] of lines.entries()) {
    if (datePattern.test(text) || clockPattern.test(text)) continue
    const label = text.match(paid) ?? text.match(total)
    if (label && adjustment(text, label)) continue
    if (!label && !cardPayment.test(text) && (meta.test(text) || change.test(text) || tax.test(text)))
      continue
    const tail = label
      ? text
          .slice(label.index! + label[0].length)
          .replace(inclusiveTax, '')
          .split(change)[0]
          .split(tax)[0]
      : text
    let price = paymentPrice(tail),
      score = confidence,
      region = lines[i].region,
      source = text
    if (!price && label && !tax.test(text.replace(inclusiveTax, ''))) {
      const next = lines[i + 1]
      if (
        next &&
        singlePrice.test(next.text) &&
        !change.test(next.text) &&
        !tax.test(next.text) &&
        !meta.test(next.text) &&
        !datePattern.test(next.text) &&
        !clockPattern.test(next.text)
      ) {
        price = paymentPrice(next.text)
        region = next.region
        score = Math.min(score, next.confidence)
        source += ' ' + next.text
      }
    }
    if (!price) continue
    if (
      !label &&
      !price.marked &&
      /(?:订单号|单号|编号|伝票番号|レジ|電話|tel|No\.)[: ]*$/i.test(lines[i - 1]?.text ?? '')
    )
      continue
    const amount = currency === 'JPY' ? Math.round(price.value) : price.value
    if (amount <= 0) continue
    let weight = paymentWeight(source, !!label, price.marked, electronic, cashChange)
    if (!weight) continue
    if (price.marked) weight += 0.3
    const old = candidates.get(amount)
    if (!old || old.weight < weight) {
      candidates.set(amount, {
        amount,
        label: source,
        confidence: score,
        region,
        weight,
        seen: (old?.seen ?? 0) + 1,
      })
    } else old.seen++
  }
  const rank = (c: Candidate) =>
    c.weight + Math.min(1, c.seen * 0.3) + c.confidence + (Math.abs(c.amount - itemSum) < 0.005 ? 1 : 0)
  const found = [...candidates.values()]
  const confirmed = found.some((c) => c.weight >= 7)
  const ranked = found
    .filter((c) => !confirmed || c.weight >= 5 || Math.abs(c.amount - itemSum) < 0.005)
    .sort((a, b) => rank(b) - rank(a) || b.amount - a.amount)
    .slice(0, 5)
  const primary = ranked[0]
  if (!primary)
    return {
      amount: null,
      candidates: [],
      notice: lines.some((line) => otherCurrency.test(line.text)) ? 'currency' : undefined,
    }
  if (otherCurrency.test(primary.label)) return { amount: null, candidates: [], notice: 'currency' }
  const reconciled = itemSum > 0 && Math.abs(primary.amount - itemSum) < 0.005
  const croppedPrice =
    singlePrice.test(primary.label) &&
    ranked.length === 1 &&
    (!/^\s*\d+\s*$/.test(primary.label) ||
      (lines.length === 1 && !/^(?:19|20)\d\d$/.test(primary.label)))
  // A menu photo or a receipt with the bottom torn off still has excellent
  // OCR confidence. Neither the largest unit price nor a year is the bill.
  if (!confirmed && (subtotal.test(primary.label) || (!reconciled && !croppedPrice))) {
    return { amount: null, candidates: [], notice: 'unconfirmed' }
  }
  return {
    amount: primary.amount,
    candidates: ranked
      .filter((c) => !otherCurrency.test(c.label))
      .map(({ amount, label, confidence, region }) => ({ amount, label, confidence, region })),
  }
}

function items(lines: string[]) {
  const out: Receipt['items'] = []
  let lastName = ''
  for (const [index, line] of lines.entries()) {
    if (subtotal.test(line) || total.test(line) || paid.test(line) || tax.test(line)) break
    if (
      change.test(line) ||
      meta.test(line) ||
      datePattern.test(line) ||
      /\d:\s*\d\d|服务费|サービス料|service fee/i.test(line)
    ) {
      lastName = ''
      continue
    }
    const price = prices(line)
      .filter((v) => v.trailing)
      .at(-1)
    if (!price) {
      lastName = line
      continue
    }
    const prefix = line.slice(0, price.index)
    const description = prefix.trim().replace(/¥$/, '').trim()
    // A damaged subtotal can retain only part of its label. Require both an exact running
    // sum and another printed occurrence of that amount before skipping the row.
    if (
      out.length >= 2 &&
      /^(?:[小合総总]\p{L}{0,2}[計计]|[小合総总計计]\s*\d+\s*[点件])$/u.test(description) &&
      Math.abs(out.reduce((sum, item) => sum + item.price, 0) - price.value) < 0.005 &&
      lines.slice(index + 1).some((later) => prices(later).some((p) => p.value === price.value))
    )
      break
    const tokens = description.split(/\s+/)
    while (
      tokens.length &&
      /^(?:[@¥]?\d[\d,.]*[点x×]?|[x×]\d+|Y|JPY|CNY|RMB)$/i.test(tokens[tokens.length - 1])
    )
      tokens.pop()
    if (lastName && tokens.length === 1 && /^[A-Z\p{S}]?\d{2,}[A-Z]?[x×]?$/iu.test(tokens[0]))
      tokens.pop()
    const before = tokens.join(' ')
    // Two-line receipts often print the item name followed by "unit price x count    total".
    const name = (before || lastName).replace(/^[-|•*\s]+|[-|•*\s]+$/g, '')
    if (name.length <= 48 && /\p{L}/u.test(name) && (price.marked || /\s$/.test(prefix) || !prefix)) {
      out.push({ name, price: price.value })
    }
    lastName = ''
    if (out.length >= 40) break
  }
  return out.length >= 2 ? out : []
}

export function analyzeReceipt(raw: Line[], today: string): ReceiptResult {
  const lines = raw
    .map(({ text, confidence, region }) => ({ text: normalize(text), confidence, region }))
    .filter((v) => v.text)
  const texts = lines.map((v) => v.text)
  const all = texts.join('\n')
  const electronic = paymentScreen.test(all)
  const cn = /人民币|RMB|CNY|实付|应付|支付金额|付款金额|收款金额/i.test(all)
  const jp = /[ぁ-ヿ]|円|税込|令和|JPY|合計/i.test(all)
  // A cropped wallet amount may retain just the ¥ symbol and two decimal places.
  const cents = /(?:¥|^-?)\s*\d[\d,]*\.\d{1,2}(?![\d.])/m.test(all)
  const currency =
    cn || (!jp && (electronic || cents || /元|总计|合计|实收|应收/.test(all))) ? 'CNY' : 'JPY'
  const dishes =
    electronic && /账单详情|交易详情|当前状态|商户单号|交易单号/.test(all) ? [] : items(texts)
  const warning = paymentWarning(texts, electronic)
  const payment = warning
    ? { amount: null, notice: warning, candidates: [] }
    : amounts(
        lines,
        currency,
        dishes.reduce((s, v) => s + v.price, 0),
        electronic,
      )
  return {
    ...dateTime(texts, today, electronic),
    title: storeName(lines),
    ...payment,
    currency,
    items: payment.notice && payment.notice !== 'unconfirmed' ? [] : dishes,
    text: raw.map((v) => v.text).join('\n'),
    confidence: lines.reduce((s, v) => s + v.confidence, 0) / (lines.length || 1),
  }
}

export function parseReceipt(text: string, today: string): Receipt {
  const { date, time, title, amount, currency, items } = analyzeReceipt(
    text.split(/\r?\n/).map((text) => ({ text, confidence: 1 })),
    today,
  )
  return { date, time, title, amount, currency, items }
}

/** Dish prices can be reconciled only against a printed bill total without discounts. */
export function itemCheck(lines: Line[]) {
  const bill = analyzeReceipt(lines, new Date().toISOString().slice(0, 10))
  const primary = bill.candidates[0]
  if (!primary || !bill.items.length || !(total.test(primary.label) || paid.test(primary.label))) return
  if (/値引|割引|ポイント利用|クーポン|折扣|优惠|抹零|discount|coupon/i.test(bill.text)) return
  const prices = bill.items.map((item) => item.price)
  return { prices, total: primary.amount, sum: prices.reduce((s, v) => s + v, 0) }
}
