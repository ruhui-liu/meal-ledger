// Fail closed if any ledger or media were copied to a public Pages artifact.
import { strict as assert } from 'node:assert'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
const out = 'dist-pages'
const data = join(out, 'data')
assert.deepEqual((await readdir(data)).sort(), ['ledger.json', 'rates.json'])
assert.deepEqual(JSON.parse(await readFile(join(data, 'ledger.json'), 'utf8')), {
  version: 1,
  members: [],
  bills: [],
  payments: [],
})
assert.deepEqual(await readFile(join(data, 'rates.json')), await readFile('data/rates.json'))
const source = JSON.parse(await readFile('data/ledger.json', 'utf8'))
const markers = [
  ...source.bills.map((b) => b.id),
  ...source.payments.map((p) => p.id),
  ...source.members.map((m) => m.avatar?.slice(120, 200)),
  ...source.members.flatMap((m) => Object.values(m.qr || {})),
  ...source.bills.flatMap((b) => b.photos || []),
]
  .filter((v) => typeof v === 'string' && v.length >= 12)
  .map((v) => v.slice(0, 96))
for (const path of await readdir(out, { recursive: true })) {
  assert.ok(
    !/^(?:.*[/\\])?(?:receipts|qr|ledgers)(?:[/\\]|$)/.test(path),
    'Unexpected ledger media directory',
  )
  if (!/\.(?:m?js|css|json|webmanifest|html|svg)$/i.test(path)) continue
  const content = await readFile(join(out, path), 'utf8')
  assert.ok(!markers.some((s) => content.includes(s)), 'Ledger marker found in ' + path)
}
console.log('Pages artifact verified. No ledger entries or private media included.')
