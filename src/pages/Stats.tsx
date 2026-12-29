import { useMemo, useState } from 'react'
import { Banknote, ChartColumn, ChevronRight, Receipt, UsersRound } from 'lucide-react'
import { stats, type DateRange, type Summary } from '../calc'
import { useApp } from '../context'
import { amtIn, converted, currentMonth, inRange, startMonth } from '../ledger'
import {
  Empty,
  FaceName,
  Food,
  ModePicker,
  Money,
  MoneyList,
  PageHead,
  PanelHead,
  Segmented,
} from '../components/ui'
import { RangePicker } from '../components/Range'
import { Trend } from '../components/Trend'
import type { Mode } from '../types'

const fills = [
  'var(--chart)',
  '#ffbf53',
  '#66bd9b',
  '#6a9deb',
  '#ad93de',
  '#ed87a3',
  '#65bbc9',
  '#929797',
]
function Breakdown({
  range,
  mode,
  methods,
}: {
  range: DateRange
  mode: Mode
  methods: Record<string, Summary>
}) {
  const { tr, go, t, d, masked } = useApp()
  const [group, changeGroup] = useState<'method' | 'meal'>('method')
  const cur = mode === 'split' ? 'JPY' : mode
  const meals = useMemo(() => {
    const groups = new Map<string, typeof d.bills>()
    for (const bill of d.bills) {
      if (bill.kind === 'carry' || !inRange(bill.date, range)) continue
      const key = bill.meal || '消费'
      const list = groups.get(key) || []
      list.push(bill)
      groups.set(key, list)
    }
    return Object.fromEntries([...groups].map(([key, bills]) => [key, stats({ ...d, bills }).total]))
  }, [range, d])
  const data = Object.entries(group === 'method' ? methods : meals)
    .map(([key, summary]) => ({ key, summary, value: converted(summary.amt, cur) }))
    .sort((a, b) => b.value - a.value)
  const total = data.reduce((sum, row) => sum + row.value, 0)
  const count = data.reduce((sum, row) => sum + row.summary.count, 0)
  const [hover, setHover] = useState<string>()
  const active = data.find((row) => row.key === hover)
  let current = 0
  return (
    <section className="panel breakdown">
      <PanelHead title={tr('消费分布', 'Breakdown')}>
        <Segmented
          label={tr('分组方式', 'Group by')}
          value={group}
          onChange={changeGroup}
          options={[
            ['method', tr('支付方式', 'Method')],
            ['meal', tr('餐别', 'Meal')],
          ]}
        />
      </PanelHead>
      <div className="donut-content" onMouseLeave={() => setHover(undefined)}>
        <div className="donut">
          <svg viewBox="0 0 120 120" aria-hidden>
            {data.map(({ key, value }, i) => {
              const start = current
              current += total ? (value / total) * 100 : 0
              const len = Math.max(0.15, current - start - (data.length === 1 ? 0 : 0.55))
              return (
                <circle
                  className="donut-arc"
                  key={key}
                  cx="60"
                  cy="60"
                  r="49"
                  pathLength="100"
                  stroke={fills[i % fills.length]}
                  strokeWidth={active?.key === key ? 17 : 14}
                  fill="none"
                  strokeDasharray={len + ' ' + (100 - len)}
                  strokeDashoffset={-start}
                  opacity={active && active.key !== key ? 0.38 : 1}
                  onMouseEnter={() => setHover(key)}
                  onMouseLeave={() => setHover(undefined)}
                />
              )
            })}
          </svg>
          <div>
            <strong>{active ? ((active.value / total) * 100).toFixed(1) + '%' : count}</strong>
            <small>{active ? t(active.key) : tr('消费笔数', 'Expenses')}</small>
          </div>
        </div>
        <div className="legend">
          {data.map(({ key, value }, i) => (
            <button
              key={key}
              onFocus={() => setHover(key)}
              onBlur={() => setHover(undefined)}
              onMouseEnter={() => setHover(key)}
              onClick={() =>
                go('bills', { ...range, ...(group === 'method' ? { method: key } : { category: key }) })
              }
            >
              <i style={{ backgroundColor: fills[i % fills.length] }} />
              <span>{t(key)}</span>
              <b>{masked ? '—' : ((value / total) * 100).toFixed(1) + '%'}</b>
            </button>
          ))}
        </div>
      </div>
      <small className="hint">
        {tr('按金额占比，统一折合', 'By amount converted to ')} {cur}
      </small>
    </section>
  )
}
function PerPerson({
  data,
  range,
  mode,
}: {
  data: ReturnType<typeof stats>
  range: DateRange
  mode: Mode
}) {
  const { tr, d, go } = useApp()
  const cur = mode === 'split' ? 'JPY' : mode
  const [metric, changeMetric] = useState<'used' | 'paid'>('used')
  const people = d.members
    .filter((person) => data.per[person.id])
    .map((person) => ({ person, ...data.per[person.id] }))
  people.sort((a, b) => converted(b[metric], cur) - converted(a[metric], cur))
  const max = Math.max(
    ...people.flatMap((row) => [converted(row.paid, cur), converted(row.used, cur)]),
    1,
  )
  return (
    <section className="panel person-stats">
      <PanelHead title={tr('成员支出', 'By person')}>
        <Segmented
          label={tr('成员排序', 'Order members by')}
          value={metric}
          onChange={changeMetric}
          options={[
            ['used', tr('按分摊', 'Shared')],
            ['paid', tr('按付款', 'Paid')],
          ]}
        />
      </PanelHead>
      <div className="bar-key">
        <span>
          <i />
          {tr('实际分摊', 'Share')}
        </span>
        <span>
          <i />
          {tr('垫付金额', 'Paid')}
        </span>
        <small>
          {tr('折合 ', 'In ')}
          {cur}
        </small>
      </div>
      {people.map(({ person, paidCount, joinCount, used, paid }) => (
        <div key={person.id} className="person-row">
          <button
            className="person-meta"
            onClick={() => go('bills', { ...range, person: person.id, category: 'expense' })}
          >
            <FaceName id={person.id} size={34} />
            <small>
              {tr(
                '参与 ' + joinCount + ' 次 · 付款 ' + paidCount + ' 次',
                joinCount + ' shared · ' + paidCount + ' paid',
              )}
            </small>
          </button>
          <div className="bars">
            {(
              [
                ['shared', used],
                ['paid', paid],
              ] as const
            ).map(([type, amt]) => (
              <button
                key={type}
                type="button"
                title={type === 'paid' ? tr('查看付款', 'View payments') : tr('查看分摊', 'View shares')}
                onClick={() =>
                  go('bills', { ...range, person: person.id, role: type, category: 'expense' })
                }
              >
                <div className="track">
                  <i style={{ width: (converted(amt, cur) / max) * 100 + '%' }} />
                </div>
                <MoneyList values={amtIn(amt, mode)} empty={'0'} />
              </button>
            ))}
          </div>
        </div>
      ))}
    </section>
  )
}
function Places({
  places,
  range,
  mode,
}: {
  places: Record<string, Summary>
  range: DateRange
  mode: Mode
}) {
  const { tr, d, go } = useApp()
  const [more, toggle] = useState(false)
  const popular = Object.entries(places).sort(
    ([, a], [, b]) => b.count - a.count || converted(b.amt, 'JPY') - converted(a.amt, 'JPY'),
  )
  return (
    <section className="panel places-stats">
      <PanelHead title={tr('常去的店', 'Top places')}>
        {popular.length > 6 ? (
          <button type="button" className="text-btn" onClick={() => toggle(!more)}>
            {more ? tr('收起', 'Less') : tr('全部', 'All') + ' ' + popular.length}
            <ChevronRight />
          </button>
        ) : null}
      </PanelHead>
      {popular.slice(0, more ? undefined : 6).map(([key, { count, amt }]) => (
        <button className="place-stat" key={key} onClick={() => go('bills', { ...range, place: key })}>
          <Food entry={d.bills.find((b) => b.title.trim() === key)} />
          <span className="flex">
            <b className="ellipsis">{key}</b>
            <small>{tr(count + ' 次', count + ' visits')}</small>
          </span>
          <MoneyList values={amtIn(amt, mode)} />
        </button>
      ))}
      {!popular.length ? <Empty title={tr('尚未记录店名', 'No places yet')} /> : null}
    </section>
  )
}

export function Stats() {
  const { d, tr, go, prefs, setPrefs, book } = useApp()
  const [range, setRange] = useState<DateRange>({})
  const summary = stats(d, range)
  const mode = prefs.statsMode
  const cur = mode === 'split' ? 'JPY' : mode
  const participants = Object.values(summary.per).filter((p) => p.joinCount).length
  const { amt, count } = summary.total
  const end = range.to?.slice(0, 7) || startMonth(d)
  return (
    <>
      <PageHead title={tr('消费统计', 'Insights')} subtitle={book}>
        <RangePicker range={range} onChange={setRange} />
      </PageHead>
      <div className="stats-layout">
        <section className="panel summary-stats">
          <div className="summary-tools">
            <span className="hint">
              {tr(
                '仅统计消费，不含期初结转和还款。',
                'Expenses only. Excludes opening balances and payments.',
              )}
            </span>
            <ModePicker mode={mode} onChange={(statsMode) => setPrefs({ statsMode })} />
          </div>
          <div className="metric-grid">
            <button onClick={() => go('bills', { ...range, category: 'expense' })}>
              <span>
                <Banknote />
                {tr('总支出', 'Total spend')}
              </span>
              <MoneyList values={amtIn(amt, mode)} empty="0" />
            </button>
            <div>
              <span>
                <Receipt />
                {tr('消费笔数', 'Entries')}
              </span>
              <b>
                {count} <small>{tr('笔', '')}</small>
              </b>
            </div>
            <div>
              <span>
                <UsersRound />
                {tr('参与人数', 'People')}
              </span>
              <b>
                {participants} <small>{tr('人', '')}</small>
              </b>
            </div>
            <div>
              <span>
                <ChartColumn />
                {tr('笔均消费', 'Avg. per entry')}
              </span>
              <Money value={count ? converted(amt, cur) / count : 0} cur={cur} />
            </div>
          </div>
        </section>
        {count ? (
          <>
            <Trend
              end={end > currentMonth() && startMonth(d) <= currentMonth() ? currentMonth() : end}
              cur={cur}
              wide
              range={range}
              onSelect={(_, filter) => go('bills', { ...filter, category: 'expense' })}
            />
            <Breakdown range={range} mode={mode} methods={summary.methods} />
            <PerPerson data={summary} range={range} mode={mode} />
            <Places places={summary.places} range={range} mode={mode} />
          </>
        ) : (
          <section className="panel no-stats">
            <Empty
              title={tr('这段时间没有消费', 'No expenses in this period')}
              action={
                <button className="btn" onClick={() => setRange({})}>
                  {tr('查看全部', 'All time')}
                </button>
              }
            />
          </section>
        )}
      </div>
    </>
  )
}
