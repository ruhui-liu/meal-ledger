import { together } from './together/contract'
import { currentUser, siteOnline } from './together/api'
import { useUpdate } from './updates'
import { navigateTo, usePageNavigation } from './sheetNavigation'
import { parsePreferences } from './preferences'
import { useState, useEffect, useRef, useSyncExternalStore, useCallback, type ReactNode } from 'react'
import {
  LayoutGrid,
  ReceiptText,
  ArrowRightLeft,
  ChartNoAxesCombined,
  Settings,
  Search,
  QrCode,
  UserRound,
  CloudCheck,
  CloudOff,
  CloudUpload,
  HardDrive,
  CircleCheck,
  CircleAlert,
  WifiOff,
  Info,
  Plus,
} from 'lucide-react'
import {
  Context,
  type AppContext,
  type Confirm,
  type Page,
  type Panel,
  type Preferences,
  type Toast,
  useApp,
} from './context'
import {
  currencies,
  errorText,
  read,
  readText,
  startMonth,
  translate,
  write,
  writeText,
  type Filters,
} from './ledger'
import * as Store from './store'
import { Avatar, ConfirmDialog, IconButton, Spinner } from './components/ui'
import { Routes, ModalRouter } from './routes'
import type { Language } from './types'

const pages: Record<Page, { zh: string; en: string; icon: typeof LayoutGrid }> = {
  home: { zh: '总览', en: 'Overview', icon: LayoutGrid },
  bills: { zh: '账目', en: 'Entries', icon: ReceiptText },
  balances: { zh: '结算', en: 'Settle', icon: ArrowRightLeft },
  stats: { zh: '统计', en: 'Insights', icon: ChartNoAxesCombined },
  settings: { zh: '设置', en: 'Settings', icon: Settings },
}
const pageFromHash = (): Page => {
  const slug = location.hash.replace(/^#\/?/, '').split(/[/?]/)[0]
  return Object.hasOwn(pages, slug) ? (slug as Page) : 'home'
}
const link = (p: Page) => '#/' + (p === 'home' ? '' : p)
const menuPages: Page[] = ['home', 'bills', 'balances', 'stats']
function Nav({ mobile = false }: { mobile?: boolean }) {
  const { tr, page, go, show } = useApp()
  return (
    <nav className={mobile ? 'tabbar' : 'topnav'} aria-label={tr('主导航', 'Main navigation')}>
      {menuPages.map((key, i) => {
        const { zh, en, icon: Icon } = pages[key]
        return (
          <NavItem
            key={key}
            extra={
              mobile && i === 2 ? (
                <button className="tab-add" onClick={() => show({ kind: 'editor' })}>
                  <span>
                    <Plus size={26} strokeWidth={2.3} />
                  </span>
                  {tr('记一笔', 'Add')}
                </button>
              ) : null
            }
          >
            <a
              href={link(key)}
              aria-current={page === key ? 'page' : undefined}
              onClick={(ev) => {
                ev.preventDefault()
                go(key)
              }}
            >
              <Icon aria-hidden size={mobile ? 22 : 18} />
              {tr(zh, en)}
            </a>
          </NavItem>
        )
      })}
    </nav>
  )
}
function NavItem({ extra, children }: { extra: ReactNode; children: ReactNode }) {
  return (
    <>
      {extra}
      {children}
    </>
  )
}
export function StatusButton() {
  const { tr, state, show } = useApp()
  const [online, setOnline] = useState(together ? siteOnline() : navigator.onLine)
  useEffect(() => {
    const update = () => setOnline(together ? siteOnline() : navigator.onLine)
    window.addEventListener('offline', update)
    window.addEventListener('online', update)
    return () => {
      window.removeEventListener('offline', update)
      window.removeEventListener('online', update)
    }
  }, [])
  const busy = state.status === 'saving' || state.status === 'loading'
  const local = state.mode === 'local'
  const isError = !!state.error
  const Icon = busy
    ? Spinner
    : !online
      ? WifiOff
      : isError
        ? CloudOff
        : state.pending
          ? CloudUpload
          : local
            ? HardDrive
            : CloudCheck
  const title = busy
    ? tr('处理中', 'Working…')
    : !online
      ? tr('离线', 'Offline')
      : state.pending
        ? tr('待同步', 'Pending') + ' ' + state.pending
        : isError
          ? tr('同步异常', 'Sync issue')
          : local
            ? tr('本地保存', 'On device')
            : state.mode === 'readonly'
              ? tr('只读', 'Read-only')
              : tr('已同步', 'Synced')
  return (
    <button
      type="button"
      className={'status-btn ' + (state.pending || isError ? 'warning' : '')}
      title={title}
      aria-label={title}
      onClick={() => show({ kind: 'sync' })}
    >
      <Icon size={17} />
      <span>{title}</span>
    </button>
  )
}
function Header() {
  const { tr, go, show, me, member, page, state } = useApp()
  const owner = together && currentUser()?.role === 'owner'
  const requests = state.requests || 0
  const profile = tr('我的身份', 'My profile') + (me ? ' · ' + member(me).name : '')
  return (
    <>
      <header className={together ? 'topbar together-bar' : 'topbar'}>
        <div className="wrap top-inner">
          <a
            href="#/"
            className="brand"
            onClick={(e) => {
              e.preventDefault()
              go('home')
            }}
          >
            <img src="./icons/mark.svg" alt="" width={42} height={42} />
            <span>{tr('饭团记', 'Onigiri')}</span>
          </a>
          <Nav />
          <div className="header-tools">
            {owner && (
              <button type="button" className="invite-shortcut" onClick={() => show({ kind: 'sync' })}>
                <QrCode size={17} />
                <span>{requests ? tr('申请', 'Review') : tr('邀请', 'Invite')}</span>
                {requests > 0 && <b>{requests}</b>}
              </button>
            )}
            <StatusButton />
            <span className="header-divider" />
            <IconButton
              label={tr('搜索账目', 'Search entries')}
              onClick={() => show({ kind: 'search' })}
            >
              <Search size={20} />
            </IconButton>
            <IconButton
              label={tr('设置', 'Settings')}
              className={page === 'settings' ? 'active' : ''}
              onClick={() => go('settings')}
            >
              <Settings size={20} />
            </IconButton>
            <button
              type="button"
              className="profile"
              aria-label={profile}
              title={profile}
              onClick={() => show({ kind: together ? 'sync' : 'identity' })}
            >
              {me ? <Avatar id={me} size={35} /> : <UserRound size={19} />}
            </button>
          </div>
        </div>
      </header>
      <Nav mobile />
    </>
  )
}

export function App() {
  usePageNavigation()
  const update = useUpdate()
  const state = useSyncExternalStore(Store.subscribe, Store.getSnapshot)
  const d = state.data
  const [page, setPage] = useState<Page>(pageFromHash)
  const [filters, setFilters] = useState<Filters>({})
  const [lang, setLanguage] = useState<Language>(() => (readText('fz.lang') === 'en' ? 'en' : 'zh'))
  const [monthOverride, chooseMonth] = useState('')
  const month = monthOverride || startMonth(d)
  const [masked, setMasked] = useState(false)
  const [prefs, setPreferences] = useState<Preferences>(() => parsePreferences(read('fz.prefs', {})))
  const [panels, setPanels] = useState<Panel[]>([])
  const [question, askUser] = useState<{ request: Confirm; resolve: (yes: boolean) => void } | null>(
    null,
  )
  const [notice, display] = useState<{ message: string; kind: Parameters<Toast>[1] } | null>(null)
  const timer = useRef<number>(0)
  const toast = useCallback<Toast>((message, kind = 'success') => {
    clearTimeout(timer.current)
    display({ message, kind })
    timer.current = window.setTimeout(() => display(null), kind === 'error' ? 5200 : 2800)
  }, [])
  const tr = (zh: string, en: string) => (lang === 'zh' ? zh : en)
  const setLang = (next: Language) => {
    writeText('fz.lang', next)
    setLanguage(next)
  }
  const setPrefs = (patch: Partial<Preferences>) =>
    setPreferences((p) => {
      const next = { ...p, ...patch }
      write('fz.prefs', next)
      return next
    })
  const me = d.members.find((m) => m.id === Store.getConfig().me)?.id || ''
  const book = Store.ledgerName()
  const identify = async (id: string) => {
    await Store.saveConfig({ me: id })
    setPrefs({ balScope: id ? 'me' : 'all' })
    toast(id ? tr('已切换身份', 'Profile updated') : tr('已切换至全员视角', 'Viewing the group'))
  }
  const show = useCallback(
    (panel: Panel) => {
      if (
        together &&
        (['identity', 'books'].includes(panel.kind) ||
          (currentUser()?.role !== 'owner' && ['member', 'methods', 'backup'].includes(panel.kind)))
      ) {
        panel = { kind: 'sync' }
      } else if (together && !Store.canWrite() && ['editor', 'member'].includes(panel.kind)) {
        void Store.refresh()
        return
      } else if (!Store.canWrite() && ['editor', 'member'].includes(panel.kind)) {
        toast(
          readText('fz.lang') === 'en'
            ? 'Read-only ledger. Connect to write or use a local copy.'
            : '当前为只读，请先连接可写仓库或使用本地账本',
          'info',
        )
        panel = { kind: 'sync' }
      } else if (panel.kind === 'editor' && !Store.getSnapshot().data.members.length) {
        panel = { kind: 'members' }
      }
      setPanels((x) => [...x, panel])
    },
    [toast],
  )
  const back = () => setPanels((x) => x.slice(0, -1))
  const close = () => setPanels([])
  const ask = (request: Confirm) => new Promise<boolean>((resolve) => askUser({ request, resolve }))
  const go = (to: Page, filters: Filters = {}) => {
    close()
    setPage(to)
    setFilters(filters)
    navigateTo(link(to))
    window.scrollTo(0, 0)
  }
  const save: AppContext['save'] = async (op, msg, expected) => {
    const synced = await Store.commit(op, msg, expected)
    toast(
      synced ? tr('已保存', 'Saved') : tr('已保存在本机，等待同步', 'Saved on device, sync pending'),
      synced ? 'success' : 'info',
    )
  }
  useEffect(() => {
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en'
    document.title =
      lang === 'zh'
        ? pages[page].zh + (together ? ' · 饭团记 · 一起记' : ' · 饭团记')
        : pages[page].en + (together ? ' · Onigiri · Together' : ' · Onigiri')
  }, [lang, page])
  const scope = JSON.stringify([
    Store.getConfig().owner,
    Store.getConfig().repo,
    Store.getConfig().branch,
    Store.getConfig().basePath,
    state.ledger,
  ])
  useEffect(() => {
    chooseMonth('')
    setFilters({})
  }, [scope])
  const [changedElsewhere, markChange] = useState(false)
  const blocked = !!(
    panels.length ||
    question ||
    !state.loaded ||
    state.status === 'saving' ||
    state.status === 'loading'
  )
  useEffect(() => Store.watchTabs(() => markChange(true)), [])
  useEffect(() => {
    if (!changedElsewhere || blocked) return
    markChange(false)
    Store.loadFromOtherTab().catch((err) => toast(errorText(err), 'error'))
  }, [changedElsewhere, blocked, toast])
  useEffect(() => {
    const check = () => {
      const now = Store.getSnapshot()
      if (
        !blocked &&
        document.visibilityState === 'visible' &&
        (together ? siteOnline() : navigator.onLine) &&
        now.mode !== 'local' &&
        !now.pending &&
        now.lastSync &&
        Date.now() - now.lastSync > 300000
      )
        void Store.refresh()
    }
    document.addEventListener('visibilitychange', check)
    return () => document.removeEventListener('visibilitychange', check)
  }, [blocked])
  const routed = useRef(false)
  useEffect(() => {
    const onHash = () => {
      setPage(pageFromHash())
      setFilters({})
      close()
      window.scrollTo(0, 0)
      const [path, query] = location.hash.replace(/^#\/?/, '').split('?')
      const [route, id] = path.split('/')
      const params = new URLSearchParams(query)
      if (together && (route === 'invite' || route === 'sync')) {
        show({ kind: 'sync' })
        history.replaceState(null, '', link(pageFromHash()))
      } else if (route === 'history' || route === 'search' || route === 'members') {
        show({ kind: route })
        history.replaceState(null, '', link(pageFromHash()))
      } else if (route === 'add' || route === 'pay' || route === 'edit') {
        const from = params.get('from'),
          to = params.get('to')
        const ids = Store.getSnapshot().data.members.map((m) => m.id)
        const amounts = Object.fromEntries(
          currencies.flatMap((cur) => {
            const amount = Number(params.get(cur))
            return amount > 0 && Number.isFinite(amount) ? [[cur, amount]] : []
          }),
        )
        const due =
          route === 'pay' && !id && from && to && from !== to && ids.includes(from) && ids.includes(to)
            ? { from, to, amounts }
            : undefined
        const copy = route === 'add' && !id ? params.get('copy') || undefined : undefined
        show({ kind: 'editor', type: route === 'pay' ? 'payment' : 'bill', id, copy, due })
        history.replaceState(null, '', link(pageFromHash()))
      }
    }
    if (state.loaded && !routed.current) {
      routed.current = true
      onHash()
    }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [state.loaded, show])
  useEffect(() => {
    const onKeys = (e: KeyboardEvent) => {
      if (!state.loaded || panels.length || question || e.isComposing || e.repeat) return
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        show({ kind: 'search' })
      } else if (
        !e.metaKey &&
        !e.altKey &&
        !e.ctrlKey &&
        e.key === 'n' &&
        !(e.target instanceof Element && e.target.closest('input,textarea,select,[contenteditable]'))
      ) {
        e.preventDefault()
        show({ kind: 'editor' })
      }
    }
    document.addEventListener('keydown', onKeys)
    return () => document.removeEventListener('keydown', onKeys)
  }, [panels, question, state.loaded, show])
  const ctx: AppContext = {
    state,
    d,
    book,
    lang,
    setLang,
    tr,
    t: (name) => translate(name, lang),
    member: (id) => d.members.find((m) => m.id === id) || { id, name: id || '—', short: '?' },
    me,
    identify,
    prefs,
    setPrefs,
    page,
    go,
    month,
    setMonth: chooseMonth,
    show,
    back,
    close,
    ask,
    toast,
    save,
    masked,
    setMasked,
    canWrite: Store.canWrite(),
  }
  return (
    <Context.Provider value={ctx}>
      <Header />
      <main className="wrap main" id="main">
        {masked && page !== 'home' && (
          <div className="notice sync-notice">
            <Info size={17} />
            <span>{tr('金额已隐藏', 'Amounts hidden')}</span>
            <button type="button" className="text-btn" onClick={() => setMasked(false)}>
              {tr('显示金额', 'Show amounts')}
            </button>
          </div>
        )}
        {update && (
          <div className="notice success sync-notice">
            <Info size={17} />
            <span>{tr('有新版本可用', 'Update available')}</span>
            <button className="text-btn" onClick={update}>
              {tr('刷新更新', 'Reload')}
            </button>
          </div>
        )}
        {state.error ? (
          <div className="notice error sync-notice">
            <CircleAlert size={17} />
            <span>{state.error}</span>
            <button
              type="button"
              className="text-btn"
              onClick={() => (together ? void Store.refresh() : show({ kind: 'sync' }))}
            >
              {together ? tr('重新加载', 'Retry') : tr('处理', 'Review')}
            </button>
          </div>
        ) : null}
        {!state.loaded && state.status === 'error' && together ? (
          <div className="loading">
            <CloudOff size={24} />
            {tr('未能打开共享账本', 'Could not open the shared ledger')}
          </div>
        ) : !state.loaded ? (
          <div className="loading" role="status">
            <Spinner size={26} />
            {tr('正在打开账本…', 'Opening ledger…')}
          </div>
        ) : (
          <Routes key={scope + page} filters={filters} />
        )}
      </main>
      {panels.map((panel, i) => (
        <ModalRouter panel={panel} key={i + '-' + panel.kind} />
      ))}
      {question ? (
        <ConfirmDialog
          request={question.request}
          resolve={(choice) => {
            askUser(null)
            question.resolve(choice)
          }}
        />
      ) : null}
      {notice ? (
        <div className={'toast ' + notice.kind} role="status" aria-live="polite">
          {notice.kind === 'info' ? (
            <Info />
          ) : notice.kind === 'error' ? (
            <CircleAlert />
          ) : (
            <CircleCheck />
          )}
          {notice.message}
        </div>
      ) : null}
    </Context.Provider>
  )
}
