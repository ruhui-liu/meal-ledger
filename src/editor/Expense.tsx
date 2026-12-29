import { useState } from 'react'
import { Check, ChevronDown, Plus, Trash2, UsersRound } from 'lucide-react'
import { roundedSharesOf, isZero, roundCur } from '../calc'
import { activeIds, number, splitTypes, toggle, unit } from '../ledger'
import { useApp } from '../context'
import type { SplitMode } from '../types'
import { Avatar, FaceName, IconButton, Money, Segmented } from '../components/ui'
import { buildSplit, contributions, dish, readAmount, type DishInput } from './form'
import { type FormFields, Method, PersonChoice } from './Fields'
import { canManageLedger } from './SharedAccess'

function People({
  label,
  ids,
  selected,
  onChange,
  small = false,
  allowAdd = false,
}: {
  label: string
  ids: string[]
  selected: string[]
  onChange: (v: string[]) => void
  small?: boolean
  allowAdd?: boolean
}) {
  const { show, member, tr } = useApp()
  return (
    <div role="group" aria-label={label} className={'people-chips' + (small ? ' small' : '')}>
      {ids.map((id) => (
        <button
          key={id}
          type="button"
          aria-pressed={selected.includes(id)}
          onClick={() => onChange(toggle(selected, id))}
        >
          <Avatar id={id} size={small ? 20 : 26} />
          <span>{member(id).name}</span>
          {selected.includes(id) && !small ? (
            <i>
              <Check size={10} strokeWidth={3} />
            </i>
          ) : null}
        </button>
      ))}
      {allowAdd && canManageLedger() ? (
        <button
          type="button"
          className="add-person"
          onClick={() => show({ kind: 'member', onSave: (m) => onChange([...selected, m.id]) })}
        >
          <Plus size={15} />
          {tr('新成员', 'New')}
        </button>
      ) : null}
    </div>
  )
}
export function Payers({ f, patch, minor }: { minor: boolean } & FormFields) {
  const { tr, d, member } = useApp()
  const ids = [...new Set([...activeIds(d), ...f.payerIds])]
  const amount = readAmount(f.amount, f.currency, minor)
  const parts = contributions(f, amount, minor)
  return (
    <div className="payer-section stack">
      <div className="two">
        {f.multi ? (
          <div className="field">
            <span>{tr('付款人', 'Payers')}</span>
            <button
              type="button"
              className="choice multi-on"
              onClick={() => patch({ multi: false, payerIds: f.payerIds.slice(0, 1) })}
            >
              <UsersRound size={16} />
              {tr('多人付款', 'Multiple')}
              <span>{tr('切换', 'Switch')}</span>
            </button>
          </div>
        ) : (
          <div className="one-payer">
            <PersonChoice
              label={tr('付款人', 'Payer')}
              ids={ids}
              value={f.payerIds[0] || ''}
              onChange={(id) => patch({ payerIds: [id] })}
            />
            {ids.length > 1 || canManageLedger() ? (
              <button type="button" className="text-btn" onClick={() => patch({ multi: true })}>
                {tr('多人付款', 'Multiple')}
              </button>
            ) : null}
          </div>
        )}
        <Method value={f.method} onChange={(method) => patch({ method })} />
      </div>
      {f.multi ? (
        <div className="stack multi-pay">
          <People
            label={tr('选择付款人', 'Choose payers')}
            ids={ids}
            selected={f.payerIds}
            onChange={(payerIds) => patch({ payerIds })}
            allowAdd
          />
          {parts.length > 1 ? (
            <div className="input-rows">
              {parts.map(({ id, amount: paid }) => (
                <div className="member-input" key={id}>
                  <FaceName id={id} size={26} />
                  <input
                    inputMode="decimal"
                    aria-label={member(id).name + tr(' 付款金额', ' paid')}
                    value={f.paid[id] || ''}
                    placeholder={
                      Number.isFinite(paid) && paid >= 0 ? String(roundCur(paid, f.currency)) : '—'
                    }
                    onChange={(e) => patch({ paid: { ...f.paid, [id]: e.target.value } })}
                  />
                  <Money value={paid} cur={f.currency} />
                </div>
              ))}
              <p className="hint">
                {tr(
                  '留空的付款人平均垫付剩余金额。',
                  'Leave an amount blank to share the remaining payment.',
                )}
              </p>
            </div>
          ) : (
            <p className="hint">
              {tr(
                '请再选一位付款人，或切换到单人付款。',
                'Choose another payer or switch to one payer.',
              )}
            </p>
          )}
        </div>
      ) : null}
    </div>
  )
}
function Dishes({ f, patch, minor }: { minor: boolean } & FormFields) {
  const { tr, lang } = useApp()
  const update = (i: number, input: Partial<DishInput>) =>
    patch({ items: f.items.map((it, j) => (j === i ? { ...it, ...input } : it)) })
  const total = f.items.reduce((total, it) => total + (readAmount(it.price, f.currency, minor) || 0), 0)
  const diff = readAmount(f.amount, f.currency, minor) - total
  return (
    <div className="dish-fields">
      {f.items.map((it, i) => (
        <div key={i} className="dish-field">
          <div className="row">
            <input
              value={it.name}
              maxLength={100}
              aria-label={tr('菜名 ', 'Item name ') + (i + 1)}
              placeholder={tr('菜品 ', 'Item ') + (i + 1)}
              onChange={(e) => update(i, { name: e.target.value })}
            />
            <input
              inputMode="decimal"
              value={it.price}
              aria-label={tr('菜价 ', 'Item price ') + (i + 1)}
              placeholder={tr('金额', 'Price')}
              onChange={(e) => update(i, { price: e.target.value })}
            />
            <IconButton
              label={tr('移除菜品 ', 'Remove item ') + (i + 1)}
              onClick={() => patch({ items: f.items.filter((_, j) => i !== j) })}
            >
              <Trash2 size={16} />
            </IconButton>
          </div>
          <div className="dish-who">
            <button
              type="button"
              aria-pressed={!it.members.length}
              onClick={() => update(i, { members: [] })}
            >
              {tr('全部', 'All')}
            </button>
            <People
              label={tr('谁吃了第 ' + (i + 1) + ' 项', 'Shared item ' + (i + 1))}
              ids={f.members}
              selected={it.members}
              onChange={(members) => update(i, { members })}
              small
            />
          </div>
        </div>
      ))}
      <div className="spread">
        <button
          className="text-btn"
          type="button"
          onClick={() => patch({ items: [...f.items, dish()] })}
        >
          <Plus />
          {tr('添加菜品', 'Add item')}
        </button>
        {total > 0 ? (
          <button
            type="button"
            className="text-btn"
            onClick={() => patch({ amount: String(roundCur(total, f.currency)) })}
          >
            {tr('用菜品合计 ', 'Use subtotal ')}
            {number(total, f.currency)} {unit(f.currency, lang)}
          </button>
        ) : null}
      </div>
      {total > 0 && Number.isFinite(diff) && !isZero(diff, f.currency) ? (
        <p className="hint">
          {tr('实付与菜品相差 ', 'The difference of ')}
          {diff < 0 ? '−' : ''}
          {number(diff, f.currency)} {unit(f.currency, lang)}
          {tr('，将按每人所点金额占比分摊。', ' is split in proportion to items.')}
        </p>
      ) : null}
    </div>
  )
}
export function SplitFields({ f, patch, minor }: { minor: boolean } & FormFields) {
  const { d, tr, t, member } = useApp()
  const [preview, expand] = useState(false)
  const amount = readAmount(f.amount, f.currency, minor)
  const valid = Number.isFinite(amount) && amount > 0
  const ids = [...new Set([...activeIds(d), ...f.members])]
  const split = buildSplit(f, minor)
  const shares = roundedSharesOf({ split, amount: valid ? amount : 0, currency: f.currency })
  const all = ids.length > 0 && f.members.length === ids.length
  const update = (members: string[]) =>
    patch({
      members,
      items: f.items.map((it) => ({ ...it, members: it.members.filter((id) => members.includes(id)) })),
    })
  const choose = (mode: SplitMode) =>
    patch({ mode, ...(mode === 'items' && !f.items.length ? { items: [dish()] } : {}) })
  const remaining = amount - Object.values(split.values || {}).reduce((a, b) => a + b, 0)
  return (
    <>
      <div className="field">
        <div className="spread">
          <span className="label">
            {tr('参与分摊', 'Participants')} · {f.members.length}
          </span>
          {ids.length ? (
            <button type="button" className="text-btn" onClick={() => update(all ? [] : ids)}>
              {all ? tr('清空', 'Clear') : tr('全选', 'All')}
            </button>
          ) : null}
        </div>
        <People
          label={tr('参与分摊', 'Participants')}
          selected={f.members}
          ids={ids}
          onChange={update}
          allowAdd
        />
      </div>
      <div className="field split-field">
        <span>{tr('分账方式', 'Split method')}</span>
        <Segmented<SplitMode>
          label={tr('分账方式', 'Split method')}
          options={(Object.keys(splitTypes) as SplitMode[]).map((key) => [key, t(splitTypes[key])])}
          value={f.mode}
          onChange={choose}
        />
        {f.mode === 'amount' || f.mode === 'ratio' ? (
          <div className="input-rows">
            {f.members.map((id) => (
              <div className="member-input" key={id}>
                <FaceName id={id} size={26} />
                <input
                  inputMode="decimal"
                  aria-label={member(id).name + ' ' + t(splitTypes[f.mode])}
                  value={f.values[id] || ''}
                  placeholder="0"
                  onChange={(e) => patch({ values: { ...f.values, [id]: e.target.value } })}
                />
                <Money value={shares[id]} cur={f.currency} />
              </div>
            ))}
            {f.mode === 'ratio' ? (
              <p className="hint">
                {tr(
                  '填写相对份数或各自的点单金额，例如 2、1、1。',
                  'Use relative weights or individual order totals, e.g. 2, 1, 1.',
                )}
              </p>
            ) : Number.isFinite(remaining) && remaining < -0.000001 ? (
              <p className="hint neg">{tr('已超过总额', 'Above total')}</p>
            ) : (
              <p className="hint">
                {tr(
                  '指定金额以外的部分由所有参与人平分。',
                  'Everyone shares any remaining balance equally.',
                )}
              </p>
            )}
          </div>
        ) : null}
        {f.mode === 'items' ? <Dishes f={f} patch={patch} minor={minor} /> : null}
        {valid && f.members.length > 0 && ['items', 'equal'].includes(f.mode) ? (
          <div className="split-preview">
            <button
              className="spread"
              type="button"
              aria-expanded={preview}
              onClick={() => expand(!preview)}
            >
              <span>{tr('查看每人分摊', 'Individual shares')}</span>
              <span className="flex" />
              {f.mode === 'equal' ? (
                <Money
                  prefix={tr('人均 ', 'Avg. ')}
                  value={amount / f.members.length}
                  cur={f.currency}
                />
              ) : null}
              <ChevronDown size={15} />
            </button>
            {preview ? (
              <>
                {f.members.map((id) => (
                  <div className="split-line" key={id}>
                    <FaceName id={id} size={25} />
                    <span className="flex" />
                    <Money cur={f.currency} value={shares[id]} />
                  </div>
                ))}
                {minor && new Set(Object.values(shares)).size > 1 && f.mode === 'equal' ? (
                  <p className="hint">
                    {tr(
                      '无法整除的余数按选人顺序分配，合计与实付一致。',
                      'Spare yen or cents go in selection order so the shares add up.',
                    )}
                  </p>
                ) : null}
              </>
            ) : null}
          </div>
        ) : null}
      </div>
    </>
  )
}
