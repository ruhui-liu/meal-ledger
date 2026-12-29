import type { Ledger, LedgerInfo } from '../types'
import { isSafeImage, parseLedger } from '../validation'
import { includesRestore, project, reconcile, sameLedger, SyncConflict } from './changes'
import { type Config, assertActiveConfig, dataDir, language, tr, withLedger } from './config'
import { type Book, remoteDocument } from './documents'
import { gitData, putFile, readIndex, readLedger, retryable } from './github'

type FileChange = { path: string; content: string } | { path: string; sha: string }
const branch = (c: Config) => 'heads/' + c.branch.split('/').map(encodeURIComponent).join('/')
const file = (path: string, value: unknown) => ({ path, content: JSON.stringify(value, null, 2) + '\n' })

function checked(value?: string) {
  if (!value || !/^[a-zA-Z0-9_-]+$/.test(value))
    throw new Error(tr('远端版本无效', 'Invalid repository revision'))
  return value
}

async function currentHead(c: Config) {
  return checked((await gitData(c, 'ref/' + branch(c))).object?.sha)
}

// A new book + its index, or a transaction + all of its photos, must appear in
// one commit. Only a fast-forward from the exact head we read may publish them.
async function publishFiles(c: Config, head: string, files: FileChange[], message: string) {
  const parent = await gitData(c, 'commits/' + head)
  const tree = await gitData(c, 'trees', {
    base_tree: checked(parent.tree?.sha),
    tree: files.map((entry) => ({ ...entry, mode: '100644', type: 'blob' })),
  })
  const commit = await gitData(c, 'commits', { message, tree: checked(tree.sha), parents: [head] })
  await gitData(c, 'refs/' + branch(c), { sha: checked(commit.sha), force: false })
}

export async function createRemoteLedger(c: Config, item: LedgerInfo, data: Ledger, message: string) {
  for (let attempt = 1; ; attempt++) {
    const head = await currentHead(c)
    const index = await readIndex({ ...c, branch: head })
    if (index.ledgers.some((row) => row.id === item.id)) return index.ledgers
    const ledgers = [...index.ledgers, item]
    try {
      await publishFiles(
        c,
        head,
        [file(withLedger(c, item.id).path, data), file(dataDir(c) + 'ledgers.json', { ledgers })],
        message,
      )
      return ledgers
    } catch (err) {
      if (retryable(err) && attempt < 4) continue
      // A connection can drop after the server has already accepted the ref.
      assertActiveConfig(c)
      const verified = await readIndex(c).catch(() => null)
      if (verified?.ledgers.some((row) => row.id === item.id)) return verified.ledgers
      throw err
    }
  }
}

async function mediaBlobs(c: Config, media: Book['media']): Promise<FileChange[]> {
  const changes: FileChange[] = []
  for (const [ref, value] of Object.entries(media)) {
    if (
      !isSafeImage(ref) ||
      ref.startsWith('data:') ||
      !isSafeImage(value) ||
      !value.startsWith('data:')
    ) {
      throw new Error(tr('待同步的图片无效', 'Invalid pending image'))
    }
    const blob = await gitData(c, 'blobs', { encoding: 'base64', content: value.split(',')[1] })
    changes.push({ path: dataDir(c) + ref, sha: checked(blob.sha) })
  }
  return changes
}

// A network batch is a fixed prefix of the durable queue. Later changes may
// be appended while any of these requests are in flight.
export async function uploadBatch(c: Config, batch: Book, checkQueue: () => Promise<void>) {
  const { base, pending, media } = batch
  if (globalThis.navigator?.onLine === false) {
    throw new Error(tr('离线保存，联网后自动同步。', 'Saved offline. Will sync when reconnected.'))
  }
  const target = parseLedger(remoteDocument(project(base, pending), media), language())
  const replace = pending.some((item) => !item.selective && includesRestore(item.op))
  const author = target.members.find((row) => row.id === c.me)?.short
  const message =
    pending
      .map((item) => item.msg)
      .join(' · ')
      .slice(0, 180) + (author ? ' (by ' + author + ')' : '')
  const multiFile = Object.keys(media).length > 0
  let blobs: FileChange[] | undefined
  for (let attempt = 1; ; attempt++) {
    assertActiveConfig(c)
    const head = multiFile ? await currentHead(c) : null
    const remote = await readLedger(head ? { ...c, branch: head } : c)
    let result
    try {
      result = reconcile(base, target, remote.data, replace)
    } catch (err) {
      // Both inputs are valid. A failed merge can also be a referential
      // conflict, e.g. a participant removed on the other device.
      if (err instanceof SyncConflict) throw err
      throw new SyncConflict(
        tr('本机和远端记录有关联冲突，请核对。', 'Review conflicting linked records.'),
      )
    }
    if (sameLedger(result, remote.data)) return { result, target }
    if (!remote.sha)
      throw new Error(tr('无法验证远程版本，请重试。', 'Cannot verify the remote version. Try again.'))
    await checkQueue()
    const next = { ...result, updatedAt: new Date().toISOString() }
    if (head) blobs ??= await mediaBlobs(c, media)
    try {
      assertActiveConfig(c)
      if (head && blobs) await publishFiles(c, head, [...blobs, file(c.path, next)], message)
      else await putFile(c, c.path, next, remote.sha, message)
      return { result: next, target }
    } catch (err) {
      if (!retryable(err) || attempt >= 4) throw err
    }
  }
}
