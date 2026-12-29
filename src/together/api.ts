import type { LoginInfo } from './contract'

let user: LoginInfo | null = null
let signedOut: (() => void) | undefined
let securityEpoch = 0

// Some WebKit environments report navigator.onLine=false even while the
// authenticated origin is reachable. A successful uncached API call is
// stronger evidence until the next connectivity transition.
let reachableDespiteHint = false
export function siteOnline() {
  if (globalThis.navigator?.onLine !== false) {
    reachableDespiteHint = false
    return true
  }
  return reachableDespiteHint
}
if (typeof window !== 'undefined')
  window.addEventListener('offline', () => {
    reachableDespiteHint = false
  })

export function currentUser() {
  return user
}

export function setUser(account: LoginInfo | null) {
  if (account?.id !== user?.id) securityEpoch++
  user = account
}

export function onSignedOut(fn: () => void) {
  signedOut = fn
  return () => {
    if (signedOut === fn) signedOut = undefined
  }
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code = 'request',
  ) {
    super(message)
  }
}

async function request(path: string, payload?: unknown): Promise<Response> {
  const epoch = securityEpoch
  const identity = user?.id
  const headers = new Headers({ Accept: 'application/json', 'X-Onigiri': 'together' })
  if (identity) headers.set('X-Onigiri-Account', identity)
  if (payload !== undefined) headers.set('Content-Type', 'application/json')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), payload === undefined ? 18000 : 60000)
  let response: Response
  try {
    response = await fetch('/api' + path, {
      headers,
      method: payload === undefined ? 'GET' : 'POST',
      body: payload === undefined ? undefined : JSON.stringify(payload),
      cache: 'no-store',
      credentials: 'same-origin',
      mode: 'same-origin',
      // WebKit sends Origin: null on POST under the page's no-referrer policy.
      // Share only the origin on these same-origin, non-redirecting API calls.
      referrerPolicy: 'strict-origin',
      redirect: 'error',
      signal: controller.signal,
    })
  } catch {
    throw new ApiError(0, '网络连接中断，请联网后再试。', 'network')
  } finally {
    clearTimeout(timer)
  }
  if (epoch !== securityEpoch) throw new ApiError(401, '登录状态已变更，请重新打开。', 'session')
  if (!response.ok) {
    const detail = await response.json().catch(() => null)
    if (epoch !== securityEpoch) throw new ApiError(401, '登录状态已变更，请重新打开。', 'session')
    if (identity && (response.status === 401 || detail?.code === 'session')) {
      setUser(null)
      signedOut?.()
    }
    throw new ApiError(response.status, detail?.message || '服务暂时不可用，请稍后重试。', detail?.code)
  }
  reachableDespiteHint = globalThis.navigator?.onLine === false
  return response
}

export async function api<T>(path: string, payload?: unknown): Promise<T> {
  const epoch = securityEpoch
  const response = await request(path, payload)
  const result = await response.json().catch(() => {
    throw new ApiError(502, '服务器响应异常，请重新加载。')
  })
  if (epoch !== securityEpoch) throw new ApiError(401, '登录状态已变更，请重新打开。', 'session')
  return result as T
}

export const apiMedia = (path: string) => request(path)
