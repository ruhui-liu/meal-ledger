import {
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  ArrowRightLeft,
  ReceiptText,
  UsersRound,
  Lightbulb,
  ArrowDownRight,
  ArrowUpRight,
  Coins,
  Users,
  FolderInput,
  Cloud,
} from 'lucide-react'
import { useApp } from '../context'
import { canManageLedger } from '../editor/SharedAccess'
import { together } from '../together/contract'
import { rateInfo, stats } from '../calc'
import {
  activeIds,
  allEntries,
  converted,
  currentMonth,
  settlementView,
  inRange,
  monthLabel,
  monthOffset,
  monthRange,
  nextPayer,
  number,
  other,
  prettyDate,
  today,
} from '../ledger'
import type { Mode } from '../types'
import {
  AddButton,
  Choice,
  Empty,
  Faces,
  IconButton,
  MonthPicker,
  PageHead,
  PanelHead,
} from '../components/ui'
import { EntryRow, SmallDue } from '../components/Rows'
import { Trend } from '../components/Trend'
import supper from '../assets/supper.webp'

function Overview() {
  const { d, month, prefs, setPrefs, tr, lang, masked, setMasked, go } = useApp()
  const cur = prefs.homeCur
  const { total, per } = stats(d, monthRange(month))
  const previous = converted(stats(d, monthRange(monthOffset(month, -1))).total.amt, cur)
  const amount = converted(total.amt, cur)
  const pct = previous > 0 ? Math.round((amount / previous - 1) * 1000) / 10 : null
  const participants = Object.values(per).filter((person) => person.joinCount).length
  const label =
    month === currentMonth()
      ? tr('本月总支出', 'Spent this month')
      : monthLabel(month, lang, false) + tr('总支出', ' spending')
  return (
    <section className="hero">
      <div className="hero-decor" aria-hidden />
      <img className="supper" src={supper} alt="" fetchPriority="high" width="960" height="640" />
      <div className="hero-copy">
        <div className="hero-top">
          {label}
          <IconButton
            label={masked ? tr('显示金额', 'Show amounts') : tr('隐藏金额', 'Hide amounts')}
            onClick={() => setMasked(!masked)}
          >
            {masked ? <EyeOff size={17} /> : <Eye size={17} />}
          </IconButton>
        </div>
        <div className="hero-amount">
          <span className={'sum' + (amount > 999999 ? ' long' : '')}>
            {masked ? '••••' : number(amount, cur)}
          </span>
          <button
            type="button"
            className="currency-switch"
            aria-label={cur + ' · ' + tr('切换为', 'Show in ') + other(cur)}
            title={tr('切换币种', 'Switch currency')}
            onClick={() => setPrefs({ homeCur: other(cur) })}
          >
            {cur}
            <ArrowRightLeft size={13} />
          </button>
        </div>
        <div className="equivalent">
          ≈ {masked ? '••••' : number(converted(total.amt, other(cur)), other(cur))} {other(cur)}
        </div>
        <button
          type="button"
          className="hero-foot"
          onClick={() => go('bills', { ...monthRange(month), category: 'expense' })}
        >
          <span>
            <ReceiptText />
            {tr(total.count + ' 笔消费', total.count + ' expenses')}
          </span>
          <i />
          <span>
            <UsersRound />
            {tr(participants + ' 人参与', participants + ' people')}
          </span>
          {pct !== null && !masked ? (
            <>
              <i />
              <span className="compare">
                {tr('较上月', 'MoM')}
                {pct !== 0 ? pct > 0 ? <ArrowUpRight /> : <ArrowDownRight /> : null}
                <b>{Math.abs(pct)}%</b>
              </span>
            </>
          ) : null}
        </button>
      </div>
    </section>
  )
}
export function NextPayer() {
  const { d, prefs, tr, member, show } = useApp()
  const next = nextPayer(d)
  if (!next || prefs.showNext === 'off') return null
  return (
    <button type="button" className="next-payer" onClick={() => show({ kind: 'next' })}>
      <Lightbulb size={19} />
      <span>
        {tr('下次建议由 ', 'Suggested payer ')}
        <b>{member(next.id).name}</b>
        {tr(' 付款', '')}
      </span>
      <ChevronRight size={16} />
    </button>
  )
}
function OpenDebts() {
  const { d, me, tr, go, prefs, setPrefs } = useApp()
  const { mode, simple, mine, rows, any } = settlementView(d, prefs, me)
  return (
    <section className="panel home-dues">
      <PanelHead
        title={
          <>
            {tr('待结算', 'Open balances')}
            <span className="counter">{rows.length}</span>
          </>
        }
        action={tr('去结算', 'Settle up')}
        onClick={() => go('balances')}
      />
      {any || mine ? (
        <div className="due-caption">
          <span>
            {mine ? tr('只看我', 'Mine') : tr('全部账期', 'All time')}
            {simple ? tr(' · 简化转账', ' · Simplified') : ''}
          </span>
          <Choice<Mode>
            className="quiet"
            label={tr('结算币种', 'Settlement currency')}
            align="end"
            value={mode}
            options={[
              ['split', tr('分币种', 'Separate')],
              ['JPY', tr('折合日元', 'In JPY')],
              ['CNY', tr('折合人民币', 'In CNY')],
            ]}
            onChange={(balMode) => setPrefs({ balMode })}
          />
        </div>
      ) : null}
      {rows.length ? (
        <>
          <div className="dues-list">
            {rows.slice(0, 4).map((due) => (
              <SmallDue key={due.from + ':' + due.to} due={due} />
            ))}
          </div>
          <NextPayer />
        </>
      ) : any ? (
        <Empty title={tr('当前方案无需转账', 'No transfers needed')}>
          {tr('仍有原币往来，请在结算页核对。', 'Review the original balances before settling.')}
        </Empty>
      ) : mine ? (
        <Empty title={tr('你已结清', 'You’re all settled')}>
          <button type="button" className="text-btn" onClick={() => setPrefs({ balScope: 'all' })}>
            {tr('查看全员', 'Show everyone')}
          </button>
        </Empty>
      ) : (
        <Empty title={tr('都结清了', 'All settled')}>
          {tr('目前没有待付金额。', 'No outstanding payments.')}
        </Empty>
      )}
    </section>
  )
}
function LatestRate() {
  const { tr, lang, show } = useApp()
  const info = rateInfo(today())
  return (
    <button type="button" className="panel latest-rate" onClick={() => show({ kind: 'rate' })}>
      <Coins size={20} />
      <span>
        {tr('银联汇率', 'UnionPay')}
        <small>{info ? prettyDate(info.date, lang) : ''}</small>
      </span>
      <b>{info ? '100 JPY ≈ ' + (info.rate * 100).toFixed(4) + ' CNY' : tr('查看汇率', 'View rates')}</b>
      <ChevronRight size={16} />
    </button>
  )
}
function NewLedger() {
  const { tr, show, canWrite, state } = useApp()
  const failed = !!state.error
  if (together && (!canManageLedger() || !canWrite))
    return (
      <Empty
        title={
          failed
            ? tr('暂时无法读取账本', 'Couldn’t open this ledger')
            : tr('还没有成员', 'No people yet')
        }
        action={
          <button className="btn primary" onClick={() => show({ kind: 'sync' })}>
            {tr('查看一起记', 'Shared ledger details')}
          </button>
        }
      >
        {failed
          ? tr('请检查网络连接后重试。', 'Check your connection and try again.')
          : tr('请联系账本管理员添加成员。', 'Ask the ledger owner to add people.')}
      </Empty>
    )
  return (
    <div className="welcome">
      <section className="hero first-meal">
        <div className="hero-decor" aria-hidden />
        <img className="supper" src={supper} alt="" fetchPriority="high" width="960" height="640" />
        <div className="hero-copy">
          <h2>
            {failed
              ? tr('暂时无法读取账本', 'Couldn’t open this ledger')
              : tr('今天和谁一起吃饭？', 'Who’s joining you?')}
          </h2>
          <p>
            {failed
              ? tr(
                  '请检查网络或同步设置，再打开原账本。',
                  'Check your connection and sync settings to reopen your ledger.',
                )
              : tr(
                  '添加自己和饭搭子，就能记下第一笔消费。',
                  'Add yourself and your friends to start splitting expenses.',
                )}
          </p>
          {canWrite ? (
            <button type="button" className="btn primary" onClick={() => show({ kind: 'members' })}>
              <Users />
              {tr('添加成员', 'Add people')}
            </button>
          ) : (
            <button type="button" className="btn primary" onClick={() => show({ kind: 'sync' })}>
              <Cloud />
              {tr('同步设置', 'Sync settings')}
            </button>
          )}
        </div>
      </section>
      {canWrite && (
        <div className="welcome-links">
          <button className="panel" type="button" onClick={() => show({ kind: 'backup' })}>
            <span className="setting-icon">
              <FolderInput />
            </span>
            <span className="setting-label">
              <strong>{tr('从备份导入', 'Restore a backup')}</strong>
              <small>
                {tr('可以直接使用旧版 JSON 账本', 'Import a JSON ledger from either version')}
              </small>
            </span>
            <ChevronRight />
          </button>
          {!together && (
            <button className="panel" type="button" onClick={() => show({ kind: 'sync' })}>
              <span className="setting-icon">
                <Cloud />
              </span>
              <span className="setting-label">
                <strong>{tr('连接已有账本', 'Connect a ledger')}</strong>
                <small>{tr('从 GitHub 读取共享账本', 'Open a shared ledger on GitHub')}</small>
              </span>
              <ChevronRight />
            </button>
          )}
        </div>
      )}
    </div>
  )
}
export function Home() {
  const { d, book, tr, month, setMonth, show, prefs, go, lang } = useApp()
  const people = activeIds(d)
  const manage = canManageLedger()
  const rows = allEntries(d)
    .filter((r) => inRange(r.date, monthRange(month)))
    .slice(0, 5)
  return (
    <>
      <PageHead
        title={
          <button
            type="button"
            className="book-title"
            aria-label={
              (together ? tr('一起记', 'Shared ledger') : tr('切换账本', 'Switch ledger')) + ' · ' + book
            }
            onClick={() => show({ kind: together ? 'sync' : 'books' })}
          >
            <span>{book}</span>
            {together ? <ChevronRight size={22} /> : <ChevronDown size={22} />}
          </button>
        }
        subtitle={
          d.members.length > 0 && (
            <button type="button" className="book-members" onClick={() => show({ kind: 'members' })}>
              <span className="sr-only">
                {manage ? tr('管理成员', 'Manage people') : tr('查看成员', 'View people')} ·{' '}
              </span>
              <Faces ids={people} size={31} max={4} />
              {people.length
                ? null
                : manage
                  ? tr('添加成员', 'Add people')
                  : tr('查看成员', 'View people')}
            </button>
          )
        }
      >
        {d.members.length > 0 && (
          <>
            <MonthPicker month={month} onChange={setMonth} />
            <AddButton />
          </>
        )}
      </PageHead>
      {!d.members.length ? (
        <NewLedger />
      ) : (
        <div className="overview-grid">
          <Overview />
          <Trend end={month} cur={prefs.homeCur} onSelect={(month) => setMonth(month)} />
          <section className="panel recent">
            <PanelHead
              title={tr('最近账目', 'Recent entries')}
              action={tr('查看全部', 'View all')}
              onClick={() => go('bills')}
            />
            {rows.length ? (
              <div className="entries-list">
                {rows.map((r) => (
                  <EntryRow entry={r} key={r.id} />
                ))}
              </div>
            ) : (
              <Empty
                title={tr(
                  monthLabel(month, lang) + '还没有账目',
                  'No entries for ' + monthLabel(month, lang),
                )}
                action={
                  d.bills.length || d.payments.length ? (
                    <button className="btn" onClick={() => go('bills')}>
                      {tr('查看历史账目', 'Browse entries')}
                    </button>
                  ) : (
                    <button className="btn" onClick={() => show({ kind: 'editor' })}>
                      {tr('记下第一笔', 'Add your first expense')}
                    </button>
                  )
                }
              />
            )}
          </section>
          <OpenDebts />
          <LatestRate />
        </div>
      )}
    </>
  )
}
