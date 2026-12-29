import { memo, useMemo, useState, useEffect, useRef } from 'react'
import { FileDown, ListFilter, RotateCcw, ArrowUpDown, ChevronDown, ChevronRight } from 'lucide-react'
import { useApp } from '../context'
import { canManageLedger } from '../editor/SharedAccess'
import {
  allEntries,
  isBill,
  matches,
  meals,
  monthLabel,
  type Transaction,
  type Filters,
} from '../ledger'
import type { Amounts } from '../calc'
import { AddButton, Choice, Empty, FaceName, MoneyList, PageHead, Sheet } from '../components/ui'
import { EntryRow } from '../components/Rows'
import { RangePicker, SearchInput } from '../components/Range'

export function SearchDialog() {
  const { tr, d, lang, go } = useApp()
  const [q, setQ] = useState('')
  const entries = useMemo(() => allEntries(d), [d])
  const results = entries.filter((r) => matches(r, d, lang, { q }))
  return (
    <Sheet
      title={tr('搜索账目', 'Search entries')}
      className="search-sheet"
      footer={
        <button className="text-btn" onClick={() => go('bills', { q })}>
          {tr('查看全部 ' + results.length + ' 条', 'View all ' + results.length + ' entries')}
          <ChevronRight />
        </button>
      }
    >
      <SearchInput autoFocus value={q} onChange={setQ} />
      <h3 className="search-sub">{q ? tr('搜索结果', 'Results') : tr('最近账目', 'Recent entries')}</h3>
      {results.slice(0, 6).map((r) => (
        <EntryRow compact key={r.id} entry={r} />
      ))}
      {!results.length ? (
        <Empty title={tr('没有匹配的账目', 'No matching entries')}>
          {tr('试试别的店名或金额。', 'Try another place or amount.')}
        </Empty>
      ) : null}
    </Sheet>
  )
}

// Keep the initial DOM close to one viewport on a phone or laptop. Filters,
// counts and month totals still operate on the whole matching ledger.
const batch = 16
const RecordRow = memo(EntryRow)

export function Records({ initial }: { initial: Filters }) {
  const { d, book, lang, t, tr, show } = useApp()
  const [filter, set] = useState(initial)
  const [advanced, expand] = useState(!!(initial.method || initial.role || initial.currency))
  const [reverse, order] = useState(false)
  const [limit, more] = useState(batch)
  const sentinel = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    set(initial)
    expand(!!(initial.method || initial.role || initial.currency))
    more(batch)
  }, [initial])
  const patch = (partial: Filters) => {
    set({ ...filter, ...partial })
    more(batch)
  }
  const entries = useMemo(() => allEntries(d), [d])
  const { results, groups } = useMemo(() => {
    const results = entries.filter((r) => matches(r, d, lang, filter))
    if (reverse) results.reverse()
    const groups = new Map<string, { rows: Transaction[]; total: Amounts }>()
    for (const r of results) {
      const m = r.date.slice(0, 7)
      const g = groups.get(m) ?? { rows: [], total: {} as Amounts }
      g.rows.push(r)
      if (isBill(r) && r.kind === 'meal') g.total[r.currency] = (g.total[r.currency] || 0) + r.amount
      groups.set(m, g)
    }
    return { results, groups }
  }, [entries, d, lang, filter, reverse])
  useEffect(() => {
    const node = sentinel.current
    if (!node || typeof IntersectionObserver === 'undefined') return
    let live = true
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!live || !entry?.isIntersecting) return
        observer.disconnect()
        more(limit + batch)
      },
      { rootMargin: '0px 0px 320px' },
    )
    observer.observe(node)
    return () => {
      live = false
      observer.disconnect()
    }
  }, [limit, results.length, filter])
  const anyFilter = Object.values(filter).some(Boolean)
  const methods = Array.from(new Set([...d.methods, ...d.bills.map((b) => b.method || '未记录')]))
  const types = [...meals, '还款', '期初结转']
  let count = 0
  return (
    <>
      <PageHead title={tr('全部账目', 'Entries')} subtitle={book}>
        {canManageLedger() && (
          <button className="btn export-btn" onClick={() => show({ kind: 'backup' })}>
            <FileDown />
            {tr('导出', 'Export')}
          </button>
        )}
        <AddButton />
      </PageHead>
      <div className="panel filters">
        <div className="filter-main">
          <SearchInput value={filter.q || ''} onChange={(q) => patch({ q })} />
          <Choice
            label={tr('按成员筛选', 'Filter by person')}
            value={filter.person || ''}
            options={[
              ['', tr('全部成员', 'Everyone')],
              ...d.members.map((m) => [m.id, <FaceName id={m.id} size={25} />] as const),
            ]}
            onChange={(v) => {
              patch({ person: v, role: undefined })
              if (v) expand(true)
            }}
          />
          <Choice
            label={tr('按类型筛选', 'Filter by type')}
            value={filter.category || ''}
            options={[
              ['', tr('全部类型', 'All types')],
              ['expense', tr('所有消费', 'Expenses')],
              ...types.map((n) => [n, t(n)] as const),
            ]}
            onChange={(v) => patch({ category: v, method: undefined, place: undefined })}
          />
          <RangePicker range={filter} onChange={({ from, to }) => patch({ from, to })} />
          <button
            className="btn advanced-btn"
            aria-pressed={advanced}
            onClick={() => expand((v) => !v)}
            aria-label={tr('更多筛选', 'More filters')}
          >
            <ListFilter />
            <span>{tr('筛选', 'Filters')}</span>
          </button>
        </div>
        {advanced ? (
          <div className="advanced-options">
            {filter.person ? (
              <Choice
                label={tr('成员角色', 'Role')}
                value={filter.role || 'involved'}
                onChange={(role) => patch({ role })}
                options={[
                  ['involved', tr('与其相关', 'Involved')],
                  ['paid', tr('由其付款', 'Paid by')],
                  ['shared', tr('参与分摊或收款', 'Shared or received')],
                ]}
              />
            ) : null}
            <Choice
              label={tr('按支付方式筛选', 'Expense method')}
              value={filter.method || ''}
              options={[
                ['', tr('消费支付方式', 'Expense method')],
                ...methods.map((m) => [m, t(m)] as const),
              ]}
              onChange={(v) => patch({ method: v, category: v ? 'expense' : filter.category })}
            />
            <Choice
              label={tr('按币种筛选', 'Filter by currency')}
              value={filter.currency || ''}
              options={[
                ['', tr('全部币种', 'All currencies')],
                ['JPY', 'JPY'],
                ['CNY', 'CNY'],
              ]}
              onChange={(v) => patch({ currency: v || undefined })}
            />
            <button type="button" className="btn sm" onClick={() => order(!reverse)}>
              <ArrowUpDown />
              {reverse ? tr('最早优先', 'Oldest first') : tr('最新优先', 'Newest first')}
            </button>
          </div>
        ) : null}
        <div className="filter-result">
          <span aria-live="polite">
            {tr('共 ' + results.length + ' 条记录', results.length + ' entries')}
            {filter.place ? ' · ' + filter.place : ''}
          </span>
          {anyFilter ? (
            <button
              className="text-btn"
              onClick={() => {
                set({})
                more(batch)
                order(false)
                expand(false)
              }}
            >
              <RotateCcw size={13} />
              {tr('重置筛选', 'Reset')}
            </button>
          ) : null}
        </div>
      </div>
      <div className="record-months">
        {[...groups].map(([month, group]) => {
          const visible = group.rows.slice(0, Math.max(0, limit - count))
          count += group.rows.length
          if (!visible.length) return null
          return (
            <section key={month} className="panel month-panel">
              <div className="month-caption">
                <h2>
                  {monthLabel(month, lang)}
                  <span className="counter">{group.rows.length}</span>
                </h2>
                {Object.keys(group.total).length ? (
                  <div className="month-expenses">
                    <span className="sub">{tr('消费', 'Spent')}</span>
                    <MoneyList values={group.total} />
                  </div>
                ) : null}
              </div>
              {visible.map((r) => (
                <RecordRow key={r.id} entry={r} />
              ))}
            </section>
          )
        })}
        {results.length > limit ? (
          <button ref={sentinel} className="btn load-more" onClick={() => more(limit + batch)}>
            {tr('加载更多', 'Show more')}
            <ChevronDown />
          </button>
        ) : null}
        {!results.length ? (
          <section className="panel">
            <Empty
              title={
                anyFilter
                  ? tr('没有符合条件的账目', 'No matching entries')
                  : tr('还没有账目', 'No entries yet')
              }
              action={
                anyFilter ? (
                  <button className="btn" onClick={() => set({})}>
                    {tr('清除筛选', 'Clear filters')}
                  </button>
                ) : (
                  <AddButton />
                )
              }
            />
          </section>
        ) : null}
      </div>
    </>
  )
}
