import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import rates from '../data/rates.json'
import { commitEdit, getSnapshot, headRev, listHistory, seedLedger, undoEdit } from '../server/ledger'
import { mediaRefs, mediaResponse } from '../server/files'
import { planSettlement, settlementPayments } from '../src/settlement'
import { debtsPairwise, setRateTable } from '../src/calc'
import type { Ledger, Operation } from '../src/types'
import {
  bill,
  bob,
  cat,
  disabled,
  harness,
  ledger,
  owner,
  pay,
  request,
  type LocalD1,
} from './together-ledger-harness'

const connections: LocalD1[] = []
afterEach(() => {
  for (const db of connections.splice(0)) db.sql.close()
  setRateTable({})
})
function db() {
  const local = harness()
  connections.push(local.DB)
  return local
}
async function ready(data = ledger()) {
  const local = db()
  await seedLedger(local.env, data)
  for (const actor of [owner, bob, cat, disabled]) local.DB.account(actor, actor !== disabled)
  return local
}
const put = (id: string): Operation => ({ t: 'putBill', v: bill(id) })
const code = (status: number) => ({ status, message: expect.any(String) })

describe('single shared D1 ledger', () => {
  it('seeds the original ledger just once and leaves the original files and avatars unchanged', async () => {
    const { env, DB, BUCKET } = db()
    const actor = { ...owner, memberId: 'rh' }
    const viewer = { ...bob, memberId: 'rq' }
    const data = JSON.parse(
      readFileSync(new URL('../data/ledger.json', import.meta.url), 'utf8'),
    ) as Ledger
    const original = JSON.stringify(data)
    expect(await headRev(env)).toBe(0)
    for (const key of mediaRefs(data)) {
      BUCKET.items.set(key, new Uint8Array(readFileSync(new URL('../data/' + key, import.meta.url))))
    }
    await Promise.all([seedLedger(env, data), seedLedger(env, data)])
    DB.account(actor)
    DB.account(viewer)
    await seedLedger(env, ledger())
    expect(JSON.stringify(data)).toBe(original)
    expect(await getSnapshot(env, viewer)).toStrictEqual({ rev: 1, data, editable: [] })
    expect((await getSnapshot(env, actor)).editable).toHaveLength(
      data.bills.length + data.payments.length,
    )
    expect(await listHistory(env, viewer, 20)).toEqual([])
    expect(BUCKET.writes).toBe(0)
    for (const ref of mediaRefs(data)) {
      const result = await mediaResponse(env, viewer, ref)
      expect(result.headers.get('Content-Type')).toBe('image/jpeg')
      expect(new Uint8Array(await result.arrayBuffer())).toEqual(BUCKET.items.get(ref))
    }
    const legacy = data.payments.find((row) => row.createdBy === viewer.memberId)!
    await expect(
      commitEdit(env, viewer, request(1, { t: 'delPayment', id: legacy.id })),
    ).rejects.toMatchObject(code(403))
    await expect(undoEdit(env, actor, { rev: 1, requestId: 'seed' })).rejects.toMatchObject(code(409))
    expect(await headRev(env)).toBe(1)

    setRateTable(rates.rates)
    const plan = planSettlement(data, { kind: 'all', mode: 'CNY', simplified: true })
    const payments = settlementPayments(data, plan, { date: plan.minDate })
    const result = await commitEdit(
      env,
      actor,
      request(1, {
        t: 'batch',
        ops: payments.map((v) => ({ t: 'putPayment', v })),
      }),
    )
    expect(debtsPairwise(result.data, 'split')).toEqual([])
    const reversal = await undoEdit(env, actor, { rev: 2, requestId: 'reverse-settlement' })
    expect(reversal.data.payments).toEqual(data.payments)
    expect(debtsPairwise(reversal.data, 'split')).toEqual(debtsPairwise(data, 'split'))
    expect(
      JSON.parse(String(DB.sql.prepare('SELECT data FROM ledger_revisions WHERE rev=1').get()?.data)),
    ).toStrictEqual(data)
  })

  it('stamps the real creator, keeps ownership through administrative edits, and restores it on undo', async () => {
    const { env } = await ready()
    const forged = bill('fresh', { createdBy: owner.memberId, createdAt: '2020-01-01T00:00:00Z' })
    const edit = request(1, { t: 'putBill', v: forged }, '0123456789abcdef12345678')
    const a = await commitEdit(env, { ...bob, name: '伪造姓名' }, edit)
    const first = a.data.bills[0]
    expect(a.editable).toEqual(['fresh'])
    expect(first.createdBy).toBe('b')
    expect(first.createdAt).not.toBe(forged.createdAt)
    expect(first.updatedAt).toBe(first.createdAt)
    expect((await listHistory(env, cat, 1))[0]).toMatchObject({
      sha: '2',
      parent: '1',
      author: bob.name,
    })
    expect((await getSnapshot(env, cat)).editable).toEqual([])
    await expect(commitEdit(env, cat, request(2, { t: 'putBill', v: forged }))).rejects.toMatchObject(
      code(403),
    )
    await expect(commitEdit(env, cat, request(2, { t: 'delBill', id: 'fresh' }))).rejects.toMatchObject(
      code(403),
    )
    const b = await commitEdit(
      env,
      owner,
      request(2, { t: 'putBill', v: { ...forged, note: '已核对' } }),
    )
    expect(b.data.bills[0]).toMatchObject({ createdBy: 'b', createdAt: first.createdAt, note: '已核对' })
    expect((await getSnapshot(env, bob)).editable).toEqual(['fresh'])
    await commitEdit(env, bob, request(3, { t: 'delBill', id: 'fresh' }))
    const retry = await commitEdit(env, bob, edit)
    expect(retry.rev).toBe(4)
    expect(retry.data.bills).toHaveLength(0)
    const restored = await undoEdit(env, owner, { rev: 4, requestId: 'undo_delete' })
    expect(restored.data.bills[0]).toStrictEqual(b.data.bills[0])
    expect((await getSnapshot(env, bob)).editable).toEqual(['fresh'])
    expect(await undoEdit(env, owner, { rev: 4, requestId: 'undo_delete' })).toEqual(restored)
  })

  it('allows a member to create, adjust and remove their own ordinary repayment only', async () => {
    const { env } = await ready()
    const first = pay('return', {
      currency: 'CNY',
      amount: 15.25,
      creditCurrency: 'JPY',
      createdBy: 'a',
    })
    const made = await commitEdit(env, bob, request(1, { t: 'putPayment', v: first }))
    expect(made.editable).toEqual(['return'])
    expect(made.data.payments[0]).toMatchObject({ createdBy: 'b', amount: 15.25, creditCurrency: 'JPY' })
    const next = { ...first, amount: 20 }
    await expect(commitEdit(env, cat, request(2, { t: 'putPayment', v: next }))).rejects.toMatchObject(
      code(403),
    )
    await expect(
      commitEdit(env, owner, request(2, { t: 'putBill', v: bill('return') })),
    ).rejects.toMatchObject(code(409))
    await commitEdit(env, bob, request(2, { t: 'putPayment', v: next }))
    const result = await commitEdit(env, bob, request(3, { t: 'delPayment', id: 'return' }))
    expect(result.editable).toEqual([])
    expect(result.data.payments).toHaveLength(0)
  })

  it('denies administrative operations, forged IDs and arbitrary debt allocations from members', async () => {
    const data = ledger()
    data.bills = [bill('old', { createdBy: 'b' })]
    const { env } = await ready(data)
    const operations: Operation[] = [
      { t: 'putBill', v: bill('old', { createdBy: 'b' }) },
      { t: 'delBill', id: 'old' },
      { t: 'putBill', v: bill('new', { kind: 'carry' }) },
      { t: 'putPayment', v: pay('foreign', { creditAmount: 20000, creditCurrency: 'CNY' }) },
      { t: 'putPayment', v: pay('group', { allocations: [] }) },
      { t: 'batch', ops: [put('new')] },
      { t: 'setMethods', v: [] },
      { t: 'replaceAll', v: ledger() },
      { t: 'putMember', v: { ...data.members[1], name: 'new' } },
      { t: 'delMember', id: 'c' },
    ]
    for (const op of operations)
      await expect(commitEdit(env, bob, request(1, op))).rejects.toMatchObject(code(403))
    const shadow = { t: 'putBill', id: 'unused', v: bill('old', { amount: 5000 }) } as Operation
    await expect(commitEdit(env, bob, request(1, shadow))).rejects.toMatchObject(code(400))
    await expect(undoEdit(env, bob, { rev: 1, requestId: 'undo' })).rejects.toMatchObject(code(403))
    expect((await getSnapshot(env, bob)).data).toStrictEqual(data)
  })

  it('enforces account state on reads and at the commit point, including role and binding changes', async () => {
    const { env, DB } = await ready()
    for (const actor of [
      disabled,
      { ...bob, role: 'owner' as const },
      { ...owner, memberId: 'b' },
      { ...bob, id: 'unknown' },
    ]) {
      await expect(getSnapshot(env, actor)).rejects.toMatchObject(code(403))
      await expect(listHistory(env, actor, 10)).rejects.toMatchObject(code(403))
      await expect(commitEdit(env, actor, request(1, put('fake')))).rejects.toMatchObject(code(403))
    }
    DB.beforeBatch = () => {
      DB.sql.exec("UPDATE accounts SET active=0 WHERE id='acct_b'")
    }
    await expect(commitEdit(env, bob, request(1, put('revoked')))).rejects.toMatchObject(code(403))
    DB.beforeBatch = () => {
      DB.sql.exec("UPDATE accounts SET member_id='b' WHERE id='acct_c'")
    }
    await expect(commitEdit(env, cat, request(1, put('rebound')))).rejects.toMatchObject(code(403))
    expect(await headRev(env)).toBe(1)
  })

  it('protects both live and revoked identities in member edits, backups and selective undo', async () => {
    const { env, DB } = await ready()
    for (const member of [ledger().members[0], ledger().members[3]]) {
      await expect(
        commitEdit(env, owner, request(1, { t: 'delMember', id: member.id })),
      ).rejects.toMatchObject(code(409))
      await expect(
        commitEdit(env, owner, request(1, { t: 'putMember', v: { ...member, inactive: true } })),
      ).rejects.toMatchObject(code(409))
    }
    const missing = ledger()
    missing.members.pop()
    await expect(
      commitEdit(env, owner, request(1, { t: 'replaceAll', v: missing })),
    ).rejects.toMatchObject(code(409))
    const newMember = { id: 'e', name: '新增', short: '新' }
    await commitEdit(env, owner, request(1, { t: 'putMember', v: newMember }))
    DB.beforeBatch = () => DB.account({ ...bob, id: 'fifth', memberId: 'e' })
    await expect(undoEdit(env, owner, { rev: 2, requestId: 'remove_new' })).rejects.toMatchObject(
      code(409),
    )
    expect(await headRev(env)).toBe(2)
  })

  it('treats restored rows as administrative even if a backup claims a member created them', async () => {
    const { env } = await ready()
    const changed = ledger()
    changed.bills = [bill('old', { createdBy: 'b' })]
    const replaced = await commitEdit(env, owner, request(1, { t: 'replaceAll', v: changed }))
    expect(replaced.data.bills).toEqual(changed.bills)
    expect((await getSnapshot(env, bob)).editable).toEqual([])
    await expect(commitEdit(env, bob, request(2, { t: 'delBill', id: 'old' }))).rejects.toMatchObject(
      code(403),
    )
    await expect(
      commitEdit(env, owner, request(1, { t: 'replaceAll', v: ledger() })),
    ).rejects.toMatchObject(code(409))
    const restored = await undoEdit(env, owner, { rev: 2, requestId: 'restore' })
    expect(restored.data.bills).toEqual([])
  })

  it('rejects malformed input and oversize UTF-8 rows before persisting', async () => {
    const { env } = await ready()
    const invalid: unknown[] = [
      { t: 'putPayment', v: null },
      { t: 'delMember' },
      { t: 'batch', ops: [] },
      { t: 'putBill', v: bill('constructor') },
      { t: 'putBill', v: bill('bad', { amount: -1 }) },
      { t: 'putBill', v: bill('bad', { amount: 2.25 }) },
      { t: 'putBill', v: bill('bad', { payer: 'missing' }) },
      { t: 'putPayment', v: pay('bad', { amount: 1.1 }) },
      { t: 'putPayment', v: pay('bad', { to: 'b' }) },
      { t: 'replaceAll', v: { ...ledger(), bills: [bill('one'), bill('one')] } },
      { t: 'batch', ops: [{ t: 'replaceAll', v: ledger() }] },
      { t: 'putBill', v: { ...bill('bad'), ...JSON.parse('{"__proto__":{"x":1}}') } },
    ]
    for (const op of invalid)
      await expect(commitEdit(env, owner, request(1, op as Operation))).rejects.toMatchObject(code(400))
    const large = { ...ledger(), bills: [bill('large', { note: '字'.repeat(605000) })] }
    await expect(
      commitEdit(env, owner, request(1, { t: 'replaceAll', v: large })),
    ).rejects.toMatchObject(code(413))
    expect(await headRev(env)).toBe(1)
  })

  it('prevents hidden fields from bypassing member attachment rules or filling a row with metadata', async () => {
    const { env } = await ready()
    const hidden = { ...pay('bad'), photos: ['data:image/jpeg;base64,AA=='] }
    await expect(commitEdit(env, bob, request(1, { t: 'putPayment', v: hidden }))).rejects.toMatchObject(
      code(400),
    )
    const item = { name: '饭', price: 1000, members: ['a'], secret: 'metadata' }
    const extra = bill('invalid', { split: { mode: 'items', members: ['a'], items: [item] } })
    await expect(commitEdit(env, bob, request(1, { t: 'putBill', v: extra }))).rejects.toMatchObject(
      code(400),
    )
    const large = bill('large', { note: '字'.repeat(70000) })
    await expect(commitEdit(env, bob, request(1, { t: 'putBill', v: large }))).rejects.toMatchObject(
      code(413),
    )
    expect(await headRev(env)).toBe(1)
  })
})

describe('D1 optimistic concurrency, history and exact settlements', () => {
  it('accepts retries exactly once, rebases distinct concurrent edits and reports overlap', async () => {
    const { env } = await ready()
    const initial = request(1, put('one'), 'r1')
    const retry = await Promise.all([commitEdit(env, bob, initial), commitEdit(env, bob, initial)])
    expect(retry[0]).toEqual(retry[1])
    expect(await headRev(env)).toBe(2)
    await expect(commitEdit(env, bob, request(1, put('other'), 'r1'))).rejects.toMatchObject(code(409))
    const results = await Promise.all([
      commitEdit(env, bob, request(2, put('two'))),
      commitEdit(env, cat, request(2, put('three'), 'r1')),
    ])
    expect(results.map((x) => x.rev).sort()).toEqual([3, 4])
    const latest = await getSnapshot(env, bob)
    expect(latest.data.bills.map((x) => x.id).sort()).toEqual(['one', 'three', 'two'])
    expect(latest.editable.sort()).toEqual(['one', 'two'])
    await commitEdit(env, bob, request(4, { t: 'putBill', v: bill('one', { note: '修改一' }) }))
    await expect(
      commitEdit(env, bob, request(4, { t: 'putBill', v: bill('one', { note: '修改二' }) })),
    ).rejects.toMatchObject(code(409))
    await expect(commitEdit(env, owner, request(4, { t: 'delBill', id: 'one' }))).rejects.toMatchObject(
      code(409),
    )
    expect(await headRev(env)).toBe(5)
  })

  it('detects two devices adding the same expense under different IDs', async () => {
    const { env } = await ready()
    await commitEdit(env, bob, request(1, put('one')))
    const duplicate = bill('different', { title: bill('one').title })
    await expect(commitEdit(env, cat, request(1, { t: 'putBill', v: duplicate }))).rejects.toMatchObject(
      code(409),
    )
    expect(await headRev(env)).toBe(2)
  })

  it('selectively reverts a change, retaining later unrelated entries and their authorship', async () => {
    const { env } = await ready()
    await commitEdit(env, bob, request(1, put('one')))
    await commitEdit(env, cat, request(2, put('two')))
    const result = await undoEdit(env, owner, { rev: 2, requestId: 'undo' })
    expect(result.rev).toBe(4)
    expect(result.data.bills.map((r) => r.id)).toEqual(['two'])
    expect((await getSnapshot(env, cat)).editable).toEqual(['two'])
    await expect(undoEdit(env, owner, { rev: 2, requestId: 'undo_again' })).rejects.toMatchObject(
      code(409),
    )
    await commitEdit(env, cat, request(4, { t: 'putBill', v: bill('two', { note: '后续修改' }) }))
    await expect(undoEdit(env, owner, { rev: 3, requestId: 'conflicting_undo' })).rejects.toMatchObject(
      code(409),
    )
  })

  it('bounds snapshot payloads while preserving seed data, request receipts and 40 undo levels', async () => {
    const { env, DB } = await ready()
    const original = request(1, put('one'))
    await commitEdit(env, bob, original)
    for (let i = 2; i <= 45; i++) await commitEdit(env, bob, request(i, put('b' + i)))
    const history = await listHistory(env, bob, 500)
    expect(history).toHaveLength(40)
    expect(history[0].sha).toBe('46')
    expect(history.at(-1)?.sha).toBe('7')
    expect(
      DB.sql.prepare('SELECT COUNT(*) AS n FROM ledger_revisions WHERE data IS NOT NULL').get()?.n,
    ).toBe(42)
    expect(DB.sql.prepare('SELECT data FROM ledger_revisions WHERE rev=1').get()?.data).toBe(
      JSON.stringify(ledger()),
    )
    expect(DB.sql.prepare('SELECT data FROM ledger_revisions WHERE rev=2').get()?.data).toBeNull()
    expect((await commitEdit(env, bob, original)).rev).toBe(46)
    await expect(commitEdit(env, bob, request(2, put('stale')))).rejects.toMatchObject(code(409))
    await expect(undoEdit(env, owner, { rev: 6, requestId: 'expired' })).rejects.toMatchObject(code(409))
    expect((await undoEdit(env, owner, { rev: 7, requestId: 'earliest' })).rev).toBe(47)
  })

  it('checks settlement allocations against the real ledger, date, group completeness and current revision', async () => {
    setRateTable(rates.rates)
    const data = ledger()
    data.bills = [
      bill('one'),
      bill('two', { split: { mode: 'equal', members: ['c'], rounding: 'minor' } }),
    ]
    const { env } = await ready(data)
    const group = (d: Ledger) =>
      settlementPayments(d, planSettlement(d, { kind: 'all', mode: 'split' }), { date: '2026-11-03' })
    const batch = (v: ReturnType<typeof group>): Operation => ({
      t: 'batch',
      ops: v.map((p) => ({ t: 'putPayment', v: p })),
    })
    const rows = group(data)
    expect(rows).toHaveLength(2)
    await expect(commitEdit(env, bob, request(1, batch(rows)))).rejects.toMatchObject(code(403))
    await expect(
      commitEdit(env, owner, request(1, batch(rows.map((p) => ({ ...p, date: '2026-10-30' }))))),
    ).rejects.toMatchObject(code(409))
    const fake = { ...data, bills: [bill('one', { amount: 2000 }), data.bills[1]] }
    await expect(commitEdit(env, owner, request(1, batch(group(fake))))).rejects.toMatchObject(code(409))
    const settled = await commitEdit(env, owner, request(1, batch(rows)))
    expect(debtsPairwise(settled.data, 'split')).toEqual([])
    await expect(commitEdit(env, owner, request(1, batch(group(data))))).rejects.toMatchObject(code(409))
    await expect(
      commitEdit(env, owner, request(2, { t: 'delPayment', id: rows[0].id })),
    ).rejects.toMatchObject(code(400))
    const undone = await commitEdit(
      env,
      owner,
      request(2, { t: 'batch', ops: rows.map((row) => ({ t: 'delPayment', id: row.id })) }),
    )
    expect(undone.data.payments).toEqual([])
    expect(debtsPairwise(undone.data, 'split')).toEqual(debtsPairwise(data, 'split'))
  })
})
