import { ArrowRightLeft, CheckCircle2 } from 'lucide-react'
import { isZero, pairBalance, roundCur, type Amounts } from '../calc'
import { currencies, other, moneyText } from '../ledger'
import { useApp } from '../context'
import { planSettlement } from '../settlement'
import type { Ledger, Payment, Currency } from '../types'
import { QrButtons } from '../components/Details'
import { IconButton } from '../components/ui'
import { DateInput, Method, PersonChoice, type FormFields } from './Fields'
import { readAmount, type Form } from './form'
import { applyOp } from '../store'
import { canManageLedger } from './SharedAccess'

export function matchSettlement(d: Ledger, f: Form, editing: boolean) {
  // Exact matching creates a settlement group. A member's payment must remain
  // an ordinary entry, even when its amount happens to clear the balance.
  if (!canManageLedger()) return null
  if (editing || !f.to || !f.from || f.from === f.to || f.rate !== null) return null
  const amount = readAmount(f.amount, f.currency)
  if (!(amount > 0)) return null
  for (const mode of f.cross ? [f.currency] : ['split' as const, f.currency]) {
    const plan = planSettlement(d, { kind: 'debt', from: f.from, to: f.to, mode, currency: f.currency })
    if (plan.minDate <= f.date && plan.transfers.length === 1 && plan.transfers[0].amt === amount)
      return plan
  }
  return null
}
export function paymentBalance(d: Ledger, p: Payment) {
  const before = pairBalance(
    { ...d, payments: d.payments.filter((x) => x.id !== p.id) },
    p.from,
    p.to,
    'split',
  )
  const after = pairBalance(applyOp(d, { t: 'putPayment', v: p }), p.from, p.to, 'split')
  const overpaid = currencies.some(
    (cur) => roundCur(after[cur] || 0, cur) < Math.min(0, roundCur(before[cur] || 0, cur)),
  )
  return { before, after, overpaid }
}
export function Repayment({
  f,
  patch,
  record,
  exact,
  setExact,
  editing,
}: FormFields & { record: Payment; exact: boolean; setExact: (v: boolean) => void; editing: boolean }) {
  const { d, member, tr, lang } = useApp()
  const valid = !!(f.to && f.from && f.to !== f.from)
  const numbers = valid ? paymentBalance(d, record) : null
  const match = matchSettlement(d, f, editing)
  const ids = d.members.map((m) => m.id)
  const describe = (a: Amounts) => {
    const text = currencies
      .filter((cur) => !isZero(a[cur] || 0, cur))
      .map((cur) => {
        const v = a[cur]!
        const debtor = member(v > 0 ? f.from : f.to).name
        return tr(debtor + ' 欠 ', debtor + ' owes ') + moneyText(Math.abs(v), cur, lang)
      })
    return text.join(' · ') || tr('已结清', 'All settled')
  }
  const fill = (cur: Currency, value: number) =>
    patch({ currency: cur, amount: String(roundCur(value, cur)), cross: false })
  return (
    <>
      <div className="pay-pair">
        <PersonChoice
          label={tr('谁还款', 'Sender')}
          ids={ids.filter((id) => id !== f.to)}
          value={f.from}
          onChange={(from) => patch({ from })}
        />
        <IconButton
          label={tr('交换付款和收款人', 'Swap people')}
          onClick={() => patch({ from: f.to, to: f.from })}
        >
          <ArrowRightLeft size={16} />
        </IconButton>
        <PersonChoice
          label={tr('还给谁', 'Recipient')}
          ids={ids.filter((id) => id !== f.from)}
          value={f.to}
          onChange={(to) => patch({ to })}
        />
      </div>
      {valid && numbers ? (
        <div className="owed-now">
          <div className="spread">
            <b>{tr('当前往来', 'Outstanding')}</b>
            <span className="hint">{tr('不含本次还款', 'Before this payment')}</span>
          </div>
          <div className="wrap-row">
            {describe(numbers.before)}
            {currencies.map((cur) => {
              const v = numbers.before[cur] || 0
              return v > 0 && !isZero(v, cur) ? (
                <button type="button" className="text-btn" key={cur} onClick={() => fill(cur, v)}>
                  {tr('填入', 'Use ') + cur}
                </button>
              ) : null
            })}
          </div>
          {match ? (
            <label className="check-line">
              <input type="checkbox" checked={exact} onChange={(ev) => setExact(ev.target.checked)} />
              {match.target.mode === 'split'
                ? tr('按实际欠款结清该币种，消除尾差', 'Clear the exact balance including rounding')
                : tr('按折算金额结清两人的全部币种', 'Settle both currencies at the converted total')}
            </label>
          ) : null}
          {record.amount > 0 ? (
            <div className="after-balance">
              <CheckCircle2 size={15} />
              {tr('保存后', 'After saving')} ·{' '}
              {match && exact
                ? describe(match.target.mode === 'split' ? { ...numbers.before, [f.currency]: 0 } : {})
                : describe(numbers.after)}
            </div>
          ) : null}
        </div>
      ) : null}
      {member(f.to).qr ? (
        <div className="field">
          <span>
            {tr('收款码', 'Payment QR')} · {member(f.to).name}
          </span>
          <QrButtons id={f.to} />
        </div>
      ) : null}
      <div className="two">
        <DateInput value={f.date} onChange={(date) => patch({ date })} />
        <Method value={f.method} onChange={(method) => patch({ method })} />
      </div>
      <div className="stack cross-note">
        <label className="check-line">
          <input
            type="checkbox"
            checked={f.cross}
            onChange={(e) => patch({ cross: e.target.checked })}
          />
          {tr('优先抵扣另一币种的欠款', 'Apply to the other currency first')} ({other(f.currency)})
        </label>
        <p className="hint">
          {tr(
            '从最早的欠款开始抵扣，跨币种时使用各笔欠款原来的汇率。仅记录已经发生的还款，不会实际转账。',
            'Oldest debts first. Each debt uses its original exchange rate. This records an existing payment and never moves money.',
          )}
        </p>
      </div>
    </>
  )
}
