import { useState, type ReactNode } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  Copy,
  PencilLine,
  Trash2,
  ZoomIn,
  ZoomOut,
  QrCode,
  Check,
} from 'lucide-react'
import { useApp, useTask, type Panel } from '../context'
import { canEditEntry, canManageLedger, EntryPermission } from '../editor/SharedAccess'
import { convert, payersOf, rateInfo, rateOf, roundedSharesOf } from '../calc'
import { entryOf, isBill, other, prettyDate, splitTypes, titleOf, typeOf } from '../ledger'
import type { Bill, Payment } from '../types'
import { Sheet, Empty, FaceName, Food, IconButton, InlineError, MediaImage, Money, Spinner } from './ui'

export function Photo({ panel }: { panel: Extract<Panel, { kind: 'photo' }> }) {
  const { tr } = useApp()
  const [index, select] = useState(panel.start || 0)
  const [zoom, setZoom] = useState(false)
  const total = panel.photos.length
  const step = (i: number) => {
    select((i + total) % total)
    setZoom(false)
  }
  return (
    <Sheet
      title={panel.title}
      className="photo-sheet"
      footer={
        <>
          {total > 1 ? (
            <>
              <IconButton label={tr('上一张', 'Previous')} onClick={() => step(index - 1)}>
                <ChevronLeft />
              </IconButton>
              <b>
                {index + 1} / {total}
              </b>
              <IconButton label={tr('下一张', 'Next')} onClick={() => step(index + 1)}>
                <ChevronRight />
              </IconButton>
            </>
          ) : null}
          <button className="btn sm" onClick={() => setZoom(!zoom)}>
            {zoom ? <ZoomOut /> : <ZoomIn />}
            {zoom ? tr('还原', 'Fit') : tr('放大', 'Zoom')}
          </button>
        </>
      }
    >
      <div className={'photo-viewport' + (zoom ? ' zoom' : '')} key={index}>
        <MediaImage src={panel.photos[index]} alt={panel.title} />
      </div>
    </Sheet>
  )
}
export function QrButtons({ id }: { id: string }) {
  const { member, t, show, tr } = useApp()
  const m = member(id)
  const qr = Object.entries(m.qr || {})
  if (!qr.length) return null
  return (
    <div className="wrap-row">
      {qr.map(([title, src]) => (
        <button
          type="button"
          className="btn sm"
          key={title}
          onClick={() =>
            show({
              kind: 'photo',
              title: m.name + ' · ' + t(title) + tr('收款码', ' QR'),
              photos: [src],
            })
          }
        >
          <QrCode />
          {t(title)}
        </button>
      ))}
    </div>
  )
}
export function DetailLine({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="detail-line">
      <span>{label}</span>
      <div>{children}</div>
    </div>
  )
}
function BillInfo({ bill }: { bill: Bill }) {
  const { t, tr, show, member, me } = useApp()
  const shares = roundedSharesOf(bill)
  const mode = bill.split.mode
  return (
    <>
      <DetailLine label={tr('付款人', 'Paid by')}>
        <div className="payers-line">
          {payersOf(bill).map((p) => (
            <div key={p.id} className="spread">
              <FaceName id={p.id} size={25} />
              {bill.payers?.length ? <Money value={p.amt} cur={bill.currency} /> : null}
            </div>
          ))}
        </div>
      </DetailLine>
      <div className="detail-block">
        <div className="spread">
          <h3>
            {tr(
              bill.kind === 'carry' ? '期初应付' : '分摊明细',
              bill.kind === 'carry' ? 'Opening debts' : 'Split details',
            )}
          </h3>
          <span className="sub">
            {t(splitTypes[mode])} ·{' '}
            {tr(bill.split.members.length + ' 人', bill.split.members.length + ' people')}
          </span>
        </div>
        {bill.split.members.map((id) => (
          <div className="split-line" key={id}>
            <FaceName id={id} size={29} />
            {id === me ? <span className="counter">{tr('我', 'Me')}</span> : null}
            <div className="flex" />
            {mode === 'ratio' ? (
              <span className="sub">
                {tr('权重 ', 'Weight ')}
                {bill.split.values?.[id]}
              </span>
            ) : null}
            <Money cur={bill.currency} value={shares[id]} />
          </div>
        ))}
        {mode === 'items' ? (
          <div className="item-details">
            {bill.split.items?.map((item, i) => (
              <div className="split-line" key={i}>
                <div className="flex">
                  {item.name || tr('菜品 ' + (i + 1), 'Item ' + (i + 1))}
                  <p className="hint">
                    {item.members.length
                      ? item.members.map((m) => member(m).name).join('、')
                      : tr('所有人', 'All')}
                  </p>
                </div>
                <Money cur={bill.currency} value={item.price} />
              </div>
            ))}
          </div>
        ) : null}
        {mode === 'amount' &&
        Object.values(bill.split.values || {}).reduce((s, v) => s + v, 0) < bill.amount - 1e-7 ? (
          <p className="hint">
            {tr(
              '已将未指定的部分平均分给所有参与人。',
              'The unassigned amount is shared equally by everyone.',
            )}
          </p>
        ) : null}
        {bill.kind === 'carry' && bill.currency === 'JPY' && bill.amount % 1 !== 0 ? (
          <p className="hint">
            {tr('原始结转保留小数，账面金额为 ', 'Opening balance preserved at ')}
            {bill.amount} JPY
          </p>
        ) : null}
      </div>
      {bill.photos?.length ? (
        <div className="detail-block">
          <h3>{tr('小票', 'Receipts')}</h3>
          <div className="thumbs">
            {bill.photos.map((src, i) => (
              <button
                className="thumb"
                key={i}
                onClick={() =>
                  show({ kind: 'photo', title: tr('小票', 'Receipt'), photos: bill.photos!, start: i })
                }
              >
                <MediaImage src={src} alt={tr('小票 ', 'Receipt ') + (i + 1)} />
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </>
  )
}
function PaymentInfo({ payment: p }: { payment: Payment }) {
  const { d, tr, member } = useApp()
  if (!p.settlementGroup)
    return (
      <>
        <DetailLine label={tr('付款人', 'Sender')}>
          <FaceName id={p.from} size={25} />
        </DetailLine>
        <DetailLine label={tr('收款人', 'Recipient')}>
          <FaceName id={p.to} size={25} />
        </DetailLine>
        <DetailLine label={tr('优先抵扣', 'Settle first')}>{p.creditCurrency || p.currency}</DetailLine>
        <p className="hint">
          {tr(
            '按时间顺序先还较早的欠款。跨币种抵扣采用各笔欠款原来的汇率。',
            'Older debts are settled first. Each cross-currency offset uses the original debt’s rate.',
          )}
        </p>
      </>
    )
  const group = d.payments.filter((x) => x.settlementGroup === p.settlementGroup)
  const offsets = group.flatMap((item) => item.allocations || [])
  return (
    <>
      <DetailLine label={tr('结算方式', 'Settlement')}>
        {p.settlementSimplified ? tr('简化转账', 'Simplified') : tr('两两抵消', 'Pairwise')} ·{' '}
        {p.settlementMode === 'split' ? tr('分币种', 'Separate') : p.settlementMode}
      </DetailLine>
      {group.length > 1 ? (
        <div className="detail-block">
          <h3>{tr('同一组转账', 'Payments in this settlement')}</h3>
          {group.map((row) => (
            <div key={row.id} className="split-line">
              {member(row.from).name} → {member(row.to).name}
              <span className="flex" />
              <Money cur={row.currency} value={row.amount} />
            </div>
          ))}
        </div>
      ) : null}
      <div className="detail-block">
        <h3>{tr('已抵扣的原币欠款', 'Original debts cleared')}</h3>
        {offsets.map((item, i) => (
          <div key={i} className="split-line">
            {member(item.from).name} → {member(item.to).name}
            <span className="flex" />
            <Money cur={item.currency} value={item.amount} />
          </div>
        ))}
        <p className="hint">
          {canManageLedger()
            ? tr(
                '结算保留了精确的原币金额。可撤销整次结算，再重新记录。',
                'Exact amounts are preserved. Undo this settlement to record it again.',
              )
            : tr(
                '结算保留了精确的原币金额。如需撤销，请联系账本管理员。',
                'Exact amounts are preserved. Ask the ledger owner to undo this settlement.',
              )}
        </p>
      </div>
    </>
  )
}
export function Detail({ id }: { id: string }) {
  const { d, tr, t, lang, show, back, save, canWrite, ask, member } = useApp()
  const { busy, error, run } = useTask()
  const r = entryOf(d, id)
  if (!r)
    return (
      <Sheet title={tr('账目详情', 'Entry details')} small>
        <Empty title={tr('找不到这条记录', 'Entry not found')} />
      </Sheet>
    )
  const bill = isBill(r)
  const title = titleOf(r, d, lang)
  const group = bill ? '' : r.settlementGroup
  const editable = group ? canManageLedger() : canEditEntry(id)
  const mayChange = canWrite && editable
  const mayCopy = canWrite && bill && r.kind !== 'carry'
  const removing = group ? tr('撤销结算', 'Undo settlement') : tr('删除', 'Delete')
  const remove = () =>
    run(async () => {
      const payments = group ? d.payments.filter((x) => x.settlementGroup === group) : []
      if (
        !(await ask({
          title: group
            ? tr('撤销整次结算？', 'Undo the whole settlement?')
            : tr('删除这条账目？', 'Delete this entry?'),
          body: group
            ? tr(
                '本次结算的 ' +
                  payments.length +
                  ' 条记录将一起撤销，相关欠款会重新计算。不会发起真实退款。',
                'This removes all ' +
                  payments.length +
                  ' records in the settlement and recalculates balances. No money will be refunded.',
              )
            : tr(
                '将删除「' + title + '」，所有成员的余额会随之更新。',
                '“' + title + '” will be removed and all balances recalculated.',
              ),
          confirm: removing,
          danger: true,
        }))
      )
        return
      await save(
        group
          ? { t: 'batch', ops: payments.map((row) => ({ t: 'delPayment', id: row.id })) }
          : { t: bill ? 'delBill' : 'delPayment', id },
        removing + ' ' + r.date + ' ' + title,
        d,
      )
      back()
    })
  const info = rateInfo(r.date)
  const rate = rateOf(r, d)
  return (
    <Sheet
      title={
        group
          ? tr('结算详情', 'Settlement details')
          : bill
            ? tr('账目详情', 'Expense details')
            : tr('还款详情', 'Payment details')
      }
      className="detail-sheet"
      busy={busy}
      footer={
        mayChange || mayCopy ? (
          <>
            <InlineError error={error} />
            {mayChange ? (
              <>
                <button className="text-btn danger" onClick={remove} disabled={busy}>
                  {busy ? <Spinner /> : <Trash2 />}
                  {removing}
                </button>
                <span className="flex" />
              </>
            ) : null}
            {mayCopy ? (
              <button
                className={mayChange ? 'btn' : 'btn primary wide'}
                onClick={() => show({ kind: 'editor', copy: id })}
                disabled={busy}
              >
                <Copy />
                {tr('再记一笔', 'Copy')}
              </button>
            ) : null}
            {mayChange && !group ? (
              <button
                className="btn primary"
                disabled={busy}
                onClick={() => show({ kind: 'editor', id, type: bill ? 'bill' : 'payment' })}
              >
                <PencilLine />
                {tr('编辑', 'Edit')}
              </button>
            ) : null}
          </>
        ) : null
      }
    >
      <section className="detail-cover">
        <Food entry={r} />
        <h2>{!bill && group && !r.amount ? tr('仅冲抵，无需转账', 'Netting only') : title}</h2>
        <span className="sub">
          {prettyDate(r.date, lang, true, true)} · {group ? tr('结清', 'Settled') : t(typeOf(r))}
        </span>
        <Money cur={r.currency} value={r.amount} />
        {r.amount > 0 && !group ? (
          <Money
            cls="other"
            prefix="≈ "
            cur={other(r.currency)}
            value={convert(r.amount, r.currency, other(r.currency), rate)}
          />
        ) : null}
      </section>
      <DetailLine label={tr('支付方式', 'Method')}>{t(r.method || '未记录')}</DetailLine>
      {!group ? (
        <DetailLine label={tr('汇率', 'Exchange rate')}>
          <span>100 JPY = {+(rate * 100).toFixed(6)} CNY</span>
          <p className="hint">
            {r.rateSource === 'manual'
              ? tr('手动设置', 'Manual rate')
              : info
                ? (info.exact ? '' : tr('暂用 ', 'Using ')) + tr('银联 ', 'UnionPay ') + info.date
                : tr('估算汇率', 'Estimated')}
          </p>
        </DetailLine>
      ) : null}
      {bill ? <BillInfo bill={r} /> : <PaymentInfo payment={r} />}
      {r.note ? (
        <div className="detail-block">
          <h3>{tr('备注', 'Note')}</h3>
          <p className="note">{r.note}</p>
        </div>
      ) : null}
      {r.createdBy || r.createdAt ? (
        <div className="byline">
          {r.createdBy
            ? tr(member(r.createdBy).name + ' 记录', 'Recorded by ' + member(r.createdBy).name)
            : null}{' '}
          {r.createdAt
            ? new Date(r.createdAt).toLocaleString(lang === 'zh' ? 'zh-CN' : 'en-US', {
                dateStyle: 'medium',
                timeStyle: 'short',
              })
            : ''}
        </div>
      ) : null}
      {!group && !editable ? <EntryPermission /> : null}
    </Sheet>
  )
}
export function Share({ title, text }: { title: string; text: string }) {
  const { tr, toast } = useApp()
  const [value, edit] = useState(text)
  const [copied, set] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value)
      set(true)
      toast(tr('已复制，粘贴到群聊即可', 'Copied. Paste into your chat.'))
    } catch {
      const box = document.getElementById('share-text') as HTMLTextAreaElement
      box.focus()
      box.select()
      if (document.execCommand('copy')) {
        set(true)
        toast(tr('已复制', 'Copied'))
      } else toast(tr('文字已选中，请手动复制', 'Text selected. Copy it manually.'), 'info')
    }
  }
  return (
    <Sheet
      title={title}
      small
      footer={
        <button className="btn primary" disabled={!value} onClick={copy}>
          {copied ? <Check /> : <Copy />}
          {copied ? tr('已复制', 'Copied') : tr('复制文字', 'Copy text')}
        </button>
      }
    >
      <textarea
        className="share-text"
        id="share-text"
        aria-label={title}
        value={value}
        onChange={(e) => {
          edit(e.target.value)
          set(false)
        }}
      />
      <p className="hint">
        {tr('可以编辑内容，复制后自行发送。', 'Edit the message, then copy and send it yourself.')}
      </p>
    </Sheet>
  )
}
