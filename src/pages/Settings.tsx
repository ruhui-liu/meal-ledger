import { useState, type ReactNode } from 'react'
import {
  QrCode,
  Archive,
  ArchiveRestore,
  ArrowDownUp,
  ArrowLeft,
  BookOpen,
  BookPlus,
  Check,
  ChevronRight,
  Cloud,
  Coins,
  CreditCard,
  DatabaseBackup,
  HardDrive,
  History,
  Languages,
  Lightbulb,
  ScanLine,
  Monitor,
  Moon,
  Palette,
  PencilLine,
  Plus,
  Sun,
  UsersRound,
  UserRound,
  X,
  type LucideIcon,
} from 'lucide-react'
import { useApp, useTask } from '../context'
import {
  Avatar,
  Faces,
  IconButton,
  InlineError,
  PageHead,
  Segmented,
  Sheet,
  Spinner,
} from '../components/ui'
import { activeIds, normalized, number, other, prettyDate, today } from '../ledger'
import { convert, parseNum, rateInfo, rateOf } from '../calc'
import { getScheme, getTheme, themes, updateAppearance, type Theme } from '../appearance'
import type { Currency } from '../types'
import * as Store from '../store'
import { canManageLedger, OwnerOnly } from '../editor/SharedAccess'
import { together } from '../together/contract'
import { currentUser } from '../together/api'

function Row({
  icon: Icon,
  title,
  description,
  onClick,
  extra,
}: {
  icon: LucideIcon
  title: string
  description?: ReactNode
  onClick?: () => void
  extra?: ReactNode
}) {
  const content = (
    <>
      <span className="setting-icon">
        <Icon size={20} />
      </span>
      <span className="setting-label">
        <strong>{title}</strong>
        {description && <small>{description}</small>}
      </span>
      {extra}
      {onClick ? <ChevronRight size={17} /> : null}
    </>
  )
  return onClick ? (
    <button type="button" className="setting-row" onClick={onClick}>
      {content}
    </button>
  ) : (
    <div className="setting-row">{content}</div>
  )
}
export function Settings() {
  const { tr, lang, setLang, show, state, d, book, member, me, go, prefs, setPrefs } = useApp()
  const active = activeIds(d)
  const c = Store.getConfig()
  const isLocal = state.mode === 'local'
  const enabled = prefs.showNext === 'on'
  const account = together ? currentUser() : null
  return (
    <>
      <PageHead title={tr('设置', 'Settings')}>
        <button type="button" className="text-btn" onClick={() => go('home')}>
          <ArrowLeft />
          {tr('返回总览', 'Overview')}
        </button>
      </PageHead>
      <div className="settings-columns">
        <div className="settings-col">
          <section className="panel setting-section">
            <h2>{tr('身份与账本', 'Profile & ledger')}</h2>
            <button
              className="identity-bar"
              onClick={() => show({ kind: together ? 'sync' : 'identity' })}
            >
              {me ? (
                <Avatar id={me} size={49} />
              ) : (
                <span className="avatar-alt">
                  <UserRound />
                </span>
              )}
              <span className="setting-label">
                <strong>{me ? member(me).name : tr('选择我的身份', 'Choose your profile')}</strong>
                <small>
                  {account
                    ? (account.role === 'owner' ? tr('账本管理员', 'Owner') : tr('记账成员', 'Member')) +
                      ' · ' +
                      account.email
                    : me
                      ? tr('切换身份或查看全员往来', 'Switch profile or see the group')
                      : tr('选择后可快速查看自己的往来', 'See what you owe and are owed')}
                </small>
              </span>
              <ChevronRight size={18} />
            </button>
            {together ? (
              <Row
                title={
                  canManageLedger()
                    ? tr('邀请与权限', 'Invitations & access')
                    : tr('我的共享账本', 'Shared ledger')
                }
                description={
                  canManageLedger()
                    ? tr('扫码邀请、处理申请与管理账号', 'Invite, review requests and manage accounts')
                    : tr('登录账号与同步状态', 'Account and sync status')
                }
                extra={state.requests ? <strong className="accent">{state.requests}</strong> : undefined}
                icon={QrCode}
                onClick={() => show({ kind: 'sync' })}
              />
            ) : (
              <Row
                title={tr('切换和管理账本', 'Manage ledgers')}
                description={book}
                icon={BookOpen}
                onClick={() => show({ kind: 'books' })}
              />
            )}
            <Row
              title={tr('成员与收款码', 'People & payment codes')}
              icon={UsersRound}
              extra={<Faces ids={active} max={3} size={27} />}
              onClick={() => show({ kind: 'members' })}
            />
            {canManageLedger() && (
              <Row
                title={tr('支付方式', 'Payment methods')}
                icon={CreditCard}
                extra={<small>{d.methods.length}</small>}
                onClick={() => show({ kind: 'methods' })}
              />
            )}
            <Row
              title={tr('汇率换算', 'Currency converter')}
              description={tr('银联每日汇率', 'Daily UnionPay rates')}
              icon={Coins}
              onClick={() => show({ kind: 'rate' })}
            />
          </section>
        </div>
        <div className="settings-col">
          <section className="panel setting-section">
            <h2>{tr('数据管理', 'Data')}</h2>
            <Row
              icon={isLocal ? HardDrive : Cloud}
              title={together ? tr('云端同步', 'Cloud sync') : tr('存储与同步', 'Storage & sync')}
              description={
                together
                  ? state.error
                    ? tr('同步异常，请重新加载', 'Sync issue. Try again.')
                    : tr('自动更新，联网后可记账', 'Auto-refresh when online')
                  : isLocal
                    ? tr('本地保存，仅在此浏览器可用', 'Saved to this browser only')
                    : c.owner +
                      '/' +
                      c.repo +
                      ' · ' +
                      (state.mode === 'readonly'
                        ? tr('只读', 'Read-only')
                        : state.pending
                          ? tr('待同步 ', 'Pending ') + state.pending
                          : tr('已连接', 'Connected'))
              }
              onClick={() => show({ kind: 'sync' })}
            />
            <Row
              icon={ScanLine}
              title={tr('小票识别', 'Receipt scanner')}
              description={tr('本机识别与离线下载', 'On-device scans & offline download')}
              onClick={() => show({ kind: 'scanner' })}
            />
            <Row
              icon={History}
              title={tr('修改历史', 'Change history')}
              onClick={() => show({ kind: 'history' })}
            />
            {canManageLedger() && (
              <Row
                icon={DatabaseBackup}
                title={tr('备份与导入', 'Backup & import')}
                description={tr('完整账本、照片和 CSV 明细', 'Ledger, photos and CSV exports')}
                onClick={() => show({ kind: 'backup' })}
              />
            )}
          </section>
          <section className="panel setting-section">
            <h2>{tr('偏好设置', 'Preferences')}</h2>
            <Row
              icon={Palette}
              title={tr('外观', 'Appearance')}
              onClick={() => show({ kind: 'appearance' })}
            />
            <Row
              icon={Languages}
              title={tr('语言', 'Language')}
              extra={
                <Segmented
                  value={lang}
                  onChange={setLang}
                  label={tr('选择语言', 'Choose language')}
                  options={[
                    ['zh', '中文'],
                    ['en', 'English'],
                  ]}
                />
              }
            />
            <Row
              icon={Lightbulb}
              title={tr('推荐下次付款人', 'Suggest the next payer')}
              extra={
                <button
                  className="setting-switch"
                  role="switch"
                  aria-label={tr('推荐下次付款人', 'Suggest the next payer')}
                  aria-checked={enabled}
                  onClick={() => setPrefs({ showNext: enabled ? 'off' : 'on' })}
                >
                  <span />
                </button>
              }
            />
          </section>
        </div>
      </div>
      <div className="app-credit">
        <img src="./icons/mark.svg" width={25} height={25} alt="" />
        {tr('饭团记', 'Onigiri')} · {together ? tr('一起记', 'Together') : 'v2.0.0'}
      </div>
    </>
  )
}

export function Appearance() {
  const { tr } = useApp()
  const [scheme, changeScheme] = useState(getScheme)
  const [theme, changeTheme] = useState(getTheme)
  const names: Record<Theme, string> = {
    warm: tr('蜜橘', 'Citrus'),
    mint: tr('抹茶', 'Matcha'),
    indigo: tr('蓝莓', 'Blueberry'),
    berry: tr('樱桃', 'Cherry'),
  }
  return (
    <Sheet title={tr('外观', 'Appearance')} small>
      <div className="stack">
        <div className="field">
          <span>{tr('明暗模式', 'Display mode')}</span>
          <Segmented
            value={scheme}
            onChange={(v) => {
              changeScheme(v)
              updateAppearance('scheme', v)
            }}
            options={[
              [
                'system',
                <>
                  <Monitor size={16} />
                  {tr('跟随系统', 'System')}
                </>,
              ],
              [
                'light',
                <>
                  <Sun size={16} />
                  {tr('浅色', 'Light')}
                </>,
              ],
              [
                'dark',
                <>
                  <Moon size={16} />
                  {tr('深色', 'Dark')}
                </>,
              ],
            ]}
            label={tr('明暗模式', 'Display mode')}
          />
        </div>
        <div className="field">
          <span>{tr('主题色', 'Accent color')}</span>
          <div className="setting-colors">
            {themes.map((color) => (
              <button
                type="button"
                data-palette={color}
                key={color}
                aria-pressed={theme === color}
                onClick={() => {
                  changeTheme(color)
                  updateAppearance('theme', color)
                }}
              >
                <span>{theme === color && <Check size={18} />}</span>
                {names[color]}
              </button>
            ))}
          </div>
        </div>
      </div>
    </Sheet>
  )
}

export function Books() {
  const { tr, state, go, canWrite, toast, ask, show } = useApp()
  const { busy, error, run, setError } = useTask()
  const [target, setTarget] = useState<{ id?: string; name: string }>()
  const [copy, setCopy] = useState(true)
  const all = [
    { id: '', name: Store.ledgerName(''), hidden: false },
    ...state.ledgers.filter((l) => l.id),
  ]
  const current = state.ledger
  const save = () =>
    run(async () => {
      if (!target) return
      if (!target.name.trim()) throw new Error(tr('请填写账本名称', 'Enter a name'))
      if (all.some((book) => book.id !== target.id && normalized(book.name) === normalized(target.name)))
        throw new Error(tr('已有同名账本', 'A ledger already has this name'))
      if (target.id === undefined) {
        const id = await Store.createLedger(target.name, { copyMembers: copy })
        await Store.switchLedger(id)
        go('home')
        toast(tr('已创建账本', 'Ledger created'))
      } else {
        await Store.renameLedger(target.id, target.name)
        setTarget(undefined)
        toast(tr('已更新名称', 'Name updated'))
      }
    })
  const edit = (next?: { id?: string; name: string }) => {
    setTarget(next)
    setError('')
  }
  if (target)
    return (
      <Sheet
        title={target.id === undefined ? tr('新建账本', 'New ledger') : tr('重命名', 'Rename ledger')}
        busy={busy}
        onClose={() => edit()}
        small
        footer={
          <>
            <InlineError error={error} />
            <button className="btn" disabled={busy} onClick={() => edit()}>
              {tr('取消', 'Cancel')}
            </button>
            <button className="btn primary" disabled={busy} type="submit" form="book-form">
              {busy ? <Spinner /> : null}
              {target.id === undefined ? tr('创建并打开', 'Create and open') : tr('保存', 'Save')}
            </button>
          </>
        }
      >
        <form
          id="book-form"
          className="stack"
          onSubmit={(event) => {
            event.preventDefault()
            save()
          }}
        >
          <label className="field">
            <span>{tr('账本名称', 'Ledger name')}</span>
            <input
              maxLength={48}
              placeholder={tr('如，京都旅行', 'e.g. Kyoto trip')}
              value={target.name}
              onChange={(event) => setTarget({ ...target, name: event.target.value })}
            />
          </label>
          {target.id === undefined && (
            <label className="inline-toggle">
              <input
                type="checkbox"
                checked={copy}
                onChange={(event) => setCopy(event.target.checked)}
              />
              <span>
                {tr('复制当前成员、收款码和支付方式', 'Copy people, payment codes and payment methods')}
                <small>
                  {tr('账目和往来从零开始。', 'The new ledger starts with no entries or balances.')}
                </small>
              </span>
            </label>
          )}
        </form>
      </Sheet>
    )
  return (
    <Sheet
      title={tr('我的账本', 'My ledgers')}
      busy={busy}
      footer={
        <>
          <InlineError error={error} />
          {canWrite ? (
            <button
              type="button"
              className="btn primary wide"
              disabled={busy}
              onClick={() => edit({ name: '' })}
            >
              <BookPlus />
              {tr('新建账本', 'New ledger')}
            </button>
          ) : (
            <button type="button" className="btn wide" onClick={() => show({ kind: 'sync' })}>
              {tr('只读账本 · 管理同步', 'Read only · Manage sync')}
            </button>
          )}
        </>
      }
    >
      {[false, true].map((hidden) => {
        const books = all.filter((item) => !!item.hidden === hidden)
        if (!books.length) return null
        return (
          <div key={String(hidden)} className="people-list">
            {hidden && <h3>{tr('已归档', 'Archived')}</h3>}
            {books.map((book) => (
              <div key={book.id} className="manage-row">
                <button
                  type="button"
                  className="row flex"
                  disabled={busy || hidden}
                  onClick={() =>
                    run(async () => {
                      await Store.switchLedger(book.id)
                      go('home')
                    })
                  }
                >
                  <span className="setting-icon">
                    <BookOpen size={20} />
                  </span>
                  <span className="setting-label">
                    <strong>{book.name}</strong>
                    <small>
                      {book.id === current
                        ? tr('当前账本', 'Current')
                        : book.id === ''
                          ? tr('主账本', 'Main')
                          : book.createdAt?.slice(0, 10)}
                    </small>
                  </span>
                  {book.id === current && <Check size={19} className="accent" />}
                </button>
                {canWrite && (
                  <>
                    {!hidden && (
                      <IconButton
                        disabled={busy}
                        label={tr('重命名', 'Rename') + ' ' + book.name}
                        onClick={() => edit({ id: book.id, name: book.name })}
                      >
                        <PencilLine size={18} />
                      </IconButton>
                    )}
                    {book.id && book.id !== current && (
                      <IconButton
                        disabled={busy}
                        label={
                          (hidden ? tr('恢复', 'Restore') : tr('归档', 'Archive')) + ' ' + book.name
                        }
                        onClick={() =>
                          run(async () => {
                            if (
                              !hidden &&
                              !(await ask({
                                title: tr('归档账本？', 'Archive ledger?'),
                                body:
                                  book.name +
                                  ' · ' +
                                  tr(
                                    '归档后仍可随时恢复，所有记录都会保留。',
                                    'Entries are kept. You can restore this ledger at any time.',
                                  ),
                                confirm: tr('归档', 'Archive'),
                              }))
                            )
                              return
                            await Store.hideLedger(book.id, !hidden)
                            toast(hidden ? tr('已恢复', 'Restored') : tr('已归档', 'Archived'))
                          })
                        }
                      >
                        {hidden ? <ArchiveRestore size={18} /> : <Archive size={18} />}
                      </IconButton>
                    )}
                  </>
                )}
              </div>
            ))}
          </div>
        )
      })}
    </Sheet>
  )
}

export function Methods() {
  return canManageLedger() ? <ManageMethods /> : <OwnerOnly title="支付方式" />
}
function ManageMethods() {
  const { d, tr, t, canWrite, save, back } = useApp()
  const [original] = useState(d)
  const [methods, update] = useState(d.methods)
  const [text, setText] = useState('')
  const { run, busy, error, setError } = useTask()
  const add = () => {
    const value = text.trim()
    if (!value) return
    if (
      methods.some((x) => normalized(t(x)) === normalized(value) || normalized(x) === normalized(value))
    )
      return setError(tr('已有此支付方式', 'This method already exists'))
    setError('')
    update([...methods, value])
    setText('')
  }
  return (
    <Sheet
      title={tr('支付方式', 'Payment methods')}
      busy={busy}
      footer={
        canWrite ? (
          <>
            <InlineError error={error} />
            <button
              type="button"
              disabled={busy || !!text.trim()}
              className="btn primary wide"
              onClick={() =>
                run(async () => {
                  if (methods !== original.methods)
                    await save(
                      { t: 'setMethods', v: methods },
                      tr('更新支付方式', 'Update payment methods'),
                      original,
                    )
                  back()
                })
              }
            >
              {busy && <Spinner />}
              {tr('保存', 'Save')}
            </button>
          </>
        ) : null
      }
    >
      <div className="stack">
        <p className="sub">
          {tr(
            '移除后，新记账时不再显示该选项，历史账目保留原名称。',
            'Removed methods stay on existing entries.',
          )}
        </p>
        {methods.length ? (
          <div className="methods-list">
            {methods.map((name, i) => (
              <span key={name + i}>
                {t(name)}
                {canWrite && (
                  <IconButton
                    label={tr('移除 ', 'Remove ') + t(name)}
                    onClick={() => update(methods.filter((_, idx) => i !== idx))}
                  >
                    <X size={16} />
                  </IconButton>
                )}
              </span>
            ))}
          </div>
        ) : (
          <p className="sub">{tr('还没有支付方式', 'No payment methods yet')}</p>
        )}
        {canWrite && (
          <form
            className="row"
            onSubmit={(event) => {
              event.preventDefault()
              add()
            }}
          >
            <input
              aria-label={tr('新支付方式', 'New payment method')}
              placeholder={tr('如，交通卡', 'e.g. Suica')}
              maxLength={32}
              value={text}
              onChange={(event) => {
                setText(event.target.value)
                setError('')
              }}
            />
            <button className="btn soft" disabled={!text.trim() || busy}>
              <Plus />
              {tr('添加', 'Add')}
            </button>
          </form>
        )}
      </div>
    </Sheet>
  )
}

export function Rate() {
  const { tr, lang, d, state } = useApp()
  const [date, setDate] = useState(today)
  const [currency, setCurrency] = useState<Currency>('JPY')
  const [amount, setAmount] = useState('1000')
  const info = rateInfo(date)
  const rate = rateOf({ date }, d)
  const input = parseNum(amount)
  const valid = Number.isFinite(input) && input >= 0 && amount.trim() && !!date
  const output = convert(input, currency, other(currency), rate)
  const latest = Object.keys(state.rates).sort().at(-1)
  return (
    <Sheet title={tr('汇率换算', 'Currency converter')} small>
      <div className="stack">
        <label className="field">
          <span>{tr('汇率日期', 'Rate date')}</span>
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        <div className="rate-converter">
          <label>
            <span>{currency}</span>
            <input
              inputMode="decimal"
              maxLength={32}
              value={amount}
              aria-label={tr('换算金额', 'Amount to convert')}
              onChange={(e) => setAmount(e.target.value)}
            />
          </label>
          <IconButton
            label={tr('交换币种', 'Swap currencies')}
            onClick={() => {
              if (valid) setAmount(number(output, other(currency)).replaceAll(',', ''))
              setCurrency(other(currency))
            }}
          >
            <ArrowDownUp size={18} />
          </IconButton>
          <output>
            <span>{other(currency)}</span>
            <b>{valid ? number(output, other(currency)) : '—'}</b>
          </output>
        </div>
        {date && (
          <>
            <div className="spread wrap-row">
              <strong>100 JPY ≈ {(100 * rate).toFixed(4)} CNY</strong>
              <small>
                {info
                  ? tr('银联 ', 'UnionPay ') + prettyDate(info.date, lang, true)
                  : tr('参考汇率', 'Estimate')}
              </small>
            </div>
            {!info?.exact && (
              <p className="notice">
                {info
                  ? tr(
                      '暂无所选日期的汇率，暂用 ' + info.date + ' 的银联汇率。',
                      'No published rate on the selected date. Using the rate for ' + info.date + '.',
                    )
                  : tr(
                      '本机暂无汇率表，当前换算仅供参考。',
                      'No daily rates available. This is an estimate.',
                    )}
              </p>
            )}
          </>
        )}
        {latest && (
          <small>
            {tr('最新收录日期 ', 'Rate history through ')}
            {latest}
          </small>
        )}
      </div>
    </Sheet>
  )
}
