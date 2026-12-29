import sharp from 'sharp'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { mediaResponse } from '../server/files'
import { commitEdit, getSnapshot, headRev, seedLedger, undoEdit } from '../server/ledger'
import {
  bill,
  bob,
  cat,
  disabled,
  harness,
  ledger,
  owner,
  request,
  type LocalD1,
} from './together-ledger-harness'

const connections: LocalD1[] = []
const photos: string[] = []
beforeAll(async () => {
  const sample = sharp({
    create: { width: 8, height: 9, channels: 3, background: { r: 230, g: 150, b: 0 } },
  })
  for (const format of ['jpeg', 'png', 'webp'] as const) {
    const bytes = await sample.clone().toFormat(format).toBuffer()
    photos.push('data:image/' + format + ';base64,' + bytes.toString('base64'))
  }
})
afterEach(() => {
  for (const db of connections.splice(0)) db.sql.close()
})
async function ready() {
  const local = harness()
  connections.push(local.DB)
  await seedLedger(local.env, ledger())
  for (const actor of [owner, bob, cat, disabled]) local.DB.account(actor, actor !== disabled)
  return local
}

describe('private shared attachments', () => {
  it('moves browser receipts to immutable R2 paths, preserving bytes and response MIME types', async () => {
    const { env, BUCKET } = await ready()
    const upload = request(1, { t: 'putBill', v: bill('food', { photos: [...photos, photos[0]] }) })
    const result = await commitEdit(env, bob, upload)
    const refs = result.data.bills[0].photos!
    expect(BUCKET.writes).toBe(3)
    expect(refs[0]).toBe(refs[3])
    expect(JSON.stringify(result.data)).not.toContain('data:image')
    expect(await commitEdit(env, bob, upload)).toEqual(result)
    expect(BUCKET.writes).toBe(3)
    for (const [index, key] of refs.entries()) {
      expect(key).toMatch(/^media\/receipts\/[a-f0-9]{64}\.(jpg|png|webp)$/)
      const source = photos[index % 3]
      const [type, encoded] = source.slice(5).split(';base64,')
      const response = await mediaResponse(env, cat, key)
      expect(response.headers.get('Content-Type')).toBe(type)
      expect(response.headers.get('Cache-Control')).toContain('no-store')
      expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff')
      expect(Buffer.from(await response.arrayBuffer()).toString('base64')).toBe(encoded)
    }
    expect((await getSnapshot(env, cat)).data.bills[0].photos).toEqual(refs)
  })

  it('keeps avatars inline, scopes QR and receipt keys independently and validates both before upload', async () => {
    const { env, BUCKET } = await ready()
    const m = { ...ledger().members[0], avatar: photos[2], qr: { 微信支付: photos[1] } }
    const add = await commitEdit(env, owner, request(1, { t: 'putMember', v: m }))
    const qr = add.data.members[0].qr!['微信支付']
    expect(qr).toMatch(/^media\/qr\/[a-f0-9]{64}\.png$/)
    expect(add.data.members[0].avatar).toBe(photos[2])
    const next = await commitEdit(
      env,
      bob,
      request(2, { t: 'putBill', v: bill('one', { photos: [photos[1]] }) }),
    )
    const receipt = next.data.bills[0].photos![0]
    expect(receipt).toBe(qr.replace('qr/', 'receipts/'))
    expect(BUCKET.writes).toBe(2)
    await expect(
      commitEdit(env, bob, request(3, { t: 'putBill', v: bill('two', { photos: [qr] }) })),
    ).rejects.toMatchObject({ status: 400 })
    const invalid = { ...m, avatar: 'data:image/jpeg;base64,AAAA' }
    await expect(
      commitEdit(env, owner, request(3, { t: 'putMember', v: invalid })),
    ).rejects.toMatchObject({ status: 400 })
    expect(BUCKET.writes).toBe(2)
  })

  it('checks active account, latest references and path syntax before opening an R2 object', async () => {
    const { env, BUCKET } = await ready()
    const uploaded = await commitEdit(
      env,
      bob,
      request(1, { t: 'putBill', v: bill('food', { photos: [photos[0]] }) }),
    )
    const ref = uploaded.data.bills[0].photos![0]
    await expect(mediaResponse(env, disabled, ref)).rejects.toMatchObject({ status: 403 })
    await expect(mediaResponse(env, { ...cat, memberId: 'a' }, ref)).rejects.toMatchObject({
      status: 403,
    })
    for (const bad of [
      'media/../ledger.json',
      'media/receipts/%2e%2e.jpg',
      'https://example.org/image.jpg',
      photos[0],
    ]) {
      await expect(mediaResponse(env, bob, bad)).rejects.toMatchObject({ status: 404 })
    }
    await commitEdit(env, bob, request(2, { t: 'delBill', id: 'food' }))
    expect(BUCKET.items.has(ref)).toBe(true)
    await expect(mediaResponse(env, owner, ref)).rejects.toMatchObject({ status: 404 })
    await expect(
      commitEdit(env, cat, request(3, { t: 'putBill', v: bill('other', { photos: [ref] }) })),
    ).rejects.toMatchObject({ status: 403 })
    expect(BUCKET.reads).toBe(0)
    await undoEdit(env, owner, { rev: 3, requestId: 'restore_media' })
    expect((await mediaResponse(env, cat, ref)).status).toBe(200)
    BUCKET.items.delete(ref)
    await expect(mediaResponse(env, bob, ref)).rejects.toMatchObject({ status: 404 })
  })

  it('rejects missing backup objects, disguised files, truncated data and format mismatches without partial storage', async () => {
    const { env, BUCKET } = await ready()
    const missing = { ...ledger(), bills: [bill('one', { photos: ['media/receipts/missing.jpg'] })] }
    await expect(
      commitEdit(env, owner, request(1, { t: 'replaceAll', v: missing })),
    ).rejects.toMatchObject({ status: 400 })
    const script = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>').toString('base64')
    for (const bad of [
      'data:image/svg+xml;base64,' + script,
      'data:image/jpeg;base64,' + script,
      'data:image/png;base64,A',
      'data:image/webp;base64,AA==',
      photos[0].slice(0, -20),
      photos[1].slice(0, -4),
      photos[2].slice(0, -4),
      photos[0].replace('image/jpeg', 'image/png'),
      photos[1].replace('image/png', 'image/webp'),
      photos[2].replace('image/webp', 'image/jpeg'),
    ]) {
      const badBill = bill('bad', { photos: [photos[0], bad] })
      await expect(commitEdit(env, bob, request(1, { t: 'putBill', v: badBill }))).rejects.toMatchObject(
        { status: 400 },
      )
    }
    expect(BUCKET.writes).toBe(0)
    expect(await headRev(env)).toBe(1)
  })

  it('does not publish a staged object after account revocation or commit on failed R2 writes', async () => {
    const { env, DB, BUCKET } = await ready()
    const upload = request(1, { t: 'putBill', v: bill('food', { photos: [photos[0]] }) })
    DB.beforeBatch = () => DB.sql.exec("UPDATE accounts SET active=0 WHERE id='acct_b'")
    await expect(commitEdit(env, bob, upload)).rejects.toMatchObject({ status: 403 })
    const [unpublished] = BUCKET.items.keys()
    await expect(mediaResponse(env, owner, unpublished)).rejects.toMatchObject({ status: 404 })
    expect(await headRev(env)).toBe(1)
    BUCKET.put = async () => {
      throw new Error('Temporary R2 failure')
    }
    await expect(commitEdit(env, cat, upload)).rejects.toThrow('Temporary R2 failure')
    expect(await headRev(env)).toBe(1)
  })
})
