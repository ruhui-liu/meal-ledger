import type { Language } from '../types'
import { isSafeId } from '../validation'

export interface Config {
  owner: string
  repo: string
  branch: string
  basePath: string
  path: string
  ledger: string
  token: string
  me: string
}

export function language(): Language {
  try {
    return localStorage.getItem('fz.lang') === 'en' ? 'en' : 'zh'
  } catch {
    return 'zh'
  }
}

export const tr = (zh: string, en: string) => (language() === 'en' ? en : zh)

export const messageOf = (err: unknown) =>
  err instanceof Error
    ? err.message
    : tr('无法完成操作，请重试', 'Could not complete the operation. Try again.')

export function storageError(err: unknown) {
  if (err instanceof Error && err.name === 'QuotaExceededError') {
    return new Error(
      tr(
        '本机存储空间不足，请备份账本并释放空间后重试。',
        'Device storage is full. Back up your ledger and free up space.',
      ),
    )
  }
  return new Error(
    tr(
      '无法访问本机存储，请允许浏览器保存网站数据。',
      'Unable to access storage. Allow this browser to save site data.',
    ),
  )
}

export function stored<T>(key: string, fallback: T): T {
  try {
    const value = localStorage.getItem(key)
    return value === null ? fallback : (JSON.parse(value) ?? fallback)
  } catch {
    return fallback
  }
}

export function saveSetting(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch (err) {
    throw storageError(err)
  }
}

// GitHub Pages projects under one account share an origin. Never adopt another
// project's legacy credentials on a first visit to a different project.
const defaultPath = 'data/ledger.json'
const owner = globalThis.location?.hostname.match(/^([^.]+)\.github\.io$/i)?.[1] ?? ''
const segment = globalThis.location?.pathname.split('/').filter(Boolean)[0] ?? ''
const repo = owner ? (segment && !/\.html?$/i.test(segment) ? segment : owner + '.github.io') : ''
const deployment =
  (globalThis.location?.pathname ?? '/').replace(/\/index\.html?$/i, '').replace(/\/+$/, '') || '/'
const prefix = 'fz.v2:' + deployment
const configKey = prefix + ':config'
const migrationKey = 'fz.v2:migrated-from'
const old = stored<Partial<Config>>('fz.config', {})
const migration = () => stored<{ deployment: string; scope: string } | null>(migrationKey, null)
const previous = migration()
export const legacyAllowed =
  (!previous || previous.deployment === deployment) &&
  (!owner ||
    (!old.token && !old.owner && !old.repo) ||
    (typeof old.owner === 'string' &&
      old.owner.toLowerCase() === owner.toLowerCase() &&
      typeof old.repo === 'string' &&
      old.repo.toLowerCase() === repo.toLowerCase()))

export const scope = (c: Config) =>
  JSON.stringify([deployment, c.owner.toLowerCase(), c.repo.toLowerCase(), c.branch, c.basePath])
export const bookKey = (c: Config) => scope(c) + ':' + c.ledger
export const dataDir = (c: Config) => c.basePath.slice(0, c.basePath.lastIndexOf('/') + 1)
export const modeOf = (c: Config) => (c.owner ? (c.token ? 'github' : 'readonly') : 'local')
export const bundled = (c: Config) =>
  !c.owner ||
  (c.owner.toLowerCase() === owner.toLowerCase() &&
    c.repo.toLowerCase() === repo.toLowerCase() &&
    c.branch === 'main' &&
    c.basePath === defaultPath)

export function withLedger(c: Config, id: string): Config {
  if (id !== '' && !isSafeId(id)) throw new Error(tr('账本编号无效', 'Invalid ledger ID'))
  return { ...c, ledger: id, path: id ? dataDir(c) + 'ledgers/' + id + '.json' : c.basePath }
}

const mergeConfig = (c: Config, patch: Partial<Config>): Config => {
  const owner = (patch.owner ?? c.owner).trim()
  const repo = (patch.repo ?? c.repo).trim()
  const sameRepo =
    owner.toLowerCase() === c.owner.toLowerCase() && repo.toLowerCase() === c.repo.toLowerCase()
  const branch = owner ? (patch.branch ?? c.branch).trim() || 'main' : 'main'
  const path = patch.path === c.path ? undefined : patch.path
  const basePath = owner ? (path ?? patch.basePath ?? c.basePath).trim() || defaultPath : defaultPath
  const next: Config = {
    owner,
    repo,
    branch,
    basePath,
    path: basePath,
    ledger: '',
    me: patch.me ?? (sameRepo ? c.me : ''),
    token: owner ? (patch.token ?? (sameRepo ? c.token : '')).trim() : '',
  }
  return withLedger(next, scope(next) === scope(c) ? c.ledger : '')
}

function validPath(path: string) {
  return (
    !path.includes('..') &&
    path.split('/').every((part) => /^[\p{L}\p{N}_-][\p{L}\p{N}_. -]*$/u.test(part))
  )
}

export function configFor(c: Config, patch: Partial<Config>): Config {
  const next = mergeConfig(c, patch)
  if (next.owner || next.repo) {
    if (!/^[\w-]+$/.test(next.owner) || !/^[\w-][\w.-]*$/.test(next.repo)) {
      throw new Error(
        tr('请填写正确的 GitHub 用户名和仓库名', 'Enter a valid GitHub owner and repository'),
      )
    }
    if (!validPath(next.branch) || /[ ]|\.lock(?:\/|$)|\.(?:\/|$)/.test(next.branch)) {
      throw new Error(tr('分支名称无效', 'Invalid branch name'))
    }
    if (
      !validPath(next.basePath) ||
      !next.basePath.endsWith('.json') ||
      /(^|\/)(?:ledgers|rates)\.json$/.test(next.basePath)
    ) {
      throw new Error(
        tr('请输入账本 JSON 文件的相对路径', 'Enter the relative path to the ledger JSON file'),
      )
    }
    if (/[^\x21-\x7e]/.test(next.token)) throw new Error(tr('Token 格式无效', 'Invalid token'))
  }
  return next
}

export function initialConfig(): Config {
  const defaults: Config = {
    owner,
    repo,
    basePath: defaultPath,
    path: defaultPath,
    branch: 'main',
    token: '',
    me: '',
    ledger: '',
  }
  const saved = stored<Partial<Config> | null>(configKey, null)
  const legacy = legacyAllowed ? old : {}
  const requested = saved ?? { ...legacy, owner: legacy.owner || owner, repo: legacy.repo || repo }
  const id = saved?.ledger ?? (legacyAllowed ? stored('fz.ledger', '') : '')
  try {
    const next = configFor(defaults, requested)
    return withLedger(next, isSafeId(id) ? id : '')
  } catch {
    return defaults
  }
}

export function saveConfigRecord(c: Config) {
  saveSetting(configKey, { ...c, path: c.basePath })
  // Remove a superseded legacy token, keeping unrelated v1 preferences.
  if (legacyAllowed && old.token && old.token !== c.token) {
    const legacy = stored<Partial<Config>>('fz.config', {})
    if (legacy.token === old.token) {
      delete legacy.token
      saveSetting('fz.config', legacy)
    }
  }
}

export function assertActiveConfig(c: Config) {
  const active = initialConfig()
  if (scope(active) !== scope(c) || active.token !== c.token) {
    throw new Error(
      tr(
        '其他窗口已修改同步设置，请重新加载网页。',
        'Sync settings changed in another window. Reload this page.',
      ),
    )
  }
}

export function usesLegacy(c: Config) {
  if (!legacyAllowed) return false
  const source = migration()
  if (source) return source.scope === scope(c)
  saveSetting(migrationKey, { deployment, scope: scope(c) })
  return true
}

export function randomId() {
  const bytes = crypto.getRandomValues(new Uint8Array(12))
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}
