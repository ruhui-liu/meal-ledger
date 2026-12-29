import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as current from '../src/calc'
import type { Ledger, Mode } from '../src/types'

// Freeze the reference before the redesign. Later v2 entries use new rounding
// and settlement fields that the original engine could not interpret.
const base = '62bc5ee312637e8350f2fbf5d5286a82fe77b387'
const git = (...args: string[]) =>
  execFileSync('git', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })

function compare(actual: unknown, expected: unknown, context: string) {
  if (actual === expected) return
  if (typeof actual === 'number' && typeof expected === 'number' && Math.abs(actual - expected) < 1e-7)
    return
  if (actual && expected && typeof actual === 'object' && typeof expected === 'object') {
    const fields = Object.keys(actual).sort()
    assert.deepStrictEqual(fields, Object.keys(expected).sort(), context)
    for (const name of fields)
      compare(Reflect.get(actual, name), Reflect.get(expected, name), context + '.' + name)
    return
  }
  assert.fail(context + ' differs from v1')
}

function balances(engine: typeof current, data: Ledger, mode: Mode) {
  return {
    net: engine.netByMember(data, mode),
    debts: Object.fromEntries(
      engine.debtsPairwise(data, mode).map((d) => [JSON.stringify([d.from, d.to, d.cur]), d.amt]),
    ),
  }
}

export function verifyHistory(reopen: (original: unknown) => Ledger) {
  const folder = mkdtempSync(join(tmpdir(), 'meal-ledger-comparison-'))
  try {
    writeFileSync(join(folder, 'package.json'), JSON.stringify({ type: 'module' }))
    for (const name of ['calc.js', 'util.js', 'i18n.js']) {
      writeFileSync(join(folder, name), git('show', base + ':js/' + name))
    }
    const previous = createRequire(import.meta.url)(join(folder, 'calc.js')) as typeof current
    const rates = JSON.parse(git('show', base + ':data/rates.json')).rates
    const commits = git('rev-list', base, '--', 'data/ledger.json').trim().split(/\s+/)
    let records = 0
    for (const hash of commits) {
      const data = reopen(JSON.parse(git('show', hash + ':data/ledger.json')))
      records += data.bills.length + data.payments.length
      previous.setRateTable(rates)
      current.setRateTable(rates)
      compare(current.stats(data), previous.stats(data), hash + '.stats')
      for (const bill of data.bills)
        compare(current.sharesOf(bill), previous.sharesOf(bill), hash + '.' + bill.id)
      for (const currency of ['CNY', 'JPY'] as const) {
        compare(
          current.monthly(data, currency),
          previous.monthly(data, currency),
          hash + '.monthly.' + currency,
        )
      }
      for (const mode of ['split', 'CNY', 'JPY'] as const) {
        compare(balances(current, data, mode), balances(previous, data, mode), hash + '.balance.' + mode)
      }
    }
    return { records, revisions: commits.length }
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}
