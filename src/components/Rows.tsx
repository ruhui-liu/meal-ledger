import { ArrowRight, ChevronRight, Paperclip } from 'lucide-react'
import { useApp } from '../context'
import { payersOf } from '../calc'
import { isBill, prettyDate, typeOf, titleOf, type Transaction, type Due } from '../ledger'
import { Avatar, Faces, Food, Money, MoneyList } from './ui'
export function EntryRow({ entry: r, compact = false }: { entry: Transaction; compact?: boolean }) {
  const { d, tr, t, member, lang, show } = useApp()
  const bill = isBill(r),
    carry = bill && r.kind === 'carry'
  const ids = bill ? r.split.members : [r.from, r.to]
  const payers = bill ? payersOf(r).map((p) => p.id) : [r.from]
  const paidBy = payers.map((id) => member(id).name).join('、')
  const label = carry
    ? tr('期初结转', 'Opening balance')
    : bill
      ? tr(paidBy + ' 付款', 'Paid by ' + paidBy)
      : r.settlementGroup
        ? tr('结清', 'Settlement')
        : tr('还款', 'Payment')
  return (
    <button
      type="button"
      className={'entry-row' + (compact ? ' compact' : '')}
      onClick={() => show({ kind: 'detail', id: r.id })}
    >
      <Food entry={r} />
      <span className="entry-name">
        <span className="entry-title">
          <b>{titleOf(r, d, lang)}</b>
          {bill && r.photos?.length ? (
            <Paperclip aria-label={tr('有小票', 'Receipt attached')} size={14} />
          ) : null}
        </span>
        <span className="sub">
          {prettyDate(r.date, lang)}
          <span className="sep">·</span>
          {t(typeOf(r))}
          {bill ? (
            <span className="mobile-count">
              <span className="sep">·</span>
              {tr(ids.length + '人', ids.length + ' ppl')}
            </span>
          ) : null}
        </span>
      </span>
      {!compact ? (
        <span className="entry-people">
          <Faces ids={ids} size={28} max={3} />
          {bill ? <span className="sub">{tr(ids.length + ' 人', ids.length + ' ppl')}</span> : null}
        </span>
      ) : null}
      <span className="entry-value">
        <Money value={r.amount} cur={r.currency} cls={bill ? '' : 'pos'} />
        <span className="sub">{label}</span>
      </span>
      <ChevronRight className="row-arrow" size={17} />
    </button>
  )
}
export function DueNames({ due, size = 31 }: { due: Due; size?: number }) {
  const { member, tr } = useApp()
  return (
    <span className="due-who">
      <span>
        <Avatar id={due.from} size={size} />
        <span>{member(due.from).name}</span>
      </span>
      <ArrowRight size={17} aria-label={tr('付给', 'pays')} />
      <span>
        <Avatar id={due.to} size={size} />
        <span>{member(due.to).name}</span>
      </span>
    </span>
  )
}
export function SmallDue({ due }: { due: Due }) {
  const { show, prefs } = useApp()
  return (
    <button
      type="button"
      className="small-due"
      onClick={() =>
        show({
          kind: 'pair',
          a: due.from,
          b: due.to,
          mode: prefs.balMode,
          simple: prefs.balAlgo === 'simple',
        })
      }
    >
      <DueNames due={due} />
      <MoneyList values={due.amounts} />
    </button>
  )
}
