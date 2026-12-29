import { useState } from 'react'
import { CalendarDays, ChevronDown, X, Search } from 'lucide-react'
import * as Popover from '@radix-ui/react-popover'
import { useApp } from '../context'
import { currentMonth, monthOffset, monthRange, monthLabel, prettyDate, today } from '../ledger'
import { isLedgerDate, type DateRange } from '../calc'
import { IconButton, InlineError } from './ui'

export function RangePicker({
  range,
  onChange,
}: {
  range: DateRange
  onChange: (v: DateRange) => void
}) {
  const { tr, lang } = useApp()
  const [draft, setDraft] = useState(range)
  const [open, setOpen] = useState(false)
  const month = currentMonth()
  const year = today().slice(0, 4)
  const options: [string, DateRange][] = [
    [tr('全部时间', 'All time'), {}],
    [tr('本月', 'This month'), monthRange(month)],
    [tr('上月', 'Last month'), monthRange(monthOffset(month, -1))],
    [tr('今年', 'This year'), { from: year + '-01-01', to: year + '-12-31' }],
  ]
  const match = options.find(([, o]) => o.from === range.from && o.to === range.to)
  const { from, to } = range
  const fullMonth = from && from.endsWith('-01') && monthRange(from.slice(0, 7)).to === to
  const text =
    match?.[0] ||
    (fullMonth
      ? monthLabel(from!.slice(0, 7), lang)
      : [from ? prettyDate(from, lang, true) : '…', to ? prettyDate(to, lang, true) : '…'].join(' – '))
  const save = (next: DateRange) => {
    onChange(next)
    setOpen(false)
  }
  const invalidDate =
    (!!draft.from && !isLedgerDate(draft.from)) || (!!draft.to && !isLedgerDate(draft.to))
  const invalid = invalidDate || !!(draft.from && draft.to && draft.from > draft.to)
  return (
    <Popover.Root
      open={open}
      onOpenChange={(v) => {
        setOpen(v)
        setDraft({ from, to })
      }}
    >
      <Popover.Trigger
        className="choice range-button"
        aria-label={tr('选择时间', 'Date range') + ' · ' + text}
      >
        <CalendarDays />
        <span>{text}</span>
        <ChevronDown />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          className="menu range-pop"
          aria-label={tr('选择时间', 'Date range')}
          collisionPadding={12}
          sideOffset={8}
        >
          <div className="range-choices">
            {options.map(([key, value]) => (
              <button key={key} aria-pressed={match?.[0] === key} onClick={() => save(value)}>
                {key}
              </button>
            ))}
          </div>
          <label className="field">
            <span>{tr('开始日期', 'From')}</span>
            <input
              type="date"
              min="0001-01-01"
              max="9999-12-31"
              value={draft.from || ''}
              onChange={(e) => setDraft({ ...draft, from: e.target.value || undefined })}
            />
          </label>
          <label className="field">
            <span>{tr('结束日期', 'Through')}</span>
            <input
              type="date"
              min="0001-01-01"
              max="9999-12-31"
              value={draft.to || ''}
              onChange={(e) => setDraft({ ...draft, to: e.target.value || undefined })}
            />
          </label>
          {invalid ? (
            <InlineError
              error={
                invalidDate
                  ? tr('日期无效', 'Invalid date')
                  : tr('结束日期不能早于开始日期', 'The end date must not precede the start.')
              }
            />
          ) : null}
          <button type="button" className="btn primary" disabled={invalid} onClick={() => save(draft)}>
            {tr('应用日期', 'Apply dates')}
          </button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
export function SearchInput({
  value,
  onChange,
  autoFocus = false,
}: {
  value: string
  onChange: (v: string) => void
  autoFocus?: boolean
}) {
  const { tr } = useApp()
  return (
    <div className="search-input">
      <Search size={18} />
      <input
        type="search"
        aria-label={tr('搜索账目', 'Search entries')}
        placeholder={tr('搜索店名、成员、备注或金额', 'Search places, names, notes or amounts')}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        ref={(el) => {
          if (el && autoFocus && document.activeElement !== el && el.matches(':not(:focus)'))
            queueMicrotask(() => {
              if (document.activeElement?.classList.contains('sheet')) el.focus()
            })
        }}
      />
      {value ? (
        <IconButton label={tr('清空搜索', 'Clear search')} onClick={() => onChange('')}>
          <X size={15} />
        </IconButton>
      ) : null}
    </div>
  )
}
