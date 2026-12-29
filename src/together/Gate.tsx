import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ArrowRight,
  Check,
  Clock3,
  Languages,
  LockKeyhole,
  LogOut,
  RefreshCw,
  ShieldCheck,
  UserRound,
} from 'lucide-react'
import { InlineError, Spinner } from '../components/ui'
import { readText, writeText } from '../ledger'
import { init } from '../store'
import supper from '../assets/supper.webp'
import { api, ApiError, onSignedOut, setUser, siteOnline } from './api'
import type { InvitePreview, SessionInfo } from './contract'
import './together.css'

const pendingKey = 'onigiri.join'
const signIn = '/signin-with-chatgpt?return_to=%2F'
export const signOut = '/signout-with-chatgpt?return_to=%2F'

// Keep invitations out of server logs, analytics and OAuth return URLs.
// sessionStorage survives a same-tab sign-in and is cleared after joining.
function readInvite() {
  const fromURL = location.hash.match(/^#\/join\/([A-Za-z0-9_-]{43})$/)?.[1]
  if (location.hash.startsWith('#/join/')) {
    history.replaceState(null, '', location.pathname)
    try {
      if (fromURL)
        sessionStorage.setItem(pendingKey, JSON.stringify([fromURL, Date.now() + 30 * 60 * 1000]))
      else sessionStorage.removeItem(pendingKey)
    } catch {
      /* Browsers that block storage can rescan after signing in. */
    }
    return fromURL || 'invalid'
  }
  try {
    const [token, expires] = JSON.parse(sessionStorage.getItem(pendingKey) || '[]')
    if (expires > Date.now() && typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(token))
      return token
    sessionStorage.removeItem(pendingKey)
  } catch {
    /* no stored invite */
  }
  return ''
}

export function clearInvite() {
  try {
    sessionStorage.removeItem(pendingKey)
  } catch {
    /* no storage */
  }
}

export function Gate({ children }: { children: ReactNode }) {
  const [token, setToken] = useState(readInvite)
  const [info, setInfo] = useState<SessionInfo>()
  const [preview, setPreview] = useState<InvitePreview>()
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [name, setName] = useState('')
  const [copied, setCopied] = useState(false)
  const [english, setEnglish] = useState(() => readText('fz.lang') === 'en')
  const active = useRef(0)
  const tr = (zh: string, en: string) => (english ? en : zh)
  function forget() {
    clearInvite()
    setToken('')
    setPreview(undefined)
  }

  function accept(next: SessionInfo) {
    if (next.account) {
      forget()
      setUser(next.account)
      void init()
    } else if (next.waiting) forget()
    setInfo(next)
  }

  function failure(reason: unknown) {
    if (reason instanceof ApiError) {
      if (reason.code === 'email')
        return tr(reason.message, 'Use the ChatGPT account to which this invitation was addressed.')
      if (reason.code === 'expired')
        return tr(reason.message, 'This invitation is no longer valid. Ask the owner for a new one.')
      if (reason.code === 'input') return tr(reason.message, 'Please check the information you entered.')
      if (reason.code === 'limit')
        return tr(reason.message, 'Try again later or ask the ledger owner for help.')
      if (!english) return reason.message
    }
    return tr('网络连接中断，请重试。', 'Could not connect. Check your network and try again.')
  }

  async function check(invite = token, silent = false) {
    const sequence = ++active.current
    if (!silent) {
      setLoading(true)
      setError('')
    }
    try {
      const next = await api<SessionInfo>('/session', {})
      if (active.current !== sequence) return
      accept(next)
      if (next.signedIn && !next.account && !next.waiting && invite) {
        const details = await api<InvitePreview>('/preview', { token: invite })
        if (active.current === sequence) setPreview(details)
      }
      if (active.current === sequence) setError('')
    } catch (reason) {
      if (active.current === sequence) setError(failure(reason))
    } finally {
      if (active.current === sequence) setLoading(false)
    }
  }
  useEffect(() => {
    void check()
    const reload = () => {
      history.replaceState(null, '', '/')
      location.reload()
    }
    const watchHash = () => {
      if (!location.hash.startsWith('#/join/')) return
      const next = readInvite()
      setToken(next)
      setPreview(undefined)
      void check(next)
    }
    const onRestore = (e: PageTransitionEvent) => {
      if (e.persisted) reload()
    }
    const protect = () => {
      document.documentElement.dataset.leaving = 'true'
    }
    const off = onSignedOut(reload)
    window.addEventListener('hashchange', watchHash)
    window.addEventListener('pageshow', onRestore)
    window.addEventListener('pagehide', protect)
    return () => {
      off()
      active.current++
      window.removeEventListener('hashchange', watchHash)
      window.removeEventListener('pageshow', onRestore)
      window.removeEventListener('pagehide', protect)
    }
  }, [])
  useEffect(() => {
    if (info?.account) return
    document.documentElement.lang = english ? 'en' : 'zh-CN'
    document.title = tr('饭团记 · 一起记', 'Onigiri · Together')
    const refresh = () => {
      if (!document.hidden && !busy && !loading && siteOnline()) void check(token, true)
    }
    const ticket = info?.waiting?.id ? setInterval(refresh, 5000) : undefined
    window.addEventListener('online', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      clearInterval(ticket)
      window.removeEventListener('online', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [info?.waiting?.id, info?.account, english, busy, loading, token])

  async function submit(withdraw = false) {
    if (busy || loading) return
    const sequence = ++active.current
    setBusy(true)
    setError('')
    try {
      const next = await api<SessionInfo>(
        withdraw ? '/withdraw' : '/join',
        withdraw ? { id: info?.waiting?.id } : { token, name },
      )
      if (sequence === active.current) accept(next)
    } catch (reason) {
      if (sequence === active.current) {
        if (reason instanceof ApiError && ['session', 'already', 'expired'].includes(reason.code)) {
          setPreview(undefined)
          await check()
        } else setError(failure(reason))
      }
    } finally {
      setBusy(false)
    }
  }

  if (info?.account) return <>{children}</>

  const retry = (
    <button type="button" className="btn wide" disabled={loading || busy} onClick={() => void check()}>
      <RefreshCw />
      {tr('重新检查', 'Check again')}
    </button>
  )
  const invite = !!token
  const inviteUrl = invite && token !== 'invalid' ? location.origin + '/#/join/' + token : ''
  const signed = !!info?.signedIn
  const waiting = info?.waiting
  const direct = preview?.memberName
  const text = loading
    ? tr('正在确认身份', 'Checking your account')
    : !info
      ? tr('暂时无法连接', 'Could not connect')
      : !signed
        ? invite
          ? tr('朋友邀你一起记账', 'Join your friends')
          : tr('这顿饭，一起记', 'Share the meal. Split the bill.')
        : waiting
          ? tr('已提交加入申请', 'Request sent')
          : preview
            ? direct
              ? tr('确认你的身份', 'Confirm your profile')
              : tr('申请加入账本', 'Request access')
            : invite
              ? tr('检查邀请', 'Check your invitation')
              : tr('需要账本邀请', 'Invitation required')

  return (
    <main className="together-landing">
      <header className="together-brand">
        <div className="brand">
          <img src="/icons/mark.svg" width={42} height={42} alt="" />
          {tr('饭团记', 'Onigiri')}
        </div>
        <button
          className="btn sm"
          onClick={() => {
            writeText('fz.lang', english ? 'zh' : 'en')
            setEnglish(!english)
          }}
        >
          <Languages size={16} />
          {english ? '中文' : 'English'}
        </button>
      </header>
      <section className="welcome-ticket">
        <div className="welcome-art" aria-hidden="true">
          <div className="welcome-sun" />
          <img src={supper} alt="" width={960} height={640} fetchPriority="high" />
        </div>
        <div className="welcome-copy">
          <div className="welcome-kicker">
            {waiting ? <Clock3 size={15} /> : <ShieldCheck size={16} />}
            {tr('一起记 · 共享账本', 'Together · Shared ledger')}
          </div>
          <h1>{text}</h1>
          {loading ? (
            <div className="welcome-busy" role="status">
              <Spinner size={24} />
            </div>
          ) : (
            <>
              <InlineError error={error} />
              {!info ? (
                retry
              ) : !signed ? (
                <>
                  <p>
                    {invite
                      ? tr(
                          '用自己的 ChatGPT 账号登录，再确认加入。',
                          'Sign in with your own ChatGPT account to review this invitation.',
                        )
                      : tr(
                          '拍小票、分餐费、记还款。和朋友一起，把每顿饭的账算清楚。',
                          'Scan receipts, split expenses and track payments with friends.',
                        )}
                  </p>
                  <a className="btn primary wide" target="_top" href={signIn}>
                    {tr('使用 ChatGPT 登录', 'Sign in with ChatGPT')}
                    <ArrowRight />
                  </a>
                  <div className="welcome-note">
                    <LockKeyhole size={15} />
                    {tr('只有受邀成员可以查看账本', 'Only invited members can see this ledger')}
                  </div>
                  {inviteUrl && (
                    <details
                      className="open-elsewhere"
                      open={/MicroMessenger|Weibo|QQ\//i.test(navigator.userAgent)}
                    >
                      <summary>{tr('扫码后无法登录？', 'Trouble signing in?')}</summary>
                      <p>
                        {tr(
                          '复制邀请链接，用 Safari 或 Chrome 打开。',
                          'Copy your invite link and open it in Safari or Chrome.',
                        )}
                      </p>
                      <div className="row">
                        <input
                          readOnly
                          aria-label={tr('邀请链接', 'Invite link')}
                          value={inviteUrl}
                          onFocus={(e) => e.target.select()}
                        />
                        <button
                          type="button"
                          className="btn sm"
                          onClick={async (e) => {
                            const input = e.currentTarget.previousElementSibling as HTMLInputElement
                            try {
                              await navigator.clipboard.writeText(inviteUrl)
                              setCopied(true)
                            } catch {
                              input.focus()
                              input.select()
                            }
                          }}
                        >
                          {copied ? tr('已复制', 'Copied') : tr('复制链接', 'Copy')}
                        </button>
                      </div>
                    </details>
                  )}
                </>
              ) : (
                <>
                  <div className="welcome-account">
                    <UserRound size={17} />
                    <span>{info.email}</span>
                  </div>
                  {waiting ? (
                    <>
                      <p role="status">
                        {tr(
                          '已用「' + waiting.name + '」申请。管理员确认后，这里会自动打开账本。',
                          'You requested access as ' +
                            waiting.name +
                            '. This page opens automatically once approved.',
                        )}
                      </p>
                      {retry}
                      <button
                        className="text-btn"
                        type="button"
                        disabled={busy}
                        onClick={() => void submit(true)}
                      >
                        {tr('撤回申请', 'Withdraw request')}
                      </button>
                    </>
                  ) : preview ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault()
                        void submit()
                      }}
                    >
                      {direct ? (
                        <>
                          <strong className="welcome-name">{direct}</strong>
                          <p>
                            {tr(
                              '确认后，当前账号将绑定此成员。如果这不是你的名字，请联系管理员。',
                              'Your account will link to this member. If the name is wrong, ask the owner for help.',
                            )}
                          </p>
                        </>
                      ) : (
                        <>
                          <label className="field">
                            <span>{tr('你的昵称', 'Your name')}</span>
                            <input
                              value={name}
                              onChange={(e) => setName(e.target.value)}
                              placeholder={tr('填一个朋友认得的名字', 'A name your friends recognize')}
                              required
                              maxLength={28}
                              autoComplete="nickname"
                            />
                          </label>
                          <p>
                            {tr(
                              '管理员会看到你的昵称和账号邮箱，确认后你就能一起记账。',
                              'The owner will see your name and email to approve your request.',
                            )}
                          </p>
                        </>
                      )}
                      <button className="btn primary wide" disabled={busy || (!direct && !name.trim())}>
                        {busy ? <Spinner /> : <Check />}
                        {direct ? tr('确认加入', 'Confirm and join') : tr('提交申请', 'Request access')}
                      </button>
                    </form>
                  ) : (
                    <>
                      {!invite && (
                        <p>
                          {tr(
                            '这个账号还未加入。请用手机扫描朋友发来的邀请二维码，或打开邀请链接。',
                            'Scan a friend’s invitation code or open their invite link to join.',
                          )}
                        </p>
                      )}
                      {retry}
                      {invite && (
                        <button
                          className="text-btn"
                          onClick={() => {
                            forget()
                            setError('')
                          }}
                        >
                          {tr('放弃这个邀请', 'Dismiss invitation')}
                        </button>
                      )}
                    </>
                  )}
                  <a className="welcome-logout" href={signOut} target="_top">
                    <LogOut size={15} />
                    {tr('切换 ChatGPT 账号', 'Switch ChatGPT account')}
                  </a>
                </>
              )}
            </>
          )}
        </div>
      </section>
    </main>
  )
}
