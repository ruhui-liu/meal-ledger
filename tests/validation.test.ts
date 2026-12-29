import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { debtsPairwise, debtsSimplified, netByMember, setRateTable, sharesOf, stats } from '../src/calc'
import { isSafeId, isSafeImage, parseLedger } from '../src/validation'
import type { Ledger } from '../src/types'

function sample(): Ledger {
  return {
    version: 1,
    members: [
      {
        id: 'a',
        name: '甲',
        short: 'A',
        avatar: 'data:image/png;base64,YQ==',
        qr: { PayPay: 'media/qr/a.jpg' },
      },
      { id: 'b', name: '乙', short: 'B', color: '#123456', inactive: true },
    ],
    methods: ['现金'],
    bills: [
      {
        id: 'bill',
        date: '2026-01-01',
        amount: 240.15,
        currency: 'JPY',
        kind: 'carry',
        meal: '',
        title: '结转',
        note: '',
        payer: 'a',
        method: '',
        split: { mode: 'amount', members: ['b'], values: { b: 240.15 } },
        photos: ['media/receipts/abc.jpg', 'data:image/jpeg;base64,YQ=='],
      },
    ],
    payments: [
      {
        id: 'p',
        date: '2026-01-02',
        currency: 'CNY',
        amount: 8.5,
        from: 'b',
        to: 'a',
        creditCurrency: 'JPY',
        note: '',
        method: '已被移除的支付方式',
      },
    ],
  }
}

afterEach(() => setRateTable({}))

describe('backward compatibility', () => {
  it('preserves the repository ledger and balances in all three views as new entries are added', () => {
    const source = JSON.parse(readFileSync(new URL('../data/ledger.json', import.meta.url), 'utf8'))
    const rates = JSON.parse(readFileSync(new URL('../data/rates.json', import.meta.url), 'utf8'))
    const ledger = parseLedger(source)
    expect(ledger).toEqual(source)
    setRateTable(rates.rates)
    for (const bill of ledger.bills) {
      const shares = Object.values(sharesOf(bill))
      expect(shares.reduce((a, b) => a + b, 0)).toBeCloseTo(bill.amount, 6)
    }
    const report = stats(ledger)
    expect(report.total.count).toBe(ledger.bills.filter((b) => b.kind !== 'carry').length)
    for (const cur of ['JPY', 'CNY'] as const) {
      const amounts = Object.values(report.per)
      expect(amounts.reduce((sum, p) => sum + p.used[cur], 0)).toBeCloseTo(report.total.amt[cur], 5)
    }
    for (const mode of ['split', 'JPY', 'CNY'] as const) {
      const net = netByMember(ledger, mode)
      for (const cur of ['JPY', 'CNY'] as const) {
        const all = Object.values(net).reduce((sum, amounts) => sum + (amounts[cur] ?? 0), 0)
        expect(all).toBeCloseTo(0, 5)
      }
      for (const plan of [debtsPairwise(ledger, mode), debtsSimplified(ledger, mode)]) {
        for (const item of plan) {
          expect(item.from).not.toBe(item.to)
          expect(Number.isFinite(item.amt) && item.amt > 0).toBe(true)
          if (mode !== 'split') expect(item.cur).toBe(mode)
        }
      }
    }
  })

  it('accepts intentionally empty ledgers and supplies missing optional legacy fields', () => {
    const empty = { version: 1, members: [], methods: [], bills: [], payments: [] }
    expect(parseLedger(empty)).toEqual(empty)
    const legacy = parseLedger({ members: [{ id: 'a', name: '甲' }], bills: [] })
    expect(legacy.members[0].short).toBe('甲')
    expect(legacy.payments).toEqual([])
    expect(legacy.methods).toContain('现金')
  })

  it('preserves inline photos, inactive members, fractional opening balances and old rates without mutating input', () => {
    const original = sample()
    const source = {
      ...original,
      bills: [{ ...original.bills[0], rate: 0.042619, rateSource: 'ECB', rateDate: '2026-01-01' }],
      custom: { description: '旧版字段' },
    }
    const before = JSON.stringify(source)
    expect(parseLedger(source)).toEqual(source)
    expect(JSON.stringify(source)).toBe(before)
  })
})

describe('structural validation', () => {
  it('rejects unsupported versions, invalid metadata, dangerous properties and corrupted collection types', () => {
    const good = sample()
    for (const bad of [
      null,
      'json',
      {},
      [],
      { ...good, version: 2 },
      { ...good, createdAt: 'not a timestamp' },
      { ...good, members: {} },
      { ...good, bills: null },
      { ...good, payments: 'missing' },
      { ...good, methods: ['重复', '重复'] },
      { ...good, methods: [null] },
      { ...good, extra: JSON.parse('{"__proto__":{"polluted":true}}') },
      { ...good, extra: { nested: { constructor: {} } } },
      { ...good, extra: { prototype: {} } },
    ])
      expect(() => parseLedger(bad)).toThrow()
    expect(Object.prototype).not.toHaveProperty('polluted')
  })

  it('rejects duplicate IDs and references to missing members, including co-payers', () => {
    const good = sample()
    const b = good.bills[0]
    const p = good.payments[0]
    for (const bad of [
      { ...good, members: [...good.members, good.members[0]] },
      { ...good, bills: [b, b] },
      { ...good, payments: [p, p] },
      { ...good, payments: [{ ...p, id: b.id }] },
      { ...good, bills: [{ ...b, payer: 'x' }] },
      { ...good, bills: [{ ...b, payers: [{ id: 'x', amount: 240.15 }] }] },
      { ...good, bills: [{ ...b, split: { mode: 'equal', members: ['x'] } }] },
      { ...good, payments: [{ ...p, from: 'x' }] },
      { ...good, payments: [{ ...p, to: 'x' }] },
    ])
      expect(() => parseLedger(bad)).toThrow()
    expect(() => parseLedger({ ...good, bills: [{ ...b, payer: 'x' }] }, 'en')).toThrow(
      /bills\[0\].payer.*Unknown member/,
    )
  })

  it('rejects invalid currencies, dates, amounts, exchange rates and transfers to oneself', () => {
    const good = sample()
    const b = good.bills[0]
    const p = good.payments[0]
    for (const patch of [
      { amount: '123' },
      { amount: 0 },
      { amount: -1 },
      { amount: Infinity },
      { amount: 1e100 },
      { date: '2026-02-29' },
      { currency: 'USD' },
      { kind: 'payment' },
      { rate: NaN },
      { rate: -1 },
      { rateSource: 'manual' },
      { title: {} },
    ])
      expect(() => parseLedger({ ...good, bills: [{ ...b, ...patch }] })).toThrow()
    for (const patch of [
      { from: 'a' },
      { amount: null },
      { creditCurrency: 'USD' },
      { creditAmount: -1 },
      { rate: 0 },
    ])
      expect(() => parseLedger({ ...good, payments: [{ ...p, ...patch }] })).toThrow()
  })

  it('does not silently drop malformed items or unknown split modes', () => {
    const good = sample()
    const item = { price: 10, name: '汤', members: ['b'] }
    const dishes = { mode: 'items', members: ['b'], items: [item] }
    const withSplit = (split: unknown) => ({ ...good, bills: [{ ...good.bills[0], split }] })
    expect(parseLedger(withSplit(dishes)).bills[0].split).toEqual(dishes)
    for (const split of [
      null,
      {},
      { mode: 'percent', members: ['a'] },
      { mode: 'equal', members: [] },
      { mode: 'equal', members: ['b', 'b'] },
      { mode: 'amount', members: ['a'], values: { b: 1 } },
      { mode: 'ratio', members: ['a'], values: { a: 0 } },
      { ...dishes, items: [{ ...item, price: '10' }] },
      { ...dishes, items: [{ ...item, members: ['a'] }] },
      { ...dishes, items: [{ ...item, members: ['b', 'b'] }] },
    ])
      expect(() => parseLedger(withSplit(split))).toThrow()
  })

  it('rejects problematic IDs and permits the current identifier format', () => {
    expect(isSafeId('carry_20260526_rh_jpy')).toBe(true)
    expect(isSafeId('m-f07a5')).toBe(true)
    for (const id of [
      '__proto__',
      'prototype',
      'toString',
      'constructor',
      'a|b',
      '../book',
      '',
      false,
      3,
    ]) {
      expect(isSafeId(id)).toBe(false)
    }
  })

  it('restricts media to the expected path or inline JPEG, PNG or WebP', () => {
    expect(isSafeImage('media/receipts/a.jpg', 'receipts')).toBe(true)
    expect(isSafeImage('media/qr/b.png', 'qr')).toBe(true)
    expect(isSafeImage('data:image/webp;base64,YWJjZA==', 'qr')).toBe(true)
    expect(isSafeImage('media/qr/b.png', 'receipts')).toBe(false)
    for (const image of [
      'https://example.org/img.jpg',
      '//example.org/img.jpg',
      'media/qr/../img.jpg',
      'media/qr/x.jpg?track',
      'media/qr/y.jpg#frag',
      'media/receipts/x.svg',
      'data:image/svg+xml;base64,PHN2Zz4=',
      'data:text/html;base64,abcd',
      'data:image/png;base64,xx<>',
    ])
      expect(isSafeImage(image)).toBe(false)
    const good = sample()
    const a = good.members[0]
    const b = good.bills[0]
    for (const patch of [
      { avatar: 'https://example.org' },
      { color: 'url(https://example.org)' },
      { qr: { PayPay: 'media/receipts/a.jpg' } },
    ])
      expect(() => parseLedger({ ...good, members: [{ ...a, ...patch }, good.members[1]] })).toThrow()
    for (const photos of [['media/qr/a.jpg'], Array(5).fill('media/receipts/p.jpg')]) {
      expect(() => parseLedger({ ...good, bills: [{ ...b, photos }] })).toThrow()
    }
  })
})
