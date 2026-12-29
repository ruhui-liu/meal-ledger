import { useState } from 'react'
import {
  ArrowRightLeft,
  Bell,
  Check,
  ChevronRight,
  ClipboardList,
  HandCoins,
  Info,
  UserCheck,
  Users,
  ArrowRight,
} from 'lucide-react'
import { useApp, useTask, type Panel } from '../context'
import { netByMember, pairHistory, type Amounts } from '../calc'
import { planSettlement, settlementPayments, type SettlementTarget } from '../settlement'
import {
  amountsText,
  currencies,
  debts,
  nextPayer,
  settlementView,
  prettyDate,
  titleOf,
  today,
  type Due,
  type Tr,
} from '../ledger'
import {
  Empty,
  Avatar,
  FaceName,
  Food,
  InlineError,
  ModePicker,
  Money,
  MoneyList,
  PageHead,
  PanelHead,
  Segmented,
  Sheet,
  Spinner,
} from '../components/ui'
import { DueNames } from '../components/Rows'
import { QrButtons } from '../components/Details'
import { DateInput, Method } from '../editor/Fields'
import { canManageLedger, OwnerOnly } from '../editor/SharedAccess'
import { NextPayer } from './Home'
import type { Mode } from '../types'
import { together } from '../together/contract'

function sharedPlanHint(tr: Tr) {
  return tr(
    '按全员净额分配，收款人可能改变。请大家核对后转账，再由账本管理员统一结清。',
    'Net balances may change who gets paid. Agree on the plan and transfer the money before the ledger owner settles the group.',
  )
}

function useSharing() {
  const { lang, tr, member, book, show } = useApp()
  return (rows: Due[], mode: Mode, simple = false, single = false) => {
    if (!rows.length) return
    const name = (id: string) => member(id).name
    const title = single
      ? simple
        ? tr('简化转账提醒', 'Suggested transfer')
        : tr('还款提醒', 'Payment reminder')
      : tr('结算清单', 'Settlement list')
    const type = simple ? tr('简化转账', 'Simplified') : tr('两两抵消', 'Pairwise')
    const cur =
      mode === 'split' ? tr('分币种', 'Separate currencies') : tr('折合 ', 'Converted to ') + mode
    const lines = rows.map(
      (r) => name(r.from) + ' → ' + name(r.to) + '   ' + amountsText(r.amounts, lang),
    )
    const text =
      single && simple
        ? [
            book + ' · ' + type + ' · ' + cur,
            ...lines,
            together
              ? sharedPlanHint(tr)
              : tr(
                  '这是全员净额方案中的一笔建议转账。请全员核对后付款，转齐后统一结算。',
                  'This is part of the group’s net settlement. Please agree on the plan before paying and settle together after all transfers.',
                ),
          ].join('\n')
        : single
          ? tr(
              name(rows[0].from) +
                '，我们在「' +
                book +
                '」里还有 ' +
                amountsText(rows[0].amounts, lang) +
                ' 待付给' +
                name(rows[0].to) +
                '。方便时请核对一下，谢谢！',
              'Hi ' +
                name(rows[0].from) +
                ', ' +
                amountsText(rows[0].amounts, lang) +
                ' is open for ' +
                name(rows[0].to) +
                ' in ' +
                book +
                '. Please check when you have a moment. Thanks!',
            )
          : [
              book + ' · ' + title + ' · ' + today(),
              type + ' · ' + cur,
              '',
              ...lines,
              '',
              simple
                ? together
                  ? sharedPlanHint(tr)
                  : tr(
                      '请全员核对方案，转账完成后在饭团记中统一结算。',
                      'Check the plan together. Confirm the group settlement after all transfers.',
                    )
                : tr(
                    '请核对清单，转账后在饭团记中记录还款。',
                    'Check these balances. Record your payment in Onigiri after transferring.',
                  ),
            ].join('\n')
    show({ kind: 'share', title, text })
  }
}
function DueRow({ row, mode, simple }: { row: Due; mode: Mode; simple: boolean }) {
  const { show, member, tr, canWrite } = useApp()
  const open = () => show({ kind: 'pair', a: row.from, b: row.to, mode, simple })
  return (
    <div className="due-row">
      <button type="button" className="due-main" onClick={open}>
        <DueNames due={row} size={35} />
        <MoneyList values={row.amounts} />
        <ChevronRight size={16} />
      </button>
      {!simple && canWrite ? (
        <button
          className="btn soft sm"
          onClick={() => show({ kind: 'editor', type: 'payment', due: row })}
          aria-label={
            tr('还款', 'Record payment') + ' · ' + member(row.from).name + ' → ' + member(row.to).name
          }
        >
          {tr('还款', 'Pay')}
        </button>
      ) : null}
    </div>
  )
}
function MyBalance({ rows }: { rows: Due[] }) {
  const { me, tr } = useApp()
  const sum = (type: 'from' | 'to') =>
    rows
      .filter((row) => row[type] === me)
      .reduce<Amounts>((result, row) => {
        for (const cur of currencies) result[cur] = (result[cur] || 0) + (row.amounts[cur] || 0)
        return result
      }, {})
  return (
    <div className="two my-balance">
      <div>
        <small>{tr('我应付', 'I owe')}</small>
        <div className="neg">
          <MoneyList values={sum('from')} empty="0" />
        </div>
      </div>
      <div>
        <small>{tr('我应收', 'Owed to me')}</small>
        <div className="pos">
          <MoneyList values={sum('to')} empty="0" />
        </div>
      </div>
    </div>
  )
}
export function Balances() {
  const { d, me, book, prefs, setPrefs, tr, show, go, canWrite } = useApp()
  const share = useSharing()
  const { mode, simple, mine, all, rows, any } = settlementView(d, prefs, me)
  const net = netByMember(d, mode)
  const manage = canManageLedger()
  const notice = simple
    ? together
      ? sharedPlanHint(tr)
      : tr(
          '按全员净额重新配对，收款人可能改变。请大家同意并转账后，统一确认整组结算。',
          'Net balances may redirect payments. Agree on the plan, transfer the money, then confirm the group together.',
        )
    : tr(
        '先抵消两人间互相欠的款项。点开一行可核对明细、收款码或复制提醒。',
        'Mutual debts are offset first. Open a row for details, QR codes or a reminder.',
      )
  return (
    <>
      <PageHead title={tr('结算', 'Settle up')} subtitle={book}>
        <button
          className="btn share-list"
          onClick={() => share(rows, mode, simple)}
          disabled={!rows.length}
        >
          <ClipboardList />
          {tr('复制清单', 'Copy list')}
        </button>
        {manage || d.members.length > 1 ? (
          <button className="btn primary" onClick={() => show({ kind: 'editor', type: 'payment' })}>
            <HandCoins />
            {tr('记录还款', 'Payment')}
          </button>
        ) : null}
      </PageHead>
      <div className="balance-layout">
        <section className="panel balance-panel">
          <PanelHead
            title={
              <>
                {tr('转账清单', 'Transfers')}
                <span className="counter">{rows.length}</span>
              </>
            }
          >
            <button
              className={'text-btn scope' + (mine ? ' mine' : '')}
              onClick={() =>
                me
                  ? setPrefs({ balScope: mine ? 'all' : 'me' })
                  : show({ kind: together ? 'sync' : 'identity' })
              }
              aria-pressed={mine}
            >
              {mine ? <UserCheck /> : <Users />}
              {mine ? tr('查看所有人', 'See everyone') : tr('只看我', 'Only mine')}
            </button>
          </PanelHead>
          <div className="balance-controls">
            <Segmented
              label={tr('结算方式', 'Settlement method')}
              options={[
                ['pair', tr('两两抵消', 'Pairwise')],
                ['simple', tr('简化转账', 'Simplify')],
              ]}
              value={prefs.balAlgo}
              onChange={(balAlgo) => setPrefs({ balAlgo })}
            />
            <ModePicker mode={mode} onChange={(balMode) => setPrefs({ balMode })} />
          </div>
          {mine ? <MyBalance rows={rows} /> : null}
          <div className="balance-hint">
            <Info size={15} />
            <p>{notice}</p>
          </div>
          {rows.length ? (
            <div className="due-rows">
              {rows.map((row) => (
                <DueRow key={row.from + ':' + row.to} row={row} mode={mode} simple={simple} />
              ))}
            </div>
          ) : any ? (
            <Empty title={tr('当前方案无需转账', 'No cash transfers needed')}>
              {manage
                ? tr(
                    '原币种还有往来，双方确认后可以抵扣。',
                    'Original balances remain until everyone agrees to net them.',
                  )
                : tr(
                    '原币种还有往来，双方确认后请账本管理员抵扣。',
                    'Once both sides agree, ask the owner to offset the original balances.',
                  )}
            </Empty>
          ) : (
            <Empty title={mine ? tr('你已结清', 'You’re all settled') : tr('已全部结清', 'All settled')}>
              {tr('没有待处理的转账。', 'No transfers are outstanding.')}
            </Empty>
          )}
          {!mine && any && canWrite && manage ? (
            <div className="settle-footer">
              <button
                className={'btn ' + (simple ? 'primary' : '')}
                onClick={() =>
                  show({ kind: 'settle', target: { kind: 'all', mode, simplified: simple } })
                }
              >
                <Check />
                {all.length
                  ? tr('核对并结清全部', 'Review & settle all')
                  : tr('确认冲抵', 'Review offsets')}
              </button>
            </div>
          ) : null}
          {simple && mine ? (
            <button type="button" className="text-btn" onClick={() => setPrefs({ balScope: 'all' })}>
              {tr('查看完整转账方案', 'Review full plan')}
              <ArrowRight />
            </button>
          ) : null}
        </section>
        <aside className="balance-side stack">
          <section className="panel member-nets">
            <PanelHead title={tr('成员净额', 'Net balances')} />
            <p className="sub">{tr('正数应收，负数应付', 'Positive to receive, negative to pay')}</p>
            {d.members
              .filter((m) => !m.inactive || Object.keys(net[m.id] || {}).length)
              .map((m) => (
                <button
                  key={m.id}
                  className="net-row spread"
                  onClick={() => go('bills', { person: m.id })}
                >
                  <FaceName id={m.id} />
                  <MoneyList
                    values={net[m.id] || {}}
                    sign
                    color
                    empty={<span className="sub">{tr('已结清', 'Settled')}</span>}
                  />
                </button>
              ))}
            {!d.members.length ? (
              <Empty
                title={tr('还没有成员', 'No members')}
                action={
                  manage ? (
                    <button type="button" className="btn" onClick={() => show({ kind: 'members' })}>
                      {tr('添加成员', 'Add people')}
                    </button>
                  ) : (
                    <p>{tr('请联系账本管理员添加成员。', 'Ask the ledger owner to add people.')}</p>
                  )
                }
              />
            ) : null}
            <NextPayer />
          </section>
          <button type="button" className="panel explain-rate" onClick={() => show({ kind: 'rate' })}>
            <b>
              {tr('换算规则', 'Exchange rates')} <ChevronRight size={16} />
            </b>
            <p className="sub">
              {tr(
                '先按原币种抵扣，剩余欠款按每笔消费当日的汇率换算。',
                'Debts are offset in their own currency first. Remaining amounts use the original transaction rates.',
              )}
            </p>
          </button>
        </aside>
      </div>
    </>
  )
}

export function Pair({ panel }: { panel: Extract<Panel, { kind: 'pair' }> }) {
  const { d, lang, member, tr, show, canWrite } = useApp()
  const { a, b } = panel
  const [mode, changeMode] = useState(panel.mode)
  const share = useSharing()
  const flow = pairHistory(d, a, b, 'split')
  const pair = debts(d, mode, !!panel.simple).filter(
    (row) => (row.from === a && row.to === b) || (!panel.simple && row.from === b && row.to === a),
  )
  const original = planSettlement(d, { kind: 'pair', a, b, mode })
  const qr = [...new Set(pair.map((row) => row.to))].filter((id) => member(id).qr)
  const outstanding = !panel.simple && canWrite && original.allocations.length > 0
  const maySettle = outstanding && canManageLedger()
  const mayRecord = outstanding && pair.length > 0
  return (
    <Sheet
      title={panel.simple ? tr('简化转账', 'Suggested transfer') : tr('两人往来', 'Pair history')}
      className="pair-sheet"
      footer={
        mayRecord || maySettle ? (
          <>
            {mayRecord ? (
              <button
                className={maySettle ? 'btn' : 'btn primary wide'}
                onClick={() => show({ kind: 'editor', type: 'payment', due: pair[0] })}
              >
                {tr('记录还款', 'Payment')}
              </button>
            ) : null}
            {maySettle ? (
              <button
                className="btn primary"
                onClick={() => show({ kind: 'settle', target: { kind: 'pair', a, b, mode } })}
              >
                {tr('结清两人往来', 'Settle pair')}
              </button>
            ) : null}
          </>
        ) : null
      }
    >
      <div className="pair-title">
        <FaceName id={a} size={38} />
        <ArrowRightLeft size={17} />
        <FaceName id={b} size={38} />
      </div>
      {panel.simple ? (
        <div className="notice">
          {together
            ? sharedPlanHint(tr)
            : tr(
                '这是按全员净额安排的建议转账。请大家先核对方案，全部转账完成后再统一结清。',
                'This transfer is based on the whole group’s balances. Agree on the plan before paying, then settle together after all transfers.',
              )}
        </div>
      ) : (
        <ModePicker mode={mode} onChange={changeMode} />
      )}
      <div className="pair-balances">
        {pair.length ? (
          pair.map((row) => (
            <div key={row.from} className="pair-due">
              <span>
                {member(row.from).name} → {member(row.to).name}
              </span>
              <MoneyList values={row.amounts} />
              <button className="text-btn" onClick={() => share([row], mode, panel.simple, true)}>
                <Bell />
                {tr('提醒', 'Remind')}
              </button>
            </div>
          ))
        ) : (
          <p className="pos">
            {panel.simple
              ? tr('当前方案中已无这笔转账', 'No longer part of the current plan')
              : original.allocations.length
                ? tr('折算后无需转账', 'No payment after conversion')
                : tr('两人之间已结清', 'Settled between these two')}
          </p>
        )}
        {qr.map((id) => (
          <div className="qr-line" key={id}>
            <small>
              {member(id).name} · {tr('收款码', 'QR codes')}
            </small>
            <QrButtons id={id} />
          </div>
        ))}
      </div>
      <h3 className="pair-sub">
        {panel.simple ? tr('两人原始往来', 'Direct transactions') : tr('往来明细', 'Transactions')}{' '}
        <span className="sub">{flow.length}</span>
      </h3>
      <p className="hint">
        {panel.simple
          ? tr(
              '这里只列出两人直接发生的往来，合计可能与全员方案不同。',
              'Direct transactions may differ from the recommended group transfer.',
            )
          : tr(
              '箭头表示当时的欠款或还款方向，金额按原币展示。',
              'Arrows show debt or payment direction. Figures use original currencies.',
            )}
      </p>
      {flow.map((h, i) => {
        const bill = h.type === 'bill'
        const settlement = h.type === 'payment' && h.ref.settlementGroup
        const r = h.ref
        const from = bill ? h.from : h.to,
          to = bill ? h.to : h.from
        return (
          <button className="pair-history" key={i} onClick={() => show({ kind: 'detail', id: r.id })}>
            <Food entry={r} />
            <span className="flex">
              <b>
                {bill
                  ? titleOf(r, d, lang)
                  : settlement
                    ? tr('结算冲抵', 'Offset')
                    : tr('还款', 'Payment')}
              </b>
              <span className="hint">
                {prettyDate(r.date, lang)} · {member(from).name} → {member(to).name}
              </span>
            </span>
            <Money
              value={!bill && !settlement ? r.amount : h.amt}
              cur={!bill && !settlement ? r.currency : h.cur}
              cls={!bill ? 'pos' : ''}
            />
            <ChevronRight size={15} />
          </button>
        )
      })}
    </Sheet>
  )
}

export function Settlement({ target }: { target: SettlementTarget }) {
  const { d, tr, lang, me, member, save, close, masked, setMasked } = useApp()
  const [plan] = useState(() => planSettlement(d, target))
  const [date, changeDate] = useState(today())
  const [method, changeMethod] = useState('')
  const [checked, check] = useState(false)
  const { error, busy, run } = useTask()
  if (!canManageLedger()) return <OwnerOnly title={tr('核对结算', 'Review settlement')} />
  const confirm = () =>
    run(async () => {
      if (masked) return
      const payments = settlementPayments(d, plan, { date, method, createdBy: me, lang })
      await save(
        { t: 'batch', ops: payments.map((v) => ({ t: 'putPayment', v })) },
        tr('结清', 'Settle') + ' · ' + date + ' · ' + plan.transfers.length,
        d,
      )
      close()
    })
  const simple = target.kind === 'all' && target.simplified
  const mode = target.mode === 'split' ? tr('分币种', 'Separate currencies') : target.mode
  return (
    <Sheet
      title={
        target.kind === 'all'
          ? tr('核对全员结算', 'Review group settlement')
          : tr('核对结算', 'Review settlement')
      }
      busy={busy}
      className="settle-sheet"
      footer={
        <>
          <InlineError error={error} />
          <button
            className="btn primary wide"
            disabled={
              masked || !checked || busy || !date || date < plan.minDate || !plan.allocations.length
            }
            onClick={confirm}
          >
            {busy ? <Spinner /> : <Check />}
            {tr('确认已结清', 'Confirm settlement')}
          </button>
        </>
      }
    >
      <div className="stack">
        <div className="notice">
          <Info size={16} />
          <span>
            {tr(
              '仅记录已完成的转账，不会实际扣款。确认后这组记录只能整体撤销。',
              'This records completed payments. It does not move money. You can undo the settlement as a group.',
            )}
          </span>
        </div>
        <h3>
          {simple ? tr('简化转账', 'Simplified') : tr('两两抵消', 'Pairwise')} · {mode}
        </h3>
        <div>
          {plan.transfers.length ? (
            plan.transfers.map((row, i) => (
              <div className="transfer-line" key={i}>
                <span>
                  {member(row.from).name} → {member(row.to).name}
                </span>
                <Money value={row.amt} cur={row.cur} />
              </div>
            ))
          ) : (
            <p>{tr('相互抵消，无需转账', 'Netting only. No transfers needed.')}</p>
          )}
        </div>
        <details className="settle-original">
          <summary>
            {tr('核对原始欠款', 'Review original debts')} ({plan.allocations.length})
          </summary>
          {plan.allocations.map((row, i) => (
            <div className="transfer-line" key={i}>
              <span>
                {member(row.from).name} → {member(row.to).name}
              </span>
              <Money value={row.amount} cur={row.currency} />
            </div>
          ))}
        </details>
        <p className="hint">
          {tr(
            '按最小货币单位取整转账，原币欠款按完整精度冲抵。',
            'Transfers use whole yen or cents, while original debts are offset in full.',
          )}
        </p>
        <div className="two">
          <DateInput value={date} onChange={changeDate} min={plan.minDate} />
          <Method value={method} onChange={changeMethod} />
        </div>
        {date < plan.minDate ? (
          <InlineError
            error={tr('日期不能早于最后一笔账目 ', 'Choose a date on or after ') + plan.minDate}
          />
        ) : null}
        {masked && (
          <button className="btn" onClick={() => setMasked(false)}>
            {tr('显示金额以核对结算', 'Show amounts to review settlement')}
          </button>
        )}
        <label className="check-line">
          <input
            type="checkbox"
            disabled={masked}
            checked={checked}
            onChange={(e) => check(e.target.checked)}
          />
          {plan.transfers.length
            ? tr('我已核对，以上转账均已完成', 'I have verified that all listed transfers are complete.')
            : tr('已确认相关成员同意抵扣', 'Everyone has agreed to offset these amounts.')}
        </label>
      </div>
    </Sheet>
  )
}
export function PayerSuggestion() {
  const { d, tr, show, canWrite, member } = useApp()
  const next = nextPayer(d)
  return (
    <Sheet
      title={tr('下一餐谁来付', 'Who pays next?')}
      small
      footer={
        next && canWrite ? (
          <button className="btn primary wide" onClick={() => show({ kind: 'editor', payer: next.id })}>
            {tr(
              '由' + member(next.id).name + '付款，记一笔',
              'Add with ' + member(next.id).name + ' paying',
            )}
          </button>
        ) : null
      }
    >
      {next ? (
        <div className="suggestion">
          <Avatar id={next.id} size={64} />
          <h2>{member(next.id).name}</h2>
          <span>
            {tr('当前净应付 ', 'Net due ')}
            <Money value={next.amt} cur="CNY" />
          </span>
          <p>
            {tr(
              '按各笔欠款的汇率折算，TA 是当前成员中净应付最多的人。下一餐由 TA 垫付，可以减少之后的转账。',
              'This member owes the largest net amount across currencies. Paying for the next meal may reduce subsequent transfers.',
            )}
          </p>
        </div>
      ) : (
        <Empty title={tr('大家都结清了', 'Everyone is settled')} />
      )}
    </Sheet>
  )
}
