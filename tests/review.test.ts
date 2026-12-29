import { describe, it, expect } from 'vitest'
import { parsePreferences } from '../src/preferences'
import { emptyData } from '../src/storage/changes'
import { buildSplit, changeForm, initialForm } from '../src/editor/form'
import { rowRegion } from '../src/ocr/proof'
import { analyzeReceipt } from '../src/ocr/parser'
import { joinRows, turnBox, upright, type Word } from '../src/ocr/geometry'

describe('preferences & forms', () => {
  it('ignores corrupt preferences while retaining each valid v1 setting', () => {
    const defaults = parsePreferences(null)
    expect(parsePreferences('not preferences')).toEqual(defaults)
    expect(parsePreferences({ balMode: 'USD', lastMembers: 'ab', showNext: 2 })).toEqual(defaults)
    expect(
      parsePreferences({
        homeCur: 'CNY',
        lastMembers: ['a', 'b', 'b', 2, '__proto__'],
        balScope: 'me',
        statsMode: 'split',
        balAlgo: 'simple',
      }),
    ).toEqual({
      ...defaults,
      homeCur: 'CNY',
      lastMembers: ['a', 'b'],
      balScope: 'me',
      statsMode: 'split',
      balAlgo: 'simple',
    })
  })
  it('keeps amount and ratio drafts separate, even across a receipt scan', () => {
    const start = initialForm(emptyData(), '', parsePreferences({}), { kind: 'editor' })
    const amounts = changeForm(start, {
      mode: 'amount',
      members: ['a', 'b'],
      values: { a: '450', b: '550' },
    })
    const ratios = changeForm(amounts, { mode: 'ratio' })
    expect(ratios.values).toEqual({})
    const items = changeForm(changeForm(ratios, { values: { a: '2', b: '3' } }), {
      mode: 'items',
      items: [{ name: '面', price: '40', members: [] }],
    })
    const equal = changeForm(items, { mode: 'equal' })
    expect(buildSplit(equal)).not.toHaveProperty('values')
    expect(buildSplit(changeForm(equal, { mode: 'ratio' })).values).toEqual({ a: 2, b: 3 })
    expect(buildSplit(changeForm(equal, { mode: 'amount' })).values).toEqual({ a: 450, b: 550 })
  })
})

describe('receipt evidence', () => {
  it.each([0, 1, -1, 2] as const)(
    'maps an upright line back to the original frame at turn %i',
    (turn) => {
      const image = { width: 900, height: 1200 }
      const box = { x: 630, y: 300, width: 130, height: 32, angle: 0.08 }
      const detected = { ...turnBox(box, turn), text: '¥800', confidence: 0.98 }
      const line = joinRows([upright(detected, turn, image)], image.width, image.height)
      const region = rowRegion(line[0].pieces, turn, image)!
      expect(region.x).toBeCloseTo(box.x / 1200)
      expect(region.y).toBeCloseTo(box.y / 1200)
      expect(region.width).toBeGreaterThan(detected.width / 1200)
      expect(region.angle).toBeCloseTo(detected.angle)
    },
  )
  it('keeps the price source when the total label is on the preceding line', () => {
    const region = { x: 0.5, y: 0.4, width: 0.68, height: 0.08, angle: 0 }
    const result = analyzeReceipt(
      [
        { text: '合計', confidence: 0.9 },
        { text: '¥1,256', confidence: 0.93, region },
      ],
      '2026-12-10',
    )
    expect(result.candidates[0]).toMatchObject({ amount: 1256, region })
  })
  it('includes the left label and right price when the line is tilted', () => {
    const pieces: Word[] = [
      { x: 240, y: 265, width: 62, height: 24, angle: 0.08, text: '应付', confidence: 0.99 },
      { x: 720, y: 304, width: 89, height: 28, angle: 0.09, text: '68.50', confidence: 0.98 },
    ]
    const region = rowRegion(pieces, 0, { width: 960, height: 980 })!
    expect(region.width * 980).toBeGreaterThan(550)
    expect(region.height * 980).toBeLessThan(42)
    expect(region.angle).toBeCloseTo(0.08)
  })
})
