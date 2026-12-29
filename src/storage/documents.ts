import type { Ledger, LedgerInfo, Rates } from '../types'
import { isSafeId, isSafeImage, parseLedger } from '../validation'
import { type Config, language, randomId, stored, tr } from './config'
import { type Pending, type Revision, project } from './changes'

export interface Catalog {
  rates: Rates
  ledgers: LedgerInfo[]
}

export interface Book {
  base: Ledger
  pending: Pending[]
  media: Record<string, string>
  history: Revision[]
  lastSync: number | null
}

export const newBook = (base: Ledger): Book => ({
  base,
  pending: [],
  media: {},
  history: [],
  lastSync: null,
})

export function ratesFrom(doc: unknown): Rates {
  if (
    !doc ||
    typeof doc !== 'object' ||
    !('rates' in doc) ||
    !doc.rates ||
    typeof doc.rates !== 'object'
  )
    return {}
  return Object.fromEntries(
    Object.entries(doc.rates).filter(
      ([date, rate]) =>
        /^\d{4}-\d{2}-\d{2}$/.test(date) &&
        typeof rate === 'number' &&
        Number.isFinite(rate) &&
        rate > 0,
    ),
  )
}

export function indexFrom(doc: unknown): LedgerInfo[] {
  if (doc && typeof doc === 'object' && 'ledgers' in doc && Array.isArray(doc.ledgers)) {
    const ids = new Set()
    const valid = doc.ledgers.every((row) => {
      if (
        !row ||
        (row.id !== '' && !isSafeId(row.id)) ||
        typeof row.name !== 'string' ||
        !row.name.trim() ||
        ids.has(row.id)
      )
        return false
      ids.add(row.id)
      return true
    })
    if (valid) return doc.ledgers
  }
  throw new Error(
    tr('账本列表格式错误，请检查 ledgers.json。', 'Invalid ledger index. Check ledgers.json.'),
  )
}

export function legacyCatalog(c: Config): Catalog {
  return {
    rates: ratesFrom({ rates: stored('fz.unionpay', {}) }),
    ledgers: indexFrom({ ledgers: stored(c.owner ? 'fz.ledgers' : 'fz.local.ledgers', []) }),
  }
}

export function legacyBook(c: Config, seed?: Ledger): Book | null {
  const suffix = c.ledger ? ':' + c.ledger : ''
  let data: Ledger | null, pending: Pending[]
  try {
    const key = (c.owner ? 'fz.cache' : 'fz.local') + suffix
    data = JSON.parse(localStorage.getItem(key) ?? 'null')
    pending = JSON.parse(localStorage.getItem('fz.pending' + suffix) ?? '[]')
  } catch {
    // Never seed a new writable ledger over an unreadable previous version.
    throw new Error(
      tr(
        '旧版账本或待同步记录无法读取，原始内容仍保留在本机。',
        'Previous ledger or pending edits unreadable. Original data was preserved.',
      ),
    )
  }
  if (!data && !seed) return null
  const book = newBook(parseLedger(data ?? seed, language()))
  if (!Array.isArray(pending))
    throw new Error(tr('旧版待同步记录格式错误', 'Invalid pending edits from the previous version'))
  if (!pending.length) return book
  const displayed = project(book.base, pending)
  if (!c.owner) return newBook(displayed)
  return { ...book, pending, media: planMedia(displayed, book) }
}

export function mapPhotos(
  doc: Ledger,
  transform: (source: string, folder: 'qr' | 'receipts') => string,
): Ledger {
  return {
    ...doc,
    members: doc.members.map((member) =>
      !member.qr
        ? member
        : {
            ...member,
            qr: Object.fromEntries(
              Object.entries(member.qr).map(([name, value]) => [name, transform(value, 'qr')]),
            ),
          },
    ),
    bills: doc.bills.map((bill) =>
      !bill.photos
        ? bill
        : {
            ...bill,
            photos: bill.photos.map((source) => transform(source, 'receipts')),
          },
    ),
  }
}

// Keep unsent pictures in the durable local projection so opening and exporting
// the ledger works offline. Each file has a stable destination across retries.
export function planMedia(target: Ledger, book: Book): Record<string, string> {
  const refs: Record<string, string> = {}
  const previous = new Map<string, string>()
  for (const [ref, value] of Object.entries(book.media))
    previous.set(ref.split('/')[1] + ':' + value, ref)
  mapPhotos(book.base, (source, folder) => {
    if (source.startsWith('data:')) previous.set(folder + ':' + source, '')
    return source
  })
  mapPhotos(target, (source, folder) => {
    if (!source.startsWith('data:')) return source
    if (!isSafeImage(source, folder)) throw new Error(tr('图片格式错误', 'Invalid image format'))
    const key = folder + ':' + source
    let ref = previous.get(key)
    if (ref === '') return source
    if (!ref || !ref.startsWith('media/' + folder + '/')) {
      const ext = source.startsWith('data:image/png')
        ? 'png'
        : source.startsWith('data:image/webp')
          ? 'webp'
          : 'jpg'
      ref = 'media/' + folder + '/' + randomId() + '.' + ext
      previous.set(key, ref)
    }
    refs[ref] = source
    return source
  })
  return refs
}

export function remoteDocument(target: Ledger, media: Book['media']): Ledger {
  const refs = new Map(
    Object.entries(media).map(([ref, source]) => [ref.split('/')[1] + ':' + source, ref]),
  )
  return mapPhotos(target, (source, folder) => refs.get(folder + ':' + source) ?? source)
}

export function inlinePending(target: Ledger, media: Book['media']): Ledger {
  return mapPhotos(target, (source) => media[source] ?? source)
}
