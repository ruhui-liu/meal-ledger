import type { Ledger } from '../src/types'
import { isSafeId, isSafeImage } from '../src/validation'
import { fail, type Actor, type Env } from './common'

const MiB = 1024 * 1024
const types = { jpeg: 'jpg', png: 'png', webp: 'webp' } as const
type Format = keyof typeof types
type Folder = 'qr' | 'receipts'

export const activeAccount = 'id = ? AND member_id = ? AND role = ? AND active = 1'
export function credentials(actor: Actor) {
  if (
    !actor ||
    typeof actor.id !== 'string' ||
    !actor.id ||
    !isSafeId(actor.memberId) ||
    (actor.role !== 'owner' && actor.role !== 'member')
  )
    fail(403, '请先以本账本的有效账号登录')
  return [actor.id, actor.memberId, actor.role]
}

export async function sha256(bytes: Uint8Array<ArrayBuffer>) {
  const result = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(result), (n) => n.toString(16).padStart(2, '0')).join('')
}

function invalidImage(): never {
  fail(400, '图片损坏或格式不符，请重新选择 JPEG、PNG 或 WebP 图片')
}

function dimensions(width: number, height: number) {
  if (!width || !height || width > 8192 || height > 8192 || width * height > 4096 * 4096)
    fail(400, '图片分辨率无效或过大，请先缩小图片')
}

// Check raster headers, frame dimensions and container boundaries without
// decoding a potentially very large bitmap inside a Worker.
function checkFrame(bytes: Uint8Array, format: Format) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  const n = bytes.length
  if (n < 24) invalidImage()
  if (format === 'png') {
    if (
      view.getUint32(0) !== 0x89504e47 ||
      view.getUint32(4) !== 0x0d0a1a0a ||
      view.getUint32(8) !== 13 ||
      view.getUint32(12) !== 0x49484452
    )
      invalidImage()
    dimensions(view.getUint32(16), view.getUint32(20))
    let pixels = false
    for (let p = 8; p + 12 <= n;) {
      const size = view.getUint32(p)
      const tag = view.getUint32(p + 4)
      p += 12 + size
      if (tag === 0x49444154 && size) pixels = true // IDAT
      if (tag === 0x49454e44 && !size && p === n && pixels) return // IEND
      if (tag === 0x6163544c) invalidImage() // No animation.
    }
    invalidImage()
  }
  if (format === 'webp') {
    if (
      view.getUint32(0) !== 0x52494646 || // RIFF
      view.getUint32(4, true) + 8 !== n ||
      view.getUint32(8) !== 0x57454250 // WEBP
    )
      invalidImage()
    let pixels = false
    for (let p = 12; p + 8 <= n;) {
      const tag = view.getUint32(p)
      const size = view.getUint32(p + 4, true)
      const start = p + 8
      p = start + size + (size & 1)
      if (p > n) invalidImage()
      if (tag === 0x56503858) {
        // VP8X
        if (size !== 10 || bytes[start] & 2) invalidImage()
        dimensions(
          (view.getUint32(start + 4, true) & 0xffffff) + 1,
          (view.getUint32(start + 6, true) >>> 8) + 1,
        )
      } else if (tag === 0x5650384c) {
        // VP8L
        if (size < 6 || bytes[start] !== 0x2f) invalidImage()
        const bits = view.getUint32(start + 1, true)
        dimensions((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1)
        pixels = true
      } else if (tag === 0x56503820) {
        // VP8
        if (size < 11 || (view.getUint32(start + 2) & 0xffffff) !== 0x9d012a) invalidImage()
        dimensions(view.getUint16(start + 6, true) & 0x3fff, view.getUint16(start + 8, true) & 0x3fff)
        pixels = true
      }
      if (p === n && pixels) return
    }
    invalidImage()
  }
  if (view.getUint16(0) !== 0xffd8 || view.getUint16(n - 2) !== 0xffd9) invalidImage()
  let frame = false
  for (let p = 2; p < n - 4;) {
    if (bytes[p++] !== 0xff) invalidImage()
    while (bytes[p] === 0xff) p++
    const marker = bytes[p++]
    if (p + 2 > n) invalidImage()
    const length = view.getUint16(p)
    if (length < 2 || p + length > n - 2) invalidImage()
    if (marker === 0xda && frame && p + length < n - 2) return // Start of scan.
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      if (length < 8) invalidImage()
      dimensions(view.getUint16(p + 5), view.getUint16(p + 3))
      frame = true
    }
    p += length
  }
  invalidImage()
}

function decodeImage(value: string, maxBytes: number) {
  if (value.length > Math.ceil(maxBytes / 3) * 4 + 32) fail(413, '图片过大，请先压缩后再保存')
  const match = /^data:image\/(jpeg|png|webp);base64,/.exec(value)
  if (!match || !isSafeImage(value)) invalidImage()
  const format = match[1] as Format
  const encoded = value.slice(match[0].length)
  let raw: string
  try {
    raw = atob(encoded)
  } catch {
    invalidImage()
  }
  if (raw.length > maxBytes) fail(413, '图片过大，请先压缩后再保存')
  if (btoa(raw) !== encoded) invalidImage()
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  checkFrame(bytes, format)
  return { format, bytes }
}

export function mediaRefs(data: Ledger) {
  const keys = new Set<string>()
  for (const member of data.members) for (const ref of Object.values(member.qr ?? {})) keys.add(ref)
  for (const bill of data.bills) for (const ref of bill.photos ?? []) keys.add(ref)
  return [...keys]
}

// Stage and validate the whole edit before writing any attachment. Content
// addressing makes retries safe and keeps a losing CAS from overwriting a file.
export async function stageMedia(data: Ledger, current?: Ledger, allowImport = false) {
  const known = new Set(current ? mediaRefs(current) : [])
  const avatars = new Set(current?.members.map((m) => m.avatar))
  const uploads = new Map<string, ReturnType<typeof decodeImage>>()
  const imported = new Set<string>()
  let bytes = 0
  const resolve = async (value: string, folder: Folder) => {
    if (!isSafeImage(value, folder)) invalidImage()
    if (!value.startsWith('data:')) {
      if (!known.has(value)) {
        if (!allowImport) fail(403, '不能引用未关联到当前账本的附件')
        imported.add(value)
      }
      return value
    }
    const decoded = decodeImage(value, 4 * MiB)
    bytes += decoded.bytes.length
    if (bytes > 12 * MiB) fail(413, '附件合计过大，请分次保存')
    const key = 'media/' + folder + '/' + (await sha256(decoded.bytes)) + '.' + types[decoded.format]
    uploads.set(key, decoded)
    return key
  }

  // parseLedger has already created fresh member, QR, bill and photo containers.
  for (const member of data.members) {
    if (member.avatar && !avatars.has(member.avatar)) decodeImage(member.avatar, 256 * 1024)
    if (member.qr) {
      for (const [type, ref] of Object.entries(member.qr)) {
        if (!known.has(ref)) member.qr[type] = await resolve(ref, 'qr')
      }
    }
  }
  for (const bill of data.bills) {
    if (!bill.photos) continue
    for (const [i, ref] of bill.photos.entries()) {
      if (!known.has(ref)) bill.photos[i] = await resolve(ref, 'receipts')
    }
  }
  for (const key of uploads.keys()) imported.delete(key)
  if (uploads.size + imported.size > 24) fail(413, '一次最多新增或导入 24 张附件，请分次保存')

  return async (env: Env) => {
    for (const key of imported) {
      const file = await env.BUCKET.head(key)
      if (!file || !file.size) fail(400, '找不到备份中的附件，请导入包含图片的完整备份')
    }
    for (const [key, { format, bytes }] of uploads) {
      await env.BUCKET.put(key, bytes, {
        onlyIf: { etagDoesNotMatch: '*' },
        httpMetadata: { contentType: 'image/' + format },
      })
    }
  }
}

export async function mediaResponse(env: Env, actor: Actor, ref: string): Promise<Response> {
  if (!isSafeImage(ref) || !ref.startsWith('media/')) fail(404, '找不到此附件')
  const row = await env.DB.prepare(
    'SELECT (SELECT media FROM ledger_revisions ORDER BY rev DESC LIMIT 1) AS media FROM accounts WHERE ' +
      activeAccount,
  )
    .bind(...credentials(actor))
    .first<{ media: string | null }>()
  if (!row) fail(403, '此账号已失效或绑定已变更，请重新登录')
  if (!row.media || !(JSON.parse(row.media) as string[]).includes(ref)) fail(404, '找不到此附件')
  const file = await env.BUCKET.get(ref)
  if (!file) fail(404, '找不到此附件')
  const format = ref.endsWith('.webp') ? 'webp' : ref.endsWith('.png') ? 'png' : 'jpeg'
  return new Response(file.body as unknown as ReadableStream<Uint8Array>, {
    headers: {
      'Content-Type': 'image/' + format,
      'Content-Length': String(file.size),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cross-Origin-Resource-Policy': 'same-origin',
    },
  })
}
