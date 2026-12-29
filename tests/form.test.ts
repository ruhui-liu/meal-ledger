import { verifyHistory } from './legacy'
import { readFileSync } from 'node:fs'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Preferences } from '../src/context'
import {
  billError,
  debtsPairwise,
  flows,
  netByMember,
  pairBalance,
  paymentError,
  setRateTable,
  sharesOf,
  stats,
} from '../src/calc'
import {
  contributions,
  draftKey,
  duplicates,
  initialForm,
  loadDraft,
  makeRecord,
  manualRate,
  readAmount,
  shouldRound,
  updateDraft,
  type Form,
} from '../src/editor/form'
import { matchSettlement, paymentBalance } from '../src/editor/Payment'
import { settlementPayments } from '../src/settlement'
import { isBill, today, type Transaction } from '../src/ledger'
import { parseLedger } from '../src/validation'
import type { Bill, Ledger, Payment } from '../src/types'

const preferences: Preferences = {
  homeCur: 'JPY',
  lastCur: 'JPY',
  balScope: 'all',
  balMode: 'split',
  balAlgo: 'pair',
  statsMode: 'split',
  showNext: 'on',
}
const original = parseLedger(
  JSON.parse(readFileSync(new URL('../data/ledger.json', import.meta.url), 'utf8')),
)
const rates = JSON.parse(readFileSync(new URL('../data/rates.json', import.meta.url), 'utf8')).rates
const sample: Ledger = {
  version: 1,
  members: ['a', 'b', 'c', 'd'].map((id) => ({
    id,
    name: id,
    short: id.toUpperCase(),
    inactive: id === 'd',
  })),
  bills: [],
  payments: [],
  methods: ['现金'],
}
const editor = (entry?: Transaction, d = sample) =>
  initialForm(
    d,
    'a',
    preferences,
    { kind: 'editor', id: entry?.id, type: !entry || isBill(entry) ? 'bill' : 'payment' },
    entry,
  )
const bill = (patch: Partial<Form> = {}) =>
  makeRecord({ ...editor(), amount: '1000', ...patch }, false, 'a') as Bill
const payment = (patch: Partial<Form> = {}) =>
  makeRecord({ ...editor(), amount: '1000', from: 'a', to: 'b', ...patch }, true, 'a') as Payment

afterEach(() => {
  setRateTable({})
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function reopenLedger(d: Ledger) {
  function edit(row: Transaction) {
    if (!isBill(row) && row.settlementGroup) return row
    const next = makeRecord(editor(row, d), !isBill(row), 'editor', row)
    expect(next).toStrictEqual(row)
    expect(isBill(next) ? billError(next) : paymentError(next)).toBeNull()
    if (isBill(row) && row.kind !== 'carry') {
      const copy = initialForm(d, 'a', preferences, { kind: 'editor', copy: row.id }, row)
      const duplicated = makeRecord(copy, false, 'a') as Bill
      expect(billError(duplicated), row.id).toBeNull()
      expect(duplicated.split.rounding).toBe('minor')
    }
    return next
  }
  return parseLedger({ ...d, bills: d.bills.map(edit), payments: d.payments.map(edit) })
}

describe('existing ledger in the editor', () => {
  it('reopens and saves every original entry without any content, timestamp or balance drift', () => {
    setRateTable(rates)
    const before = JSON.stringify(original)
    const edited = reopenLedger(original)
    expect(edited).toStrictEqual(original)
    expect(JSON.stringify(original)).toBe(before)
    expect(stats(edited)).toEqual(stats(original))
    expect(flows(edited)).toEqual(flows(original))
    for (const mode of ['split', 'JPY', 'CNY'] as const) {
      expect(netByMember(edited, mode)).toEqual(netByMember(original, mode))
      expect(debtsPairwise(edited, mode)).toEqual(debtsPairwise(original, mode))
    }
  })

  // Optional deeper check for a full clone. Ordinary CI and source archives need no Git history.
  if (process.env.MEAL_LEDGER_FORM_HISTORY === '1') {
    it(
      'reopens the original ledger history and matches v1 totals, shares and outstanding debts',
      { timeout: 120000 },
      () => {
        const counts = verifyHistory((original) => {
          const data = parseLedger(original)
          const reopened = reopenLedger(data)
          expect(reopened).toStrictEqual(data)
          return reopened
        })
        expect(counts).toEqual({ records: 3154, revisions: 99 })
      },
    )
  }

  it('retains historical automatic rates and imported metadata when only the note changes', () => {
    const entry = {
      ...bill(),
      rateSource: 'ECB',
      rate: 0.042619,
      rateDate: '2026-05-26',
      date: '2026-05-26',
      split: { mode: 'amount' as const, members: ['b', 'c'], values: { b: 1.2, c: 2.5 }, custom: 42 },
      amount: 1000.35,
      title: ' 居酒屋 ',
      note: '旧备注',
      custom: { v: 42 },
    }
    const edited = makeRecord({ ...editor(entry), note: '新备注' }, false, 'new', entry)
    expect(edited).toEqual({ ...entry, note: '新备注', updatedAt: expect.any(String) })
    const moved = makeRecord({ ...editor(entry), date: '2026-05-27' }, false, 'new', entry)
    expect(moved).not.toHaveProperty('rate')
    expect(moved).not.toHaveProperty('rateDate')
    expect(moved).not.toHaveProperty('rateSource')
  })

  it('round-trips long custom rates, tiny ratio weights and explicit legacy repayment credits', () => {
    const entry = {
      ...bill(),
      rateSource: 'manual',
      rate: 0.042619123456789,
      split: { mode: 'ratio' as const, members: ['a', 'b'], values: { a: 0.0000001, b: 1.2 } },
    }
    const form = editor(entry)
    expect(form.values.a).toBe('0.0000001')
    expect(manualRate(form.rate!)).toBe(entry.rate)
    expect(makeRecord(form, false, 'other', entry)).toStrictEqual(entry)
    const sent = { ...payment({ currency: 'CNY', cross: true }), creditAmount: 21345.67 }
    const revised = makeRecord({ ...editor(sent), note: '复核' }, true, 'other', sent)
    expect(revised).toEqual({ ...sent, note: '复核', updatedAt: expect.any(String) })
    const changed = makeRecord({ ...editor(sent), amount: '16.88' }, true, 'other', sent)
    expect(changed).not.toHaveProperty('creditAmount')
    expect(changed).toHaveProperty('creditCurrency', 'JPY')
  })

  it('isolates editable arrays from the source and preserves nested co-payer and dish metadata', () => {
    const entry = {
      ...bill(),
      payers: [
        { id: 'b', amount: 300, card: 'first' },
        { id: 'a', amount: 700 },
      ],
      photos: ['media/receipts/abc.jpg'],
      split: {
        mode: 'items' as const,
        members: ['a', 'b'],
        items: [{ name: '串', price: 1000, members: ['a'], custom: 'value' }],
      },
    }
    const form = editor(entry)
    expect(makeRecord(form, false, 'other', entry)).toStrictEqual(entry)
    form.members.pop()
    form.items[0].members.push('b')
    form.photos.pop()
    expect(entry.split.members).toEqual(['a', 'b'])
    expect(entry.split.items[0].members).toEqual(['a'])
    expect(entry.photos).toHaveLength(1)
  })
})

describe('new and copied bills', () => {
  it('uses active defaults for a new bill while preserving hidden members on older records', () => {
    expect(editor().members).toEqual(['a', 'b', 'c'])
    const fresh = initialForm(
      sample,
      'd',
      { ...preferences, lastMembers: ['b', 'd', 'missing'] },
      { kind: 'editor' },
    )
    expect(fresh.members).toEqual(['b'])
    expect(fresh.payerIds).toEqual([])
    const entry: Bill = {
      ...bill({ members: ['a', 'd'], payerIds: ['d'] }),
      photos: [],
      payers: [{ id: 'd', amount: 1000 }],
    }
    const form = editor(entry)
    expect(form.multi).toBe(false)
    expect(form.members).toEqual(['a', 'd'])
    expect(makeRecord(form, false, 'a', entry)).toStrictEqual(entry)
  })

  it('copies an old fractional bill as a new expense with current precision and independent metadata', () => {
    const row: Bill = {
      ...bill({
        date: '2015-12-15',
        rate: '4.253',
        title: '测试',
        note: '说明',
        photos: ['media/receipts/old.jpg'],
      }),
      createdBy: 'b',
      amount: 1000.5,
      split: { mode: 'equal', members: ['a', 'b', 'c'] },
    }
    expect(makeRecord(editor(row), false, 'a', row)).toStrictEqual(row)
    expect(sharesOf(row)).toEqual({ a: 333.5, b: 333.5, c: 333.5 })
    const copy = initialForm(sample, 'a', preferences, { kind: 'editor', copy: row.id }, row)
    const next = makeRecord(copy, false, 'a') as Bill
    expect(next.id).not.toBe(row.id)
    expect(next).toMatchObject({
      date: today(),
      createdBy: 'a',
      title: '测试',
      note: '说明',
      amount: 1001,
      split: { rounding: 'minor' },
    })
    expect(next).not.toHaveProperty('photos')
    expect(next).not.toHaveProperty('rate')
    expect(sharesOf(next)).toEqual({ a: 334, b: 334, c: 333 })
  })

  it('apportions the spare unit before populating copied payments, assignments and dishes', () => {
    const row: Bill = {
      ...bill(),
      amount: 1001,
      payers: [
        { id: 'a', amount: 500.5 },
        { id: 'b', amount: 500.5 },
      ],
      split: { mode: 'amount', members: ['b', 'a'], values: { a: 500.5, b: 500.5 } },
    }
    const duplicate = (source: Bill) =>
      initialForm(sample, 'a', preferences, { kind: 'editor', copy: source.id }, source)
    const copy = duplicate(row)
    expect(copy.paid).toEqual({ a: '501', b: '500' })
    expect(copy.values).toEqual({ a: '500', b: '501' })
    const next = makeRecord(copy, false, 'a') as Bill
    expect(billError(next)).toBeNull()
    expect(sharesOf(next)).toEqual({ a: 500, b: 501 })
    const dishes = duplicate({
      ...row,
      split: {
        mode: 'items',
        members: ['a', 'b'],
        items: [
          { name: '饭', price: 500.5, members: ['a'] },
          { name: '汤', price: 500.5, members: ['b'] },
        ],
      },
    })
    expect(dishes.items.map((i) => i.price)).toEqual(['501', '500'])
    expect(row.payers?.map((p) => p.amount)).toEqual([500.5, 500.5])
    expect(shouldRound(row)).toBe(false)
    expect(shouldRound(next)).toBe(true)
  })

  it('reads calculator expressions and rounds positive monetary values only once', () => {
    expect(readAmount('￥１，２００ ＋ ３０６ ÷ ４', 'JPY')).toBe(1277)
    expect(readAmount('2.01 ÷ 2', 'CNY')).toBe(1.01)
    expect(readAmount('2.01 ÷ 2', 'CNY', false)).toBe(1.005)
    expect(readAmount('-0.1', 'JPY')).toBe(-0.1)
    expect(manualRate('4.27')).toBe(0.0427)
    expect(manualRate('8.54 / 2')).toBe(0.0427)
    expect(manualRate('４．２７')).toBe(0.0427)
    expect(bill({ amount: '(0.1+0.2) × 3', currency: 'CNY' }).amount).toBe(0.9)
    for (const amount of [
      '',
      '1e4',
      '1,,000',
      '100/0',
      '0',
      '-0.1',
      '0.49',
      '99+'.repeat(200) + '1',
      '9999999999999999999',
    ]) {
      expect(billError(bill({ amount })), amount).toBeTruthy()
      expect(paymentError(payment({ amount })), amount).toBeTruthy()
    }
    for (const rate of ['', '-5', '0', '12/0', 'error']) {
      expect(billError(bill({ rate })), rate).toBeTruthy()
      expect(paymentError(payment({ rate })), rate).toBeTruthy()
    }
  })

  it('splits an equal amount in selection order and rejects an empty or repeated participant', () => {
    expect(sharesOf(bill({ members: ['c', 'b', 'a'] }))).toEqual({ a: 333, b: 333, c: 334 })
    expect(sharesOf(bill({ currency: 'CNY', amount: '0.01' }))).toEqual({ a: 0.01, b: 0, c: 0 })
    for (const members of [[], ['a', 'a']]) expect(billError(bill({ members }))).toBeTruthy()
    expect(billError(bill({ payerIds: [] }))).toBeTruthy()
  })

  it('applies assigned amounts first, distributes the remaining amount to all and removes stale inputs', () => {
    const row = bill({ mode: 'amount', values: { a: '300', b: '100+100', c: '', d: '3000' } })
    expect(row.split.values).toEqual({ a: 300, b: 200, c: 0 })
    expect(sharesOf(row)).toEqual({ a: 467, b: 367, c: 166 })
    const cents = bill({ mode: 'amount', currency: 'CNY', amount: '0.3', values: { a: '.1', b: '.2' } })
    expect(billError(cents)).toBeNull()
    expect(sharesOf(cents)).toEqual({ a: 0.1, b: 0.2, c: 0 })
    const changed = makeRecord(
      { ...editor(row), mode: 'equal', members: ['b'] },
      false,
      'a',
      row,
    ) as Bill
    expect(changed.split).toEqual({ mode: 'equal', members: ['b'], rounding: 'minor' })
    for (const a of ['-0.1', '1000.5', '1/0'])
      expect(billError(bill({ mode: 'amount', values: { a } }))).toBeTruthy()
  })

  it('keeps fractional weights even in yen, and catches invalid weights', () => {
    const row = bill({ amount: '1001', mode: 'ratio', values: { a: '1/2', b: '1.25', c: '0.75' } })
    expect(row.split.values).toEqual({ a: 0.5, b: 1.25, c: 0.75 })
    expect(sharesOf(row)).toEqual({ a: 200, b: 501, c: 300 })
    for (const a of ['', '0', '-0.1', 'x', '1/0'])
      expect(billError(bill({ mode: 'ratio', values: { a } }))).toBeTruthy()
  })

  it('allocates tax, discounts, shared dishes and spare minor units by each person’s subtotal', () => {
    const items = [
      { name: ' 寿司 ', price: '333', members: ['a', 'd'] },
      { name: '茶', price: '500+167', members: ['b', 'c'] },
      { name: '', price: '', members: [] },
    ]
    const taxed = bill({ mode: 'items', amount: '1000×1.1', items })
    expect(taxed.split.items).toEqual([
      { name: '寿司', price: 333, members: ['a'] },
      { name: '茶', price: 667, members: ['b', 'c'] },
    ])
    expect(sharesOf(taxed)).toEqual({ a: 366, b: 367, c: 367 })
    const discounted = bill({
      mode: 'items',
      amount: '10.01',
      currency: 'CNY',
      items: [
        { name: '汤', price: '3', members: ['a'] },
        { name: '面', price: '7', members: ['b', 'c'] },
        { name: '茶', price: '2', members: [] },
      ],
    })
    expect(sharesOf(discounted)).toEqual({ a: 3.06, b: 3.48, c: 3.47 })
    expect(billError(discounted)).toBeNull()
    for (const price of ['', '0', '-0.1', '0/0'])
      expect(
        billError(bill({ mode: 'items', items: [{ name: '汤', price, members: [] }] })),
      ).toBeTruthy()
    expect(
      billError(bill({ mode: 'items', items: [{ name: '汤', price: '10', members: ['b', 'b'] }] })),
    ).toBeTruthy()
  })

  it('reconciles co-payer blanks in minor units and refuses incomplete or excessive totals', () => {
    const multi = { multi: true, payerIds: ['a', 'b', 'c'] }
    const blank = bill(multi)
    expect(blank.payers?.map((p) => p.amount)).toEqual([334, 333, 333])
    expect(bill({ ...multi, amount: '1' }).payers?.map((p) => p.amount)).toEqual([1, 0, 0])
    const cents = bill({ ...multi, amount: '0.30', currency: 'CNY', paid: { a: '.1', b: '.2' } })
    expect(cents.payers?.map((p) => p.amount)).toEqual([0.1, 0.2, 0])
    expect(billError(cents)).toBeNull()
    const f: Form = { ...editor(), ...multi, currency: 'CNY', paid: { a: '.025' } }
    expect(contributions(f, 1).map((p) => p.amount)).toEqual([0.03, 0.49, 0.48])
    expect(contributions(f, 1, false).map((p) => p.amount)).toEqual([0.025, 0.4875, 0.4875])
    expect(contributions({ ...f, paid: { a: '0.1', b: '0.2' } }, 0.3, false)[2].amount).toBe(0)
    for (const paid of [
      { a: '1', b: '2', c: '3' },
      { a: '1001' },
      { a: '-0.01' },
      { a: '1/0' },
    ] as Record<string, string>[]) {
      expect(billError(bill({ ...multi, paid }))).toBeTruthy()
    }
    const switched = makeRecord(
      { ...editor(blank), multi: false, payerIds: ['b'] },
      false,
      'a',
      blank,
    ) as Bill
    expect(switched.payer).toBe('b')
    expect(switched).not.toHaveProperty('payers')
  })

  it('compares duplicates by date, currency and normalized title or amount, excluding opening balances', () => {
    const row = bill({ title: 'Ｃａｆｅ' })
    const name = bill({ title: ' C A F E ', amount: '700' })
    const similar = bill({ amount: '1020' })
    const otherDay = bill({ date: '2020-02-19' })
    const otherCurrency = bill({ currency: 'CNY' })
    const d: Ledger = {
      ...sample,
      bills: [name, similar, otherDay, otherCurrency, { ...row, kind: 'carry' }],
    }
    expect(duplicates(d, row)).toEqual([name, similar])
  })
})

describe('repayment direction and settlement previews', () => {
  const advances = { members: ['a'], payerIds: ['b'], rate: '5', date: '2026-01-01' }
  const ledger: Ledger = {
    ...sample,
    bills: [bill(advances), bill({ ...advances, currency: 'CNY', amount: '50' })],
  }

  it('keeps ordinary payment edits in minor units and existing legacy fractions exact', () => {
    const row = payment()
    const old = { ...row, amount: 1000.25 }
    expect(shouldRound()).toBe(true)
    expect(shouldRound(row)).toBe(true)
    expect(shouldRound(old)).toBe(false)
    expect(makeRecord({ ...editor(row), amount: '30.5' }, true, 'a', row).amount).toBe(31)
    expect(makeRecord(editor(old), true, 'a', old)).toStrictEqual(old)
    const cents = payment({ currency: 'CNY' })
    expect(makeRecord({ ...editor(cents), amount: '30.005' }, true, 'a', cents).amount).toBe(30.01)
  })

  it('prefills the debtor as sender and the creditor as recipient, even when viewing as the creditor', () => {
    const due = { from: 'a', to: 'b', amounts: { CNY: 50 } }
    const form = initialForm(ledger, 'b', preferences, { kind: 'editor', type: 'payment', due })
    expect(form).toMatchObject({ from: 'a', to: 'b', amount: '50', currency: 'CNY', cross: false })
    const sent = makeRecord(form, true, 'b') as Payment
    expect(paymentBalance(ledger, sent)).toEqual({
      before: { CNY: 50, JPY: 1000 },
      after: { JPY: 1000 },
      overpaid: false,
    })
    const reversed = makeRecord({ ...form, from: 'b', to: 'a' }, true, 'b') as Payment
    expect(paymentBalance(ledger, reversed)).toEqual({
      before: { CNY: -50, JPY: -1000 },
      after: { CNY: -100, JPY: -1000 },
      overpaid: true,
    })
    expect(duplicates({ ...ledger, payments: [sent, reversed] }, sent)).toEqual([sent])
    expect(paymentError(payment({ to: 'a' }))).toBeTruthy()
    expect(paymentError(payment({ from: '' }))).toBeTruthy()
  })

  it('uses the original debt rate for a partial cross-currency payment, keeping the proper edit baseline', () => {
    const partial = payment({ amount: '25', currency: 'CNY', rate: '4' })
    const cross = payment({ amount: '25', currency: 'CNY', rate: '4', cross: true })
    expect(paymentBalance(ledger, partial).after).toEqual({ JPY: 1000, CNY: 25 })
    expect(cross.creditCurrency).toBe('JPY')
    const preview = paymentBalance(ledger, cross)
    expect(preview.after).toEqual({ JPY: 500, CNY: 50 })
    expect(paymentBalance({ ...ledger, payments: [cross] }, cross)).toEqual(preview)
    const excess = payment({ amount: '101', currency: 'CNY' })
    expect(paymentBalance(ledger, excess)).toMatchObject({ after: { CNY: -1 }, overpaid: true })
  })

  it('matches single or combined settlement amounts without converting edits, backdating or reversed payments', () => {
    const f = {
      ...editor(),
      date: '2026-01-02',
      from: 'a',
      to: 'b',
      currency: 'CNY' as const,
      amount: '100',
    }
    const plan = matchSettlement(ledger, f, false)!
    expect(plan.target.mode).toBe('CNY')
    const payments = settlementPayments(ledger, plan, { date: f.date, createdBy: 'a' })
    expect(pairBalance(parseLedger({ ...ledger, payments }), 'a', 'b', 'split')).toEqual({})
    expect(matchSettlement(ledger, { ...f, amount: '50' }, false)?.target.mode).toBe('split')
    expect(matchSettlement(ledger, { ...f, amount: '99.99' }, false)).toBeNull()
    expect(matchSettlement(ledger, { ...f, rate: '4' }, false)).toBeNull()
    expect(matchSettlement(ledger, { ...f, date: '2025-12-31' }, false)).toBeNull()
    expect(matchSettlement(ledger, { ...f, from: 'b', to: 'a' }, false)).toBeNull()
    expect(matchSettlement(ledger, f, true)).toBeNull()
  })
})

describe('draft storage', () => {
  it('keeps a submitted draft on a failed save and suppresses it on an immediate reload after commit', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory())
    const draft = { ...editor(), title: '多加一份', amount: '2100/3' }
    const key = draftKey() + ':interrupted'
    await updateDraft(key, draft, 'b_first')
    // Nothing made it to the ledger, or only an unrelated entry did.
    expect(await loadDraft(key, editor(), [])).toEqual(draft)
    expect(await loadDraft(key, editor(), [{ id: 'b_other' }])).toEqual(draft)
    // A retry succeeds. Simulate navigating away before the completion callback.
    await updateDraft(key, draft, 'b_retry')
    expect(await loadDraft(key, editor(), [{ id: 'b_retry' }])).toBeNull()
    expect(await loadDraft(key, editor(), [])).toBeNull()
  })

  it('does not clear a newer draft when an older save finishes in another tab', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory())
    const key = draftKey() + ':tabs'
    const first = { ...editor(), title: '午饭', amount: '760' }
    const later = { ...editor(), title: '夜宵', amount: '1200' }
    await updateDraft(key, first)
    await updateDraft(key, first, 'b_lunch')
    await updateDraft(key, later)
    await updateDraft(key, undefined, 'b_lunch')
    expect(await loadDraft(key, editor(), [{ id: 'b_lunch' }])).toEqual(later)
    await updateDraft(key, first, 'b_old')
    await updateDraft(key, undefined, 'b_old')
    expect(await loadDraft(key, editor(), [{ id: 'b_old' }])).toEqual(later)
    await updateDraft(key, later, 'b_supper')
    await updateDraft(key, undefined, 'b_supper')
    expect(await loadDraft(key, editor())).toBeNull()
  })

  it('migrates the actual old payer and protects expression text, draft scope, ordering and lifetime', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory())
    const storage = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    })
    vi.useFakeTimers({ toFake: ['Date'] })
    const now = Date.now()
    const defaults = editor()
    const key = draftKey()
    const old = {
      amount: '1000+80',
      title: '旧草稿',
      payer: 'b',
      multiPay: false,
      payerIds: ['a'],
      payerAmt: { a: '100+20' },
      rate: 0.0427,
      rateSource: 'manual',
      split: {
        mode: 'items',
        members: ['a', 'b'],
        items: [{ name: '饭', price: '500×2', members: ['b'] }],
      },
    }
    const stage = (f: unknown) => storage.set('fz.draft', JSON.stringify({ at: now, f }))
    stage(old)
    expect(await loadDraft(key + ':other', defaults)).toBeNull()
    const one = await loadDraft(key, defaults)
    expect(one).toMatchObject({
      payerIds: ['b'],
      multi: false,
      amount: '1000+80',
      items: old.split.items,
      rate: '4.27',
    })
    expect(one).not.toHaveProperty('multiPay')
    stage({ ...old, multiPay: true, payerIds: ['a', 'b'] })
    const many = await loadDraft(key, defaults)
    expect(many).toMatchObject({ multi: true, payerIds: ['a', 'b'], paid: { a: '100+20' } })
    expect(contributions(many!, 1080)).toEqual([
      { id: 'a', amount: 120 },
      { id: 'b', amount: 960 },
    ])
    stage({ ...old, title: null })
    expect(await loadDraft(key, defaults)).toBeNull()
    stage(old)
    const draft = { ...defaults, title: '新草稿', amount: '1+', photos: ['data:image/jpeg;base64,AA=='] }
    const save = updateDraft(key, draft)
    expect(await loadDraft(key, defaults)).toStrictEqual(draft)
    await save
    expect(storage.has('fz.draft')).toBe(false)
    await Promise.all([
      updateDraft(key, draft),
      updateDraft(key, { ...draft, title: '继续' }),
      updateDraft(key),
    ])
    expect(await loadDraft(key, defaults)).toBeNull()
    await updateDraft(key, { ...draft, photos: ['https://example.org/pixel'] })
    expect(await loadDraft(key, defaults)).toBeNull()
    await updateDraft(key, draft)
    vi.setSystemTime(now + 3 * 86400000)
    expect(await loadDraft(key, defaults)).toBeNull()
    vi.setSystemTime(now)
    expect(await loadDraft(key, defaults)).toBeNull()
  })
})
