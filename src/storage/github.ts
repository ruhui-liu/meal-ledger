import type { Ledger } from '../types'
import { parseLedger } from '../validation'
import type { HistoryEntry } from './changes'
import { type Config, assertActiveConfig, bundled, dataDir, language, messageOf, tr } from './config'
import { indexFrom } from './documents'

const encodedPath = (path: string) => path.split('/').map(encodeURIComponent).join('/')
const repoUrl = (c: Config) =>
  'https://api.github.com/repos/' + encodeURIComponent(c.owner) + '/' + encodeURIComponent(c.repo)
const fileUrl = (c: Config, path: string) => repoUrl(c) + '/contents/' + encodedPath(path)
export const rawUrl = (c: Config, path: string) =>
  'https://raw.githubusercontent.com/' + encodedPath([c.owner, c.repo, c.branch, path].join('/'))

function toBase64(bytes: Uint8Array) {
  let result = ''
  for (let i = 0; i < bytes.length; i += 0x8000)
    result += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(result)
}

function fromBase64(encoded: string) {
  return new TextDecoder().decode(
    Uint8Array.from(atob(encoded.replace(/\s/g, '')), (ch) => ch.charCodeAt(0)),
  )
}

export class HttpError extends Error {
  constructor(public status: number) {
    const messages: Record<number, string> = {
      401: tr('Token 无效或已过期', 'Invalid or expired token'),
      403: tr('权限不足或请求次数超限', 'Permission denied or API rate limit reached'),
      404: tr(
        '未找到账本，请检查仓库、分支、文件路径和权限',
        'Ledger not found. Check repository, branch, path and permissions.',
      ),
      409: tr('账本已更改，请重试', 'Ledger changed. Please retry.'),
      422: tr('GitHub 无法接受这次写入，请核对配置', 'GitHub rejected the update. Check your settings.'),
      429: tr('GitHub 请求次数超限，请稍后重试', 'GitHub rate limit reached. Please try again later.'),
    }
    super(
      (messages[status] ?? tr('读取或保存失败', 'Could not read or save')) + ' (HTTP ' + status + ')',
    )
  }
}

export function retryable(err: unknown) {
  return err instanceof HttpError && (err.status === 409 || err.status === 422)
}

// Only API requests to a fixed origin receive credentials. Raw files and
// bundled files never receive a token, not even via a redirected request.
async function request(
  url: string,
  token = '',
  body?: unknown,
  raw = false,
  method = body ? 'PUT' : 'GET',
): Promise<Response> {
  const headers: Record<string, string> = {}
  if (token && !url.startsWith('https://api.github.com/'))
    throw new Error(tr('凭据仅限 GitHub API 使用', 'Credentials are restricted to the GitHub API'))
  if (token) headers.Authorization = 'Bearer ' + token
  if (url.startsWith('https://api.github.com/')) {
    headers.Accept = raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json'
  }
  if (body) headers['Content-Type'] = 'application/json'
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), body ? 30000 : 15000)
  try {
    const response = await fetch(url, {
      method,
      headers,
      // Firefox can skip the controlling worker for an offline no-store
      // request. Revalidate local images while online, allowing the worker
      // to fall back to the exact cached file when the origin is unreachable.
      cache: url.startsWith('./data/media/') ? 'no-cache' : 'no-store',
      redirect: token ? 'error' : 'follow',
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    })
    if (!response.ok) throw new HttpError(response.status)
    return response
  } catch (err) {
    if (err instanceof HttpError) throw err
    throw new Error(
      tr('网络连接失败，请检查网络后重试。', 'Connection failed. Check your network and try again.'),
    )
  } finally {
    clearTimeout(timer)
  }
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    throw invalidFile()
  }
}

function invalidFile() {
  return new Error(
    tr('文件内容不是有效的 JSON，请核对数据路径。', 'Invalid JSON. Check the data file path.'),
  )
}

export async function localFile(path: string) {
  return readJson(await request('./' + encodedPath(path)))
}

interface FileResult {
  data: unknown
  sha: string | null
}

export async function getFile(c: Config, path: string): Promise<FileResult> {
  const url = fileUrl(c, path) + '?ref=' + encodeURIComponent(c.branch)
  let response
  try {
    response = await request(url, c.token)
  } catch (err) {
    if (!c.token && err instanceof HttpError && [403, 429].includes(err.status)) {
      return { data: await readJson(await request(rawUrl(c, path))), sha: null }
    }
    throw err
  }
  const file = (await response.json()) as { content?: string; sha?: string }
  if (!file.sha || typeof file.sha !== 'string') throw invalidFile()
  if (!file.content) {
    // Contents API omits content over 1 MB. Read the exact same blob by SHA
    // so a concurrent change cannot pair an old SHA with a new document.
    const blob = repoUrl(c) + '/git/blobs/' + encodeURIComponent(file.sha)
    return { data: await readJson(await request(blob, c.token, undefined, true)), sha: file.sha }
  }
  try {
    return { data: JSON.parse(fromBase64(file.content)), sha: file.sha }
  } catch {
    throw invalidFile()
  }
}

export async function readLedger(c: Config) {
  const { data, sha } = await getFile(c, c.path)
  return { data: parseLedger(data, language()), sha }
}

export async function readIndex(c: Config) {
  try {
    const response = await getFile(c, dataDir(c) + 'ledgers.json')
    return { ledgers: indexFrom(response.data), sha: response.sha }
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) return { ledgers: [], sha: null }
    throw err
  }
}

export async function gitData(c: Config, route: string, body?: unknown) {
  assertActiveConfig(c)
  if (!c.token) throw new Error(tr('请填写 GitHub Token', 'Add a GitHub token'))
  const method = body ? (route.startsWith('refs/') ? 'PATCH' : 'POST') : 'GET'
  const response = await request(repoUrl(c) + '/git/' + route, c.token, body, false, method)
  return (await response.json()) as { sha?: string; tree?: { sha: string }; object?: { sha: string } }
}

export async function putFile(
  c: Config,
  path: string,
  data: Ledger | { ledgers: unknown[] },
  sha: string | null,
  message: string,
) {
  if (!c.token) throw new Error(tr('请填写 GitHub Token', 'Add a GitHub token'))
  const encoded = toBase64(new TextEncoder().encode(JSON.stringify(data, null, 2) + '\n'))
  await request(fileUrl(c, path), c.token, {
    content: encoded,
    branch: c.branch,
    message,
    ...(sha ? { sha } : {}),
  })
}

export async function fetchMedia(c: Config, ref: string): Promise<string> {
  const path = dataDir(c) + ref
  const local = './' + encodedPath(path)
  let response
  try {
    response = c.token
      ? await request(
          fileUrl(c, path) + '?ref=' + encodeURIComponent(c.branch),
          c.token,
          undefined,
          true,
        )
      : await request(c.owner ? rawUrl(c, path) : local)
  } catch (err) {
    if (!c.owner || !bundled(c)) throw err
    response = await request(local)
  }
  const bytes = new Uint8Array(await response.arrayBuffer())
  // A static host can return the HTML shell with HTTP 200 for missing files.
  // Report this rather than silently exporting a damaged backup.
  const prefix = String.fromCharCode(...bytes.subarray(0, 12))
  const mime = prefix.startsWith('\xff\xd8\xff')
    ? 'jpeg'
    : prefix.startsWith('\x89PNG\r\n\x1a\n')
      ? 'png'
      : prefix.startsWith('RIFF') && prefix.endsWith('WEBP')
        ? 'webp'
        : ''
  if (!mime) throw new Error(tr('无法读取图片', 'Invalid image'))
  return 'data:image/' + mime + ';base64,' + toBase64(bytes)
}

export async function testRepository(c: Config) {
  try {
    if (!c.owner || !c.repo)
      throw new Error(tr('请填写用户名和仓库名', 'Enter the repository owner and name'))
    const res = await request(repoUrl(c), c.token)
    const repo = (await res.json()) as { permissions?: { push?: boolean }; private?: boolean }
    // Repository metadata alone does not verify the selected branch and file.
    await readLedger(c)
    const canPush = !!c.token && !!repo.permissions?.push
    return {
      ok: true,
      canPush,
      private: repo.private,
      message: canPush
        ? tr('连接成功，账本可读取。', 'Connected. Ledger is readable.')
        : c.token
          ? tr('能读取账本，无法确认写入权限。', 'Readable. Write access could not be confirmed.')
          : tr('连接成功，当前为只读模式。', 'Connected in read-only mode.'),
    }
  } catch (err) {
    return { ok: false, message: messageOf(err) }
  }
}

export async function remoteHistory(c: Config, limit: number): Promise<HistoryEntry[]> {
  const params = new URLSearchParams({ path: c.path, sha: c.branch, per_page: String(limit) })
  const res = await request(repoUrl(c) + '/commits?' + params, c.token)
  type Author = { name?: string; date?: string }
  const commits = (await res.json()) as Array<{
    sha: string
    parents?: { sha: string }[]
    author?: { login?: string }
    commit: { message: string; author?: Author; committer?: Author }
  }>
  return commits.map((entry) => ({
    sha: entry.sha,
    parent: entry.parents?.[0]?.sha ?? null,
    message: entry.commit.message.split('\n')[0],
    date: entry.commit.author?.date ?? entry.commit.committer?.date ?? '',
    author: entry.author?.login ?? entry.commit.author?.name ?? '',
  }))
}
