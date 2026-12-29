import { useState, useMemo, useRef, type ReactNode } from 'react'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { Calculator, Delete, PencilLine, Plus, X } from 'lucide-react'
import { convert, rateInfo, rateOf } from '../calc'
import { useApp } from '../context'
import { allEntries, isBill, meals, normalized, number, other, prettyDate, unit } from '../ledger'
import type { Bill, Currency } from '../types'
import { Choice, FaceName, IconButton } from '../components/ui'
import { manualRate, readAmount, type Form, type Patch } from './form'
import { canManageLedger } from './SharedAccess'
export type FormFields = { f: Form; patch: Patch }

export function AmountField({
  f,
  patch,
  minor,
  scanButton,
}: { minor: boolean; scanButton?: ReactNode } & FormFields) {
  const { d, tr, lang } = useApp()
  const [calc, setCalc] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const { currency, amount } = f
  const isManual = f.rate !== null
  const info = rateInfo(f.date)
  const rate = isManual ? manualRate(f.rate!) : rateOf({ date: f.date }, d)
  const foreign = other(currency)
  const value = readAmount(amount, currency, minor)
  const valid = Number.isFinite(value) && value > 0
  const showResult = valid && Number(amount.replaceAll(',', '')) !== value
  const rateLabel = info
    ? tr('银联', 'UnionPay') + (info.exact ? '' : ' ' + info.date.slice(5).replace('-', '/'))
    : tr('估算', 'Estimate')
  const apply = (key: string) => {
    const text = amount
    if (key === '=') {
      if (Number.isFinite(value)) {
        patch({ amount: String(value) })
        setCalc(false)
      }
      return
    }
    patch({
      amount:
        key === 'C' ? '' : key === 'del' ? text.slice(0, -1) : text.length < 128 ? text + key : text,
    })
  }
  return (
    <div className="amount-field">
      <div className="spread">
        <label className="label" htmlFor="amount">
          {tr('金额', 'Amount')}
        </label>
        <div className="row">
          {scanButton}
          <IconButton
            className="calc-btn"
            label={tr('计算器', 'Calculator')}
            aria-pressed={calc}
            onClick={() => setCalc(!calc)}
          >
            <Calculator size={18} />
          </IconButton>
        </div>
      </div>
      <div className="amount-line">
        <Choice<Currency>
          className="cur-choice"
          label={tr('币种', 'Currency')}
          value={currency}
          onChange={(currency) => patch({ currency })}
          options={[
            ['JPY', tr('日元 JPY', 'Japanese yen')],
            ['CNY', tr('人民币 CNY', 'Chinese yuan')],
          ]}
        >
          {currency}
        </Choice>
        <input
          ref={input}
          id="amount"
          autoComplete="off"
          name="amount"
          inputMode={calc ? 'none' : 'decimal'}
          value={amount}
          maxLength={128}
          placeholder={currency === 'JPY' ? '0' : '0.00'}
          onChange={(e) => patch({ amount: e.target.value })}
          onKeyDown={(ev) => {
            if (ev.key === '=' || ev.key === 'Enter') {
              ev.preventDefault()
              apply('=')
            }
          }}
        />
        {amount ? (
          <IconButton
            className="erase"
            label={tr('清空金额', 'Clear amount')}
            onClick={() => {
              patch({ amount: '' })
              input.current?.focus()
            }}
          >
            <X size={17} />
          </IconButton>
        ) : null}
      </div>
      {showResult ? (
        <button className="calc-result" type="button" onClick={() => apply('=')}>
          = {number(value, currency)} {unit(currency, lang)}
        </button>
      ) : null}
      {calc ? (
        <div className="calculator">
          {[
            '7',
            '8',
            '9',
            '÷',
            '4',
            '5',
            '6',
            '×',
            '1',
            '2',
            '3',
            '−',
            '0',
            '.',
            'del',
            '+',
            'C',
            '(',
            ')',
            '=',
          ].map((key) => (
            <button
              key={key}
              type="button"
              className={!/^\d/.test(key) ? 'operator' : ''}
              onClick={() => apply(key)}
              aria-label={key === 'del' ? tr('退格', 'Backspace') : key}
            >
              {key === 'del' ? <Delete size={18} /> : key}
            </button>
          ))}
        </div>
      ) : null}
      {isManual ? (
        <div className="manual-rate">
          <label>
            100 JPY ={' '}
            <input
              inputMode="decimal"
              aria-label={tr('手动汇率', 'Custom exchange rate')}
              value={f.rate || ''}
              onChange={(e) => patch({ rate: e.target.value })}
            />{' '}
            CNY
          </label>
          <button type="button" className="text-btn" onClick={() => patch({ rate: null })}>
            {tr('恢复自动', 'Use auto')}
          </button>
        </div>
      ) : (
        <div className="exchange-line">
          <span>
            {valid
              ? '≈ ' +
                number(convert(value, currency, foreign, rate), foreign) +
                ' ' +
                unit(foreign, lang)
              : tr('支持算式，如 850+320', 'Try 850+320')}
          </span>
          <button
            className="rate-edit"
            type="button"
            title={info?.date}
            onClick={() => patch({ rate: String(+(rate * 100).toFixed(9)) })}
          >
            <span>
              {rateLabel} · {tr('100円', '100 JPY')} ≈ {(rate * 100).toFixed(4)} {tr('元', 'CNY')}
            </span>
            <PencilLine size={12} />
            <span className="sr-only"> · {tr('手动修改汇率', 'Set exchange rate')}</span>
          </button>
        </div>
      )}
      {isManual && valid && rate > 0 ? (
        <p className="hint">
          ≈ {number(convert(value, currency, foreign, rate), foreign)} {foreign}
        </p>
      ) : null}
    </div>
  )
}
export function Place({ f, patch, allowSuggest = true }: FormFields & { allowSuggest?: boolean }) {
  const { d, lang, tr } = useApp()
  const [open, focus] = useState(false)
  const [index, setIndex] = useState(-1)
  const [used, mark] = useState('')
  const recent = useMemo(() => {
    const byName = new Map<string, Bill>()
    for (const r of allEntries(d)) {
      if (!isBill(r) || r.kind === 'carry' || !r.title) continue
      const key = normalized(r.title)
      if (!byName.has(key)) byName.set(key, r)
    }
    return [...byName.entries()]
  }, [d])
  const query = normalized(f.title)
  const filtered = open ? recent.filter(([key]) => key.includes(query)).slice(0, 5) : []
  const pick = (item: Bill) => {
    const ids = item.split.members.filter((id) => d.members.some((m) => m.id === id && !m.inactive))
    const patchFields: Partial<Form> = { title: item.title }
    if (!f.amount) patchFields.currency = item.currency
    if (!f.method && d.methods.includes(item.method)) patchFields.method = item.method
    if (ids.length && f.mode === 'equal' && allowSuggest) patchFields.members = ids
    patch(patchFields)
    focus(false)
    mark(item.date)
  }
  return (
    <div className="field place-field">
      <label className="label" htmlFor="place">
        {tr('店名 / 内容', 'Place or description')}
      </label>
      <input
        id="place"
        value={f.title}
        maxLength={140}
        placeholder={tr('在哪儿吃的？', 'Where did you go?')}
        onChange={(e) => {
          patch({ title: e.target.value })
          focus(true)
          mark('')
          setIndex(-1)
        }}
        onFocus={() => focus(true)}
        onBlur={() => focus(false)}
        autoComplete="off"
        role="combobox"
        aria-expanded={open && !!filtered.length}
        aria-controls="places"
        aria-autocomplete="list"
        aria-activedescendant={index >= 0 ? 'place-' + index : undefined}
        onKeyDown={(e) => {
          if (!open || !filtered.length || e.nativeEvent.isComposing) return
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            setIndex((i) => (i + (e.key === 'ArrowDown' ? 1 : -1) + filtered.length) % filtered.length)
          }
          if (e.key === 'Enter' && filtered[index]) {
            e.preventDefault()
            pick(filtered[index][1])
          }
          if (e.key === 'Escape') {
            focus(false)
            e.stopPropagation()
          }
        }}
      />
      {open && filtered.length ? (
        <div id="places" role="listbox" className="menu places">
          {filtered.map(([key, r], i) => (
            <button
              key={key}
              type="button"
              role="option"
              id={'place-' + i}
              aria-selected={i === index}
              className="menu-item"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(r)}
            >
              <span>{r.title}</span>
              <small>
                {r.currency} · {prettyDate(r.date, lang)}
              </small>
            </button>
          ))}
        </div>
      ) : null}
      {used ? (
        <span className="hint">
          {tr(
            '已参考 ' + used + ' 的记录，请核对付款和参与人。',
            'Based on ' + used + '. Check the payer and participants.',
          )}
        </span>
      ) : null}
    </div>
  )
}
export function Method({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { d, t, tr } = useApp()
  const options = [...new Set([...d.methods, value])].filter(Boolean).map((x) => [x, t(x)] as const)
  return (
    <div className="field">
      <span className="label">{tr('支付方式', 'Method')}</span>
      <Choice
        label={tr('支付方式', 'Method')}
        value={value}
        onChange={onChange}
        options={[['', tr('未选择', 'None')], ...options]}
      />
    </div>
  )
}
export function DateInput({
  value,
  onChange,
  min,
}: {
  value: string
  onChange: (v: string) => void
  min?: string
}) {
  const { tr } = useApp()
  return (
    <label className="field date-input">
      <span>{tr('日期', 'Date')}</span>
      <input
        type="date"
        name="date"
        value={value}
        min={min || '1900-01-01'}
        max="9999-12-31"
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  )
}
export function When({ f, patch }: FormFields) {
  const { tr, t } = useApp()
  return (
    <div className="two">
      <DateInput value={f.date} onChange={(date) => patch({ date })} />
      <div className="field">
        <span className="label">{tr('餐别', 'Meal')}</span>
        <Choice
          label={tr('餐别', 'Meal')}
          value={f.meal}
          onChange={(meal) => patch({ meal })}
          options={[...new Set([...meals, f.meal])].map((m) => [m, t(m || '其他')])}
        />
      </div>
    </div>
  )
}
export function PersonChoice({
  label,
  value,
  onChange,
  ids,
}: {
  label: string
  value: string
  onChange: (v: string) => void
  ids: string[]
}) {
  const { tr, show } = useApp()
  const all = [...new Set([...ids, value].filter(Boolean))]
  const manage = canManageLedger()
  if (!manage && !all.length)
    return (
      <div className="field">
        <span className="label">{label}</span>
        <small>{tr('请联系账本管理员添加成员', 'Ask the owner to add another person')}</small>
      </div>
    )
  return (
    <div className="field">
      <span className="label">{label}</span>
      <Choice
        label={label}
        value={value}
        onChange={onChange}
        options={all.map((id) => [id, <FaceName id={id} size={24} />] as const)}
        end={
          manage ? (
            <Menu.Item
              className="menu-item accent"
              onSelect={() => show({ kind: 'member', onSave: (m) => onChange(m.id) })}
            >
              <Plus size={16} />
              {tr('新成员', 'New member')}
            </Menu.Item>
          ) : null
        }
      >
        {value ? (
          <FaceName id={value} size={25} />
        ) : (
          <span className="muted">{tr('请选择', 'Choose')}</span>
        )}
      </Choice>
    </div>
  )
}
