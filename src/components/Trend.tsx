import { useId, useMemo, useRef, useState, useLayoutEffect } from 'react'
import { useApp } from '../context'
import type { Currency } from '../types'
import { number, unit } from '../ledger'
import type { DateRange } from '../calc'
import { monthlyTrend, rangeTrend } from '../trends'
import { Choice, PanelHead } from './ui'

function niceStep(value: number) {
  const power = 10 ** Math.floor(Math.log10(value || 1))
  return ([1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((t) => t * power >= value) || 10) * power
}
function tickLabel(value: number) {
  if (value >= 1000000) return +(value / 1000000).toFixed(1) + 'M'
  if (value >= 1000) return +(value / 1000).toFixed(1) + 'k'
  return +value.toFixed(2)
}
type Point = { x: number; y: number }
function smooth(pts: Point[]) {
  const slope = (i: number) => {
    if (!i || i === pts.length - 1) return 0
    const prev = pts[i].y - pts[i - 1].y,
      next = pts[i + 1].y - pts[i].y
    return prev * next <= 0 ? 0 : (2 * prev * next) / (prev + next)
  }
  return pts
    .map(({ x, y }, i) => {
      if (!i) return 'M' + x + ' ' + y
      const p = pts[i - 1],
        dx = (x - p.x) / 2.5
      return ['C', p.x + dx, p.y + slope(i - 1) / 2.5, x - dx, y - slope(i) / 2.5, x, y].join(' ')
    })
    .join(' ')
}
export function Trend({
  end,
  cur,
  wide = false,
  onSelect,
  range,
}: {
  end: string
  cur: Currency
  wide?: boolean
  onSelect?: (m: string, filter: DateRange) => void
  range?: DateRange
}) {
  const { d, tr, lang, masked, state } = useApp()
  const [span, setSpan] = useState(wide ? '12' : '6')
  const [active, focus] = useState<number>()
  const gradient = useId()
  const box = useRef<HTMLDivElement>(null)
  const [size, resize] = useState({ w: 340, h: 155 })
  useLayoutEffect(() => {
    const target = box.current
    if (!target) return
    const measure = ({ width: w, height: h }: DOMRectReadOnly) => {
      if (w > 0 && h > 0) resize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }))
    }
    measure(target.getBoundingClientRect())
    const observer = new ResizeObserver(([e]) => measure(e.contentRect))
    observer.observe(target)
    return () => observer.disconnect()
  }, [])
  const { selection, periods } = useMemo(() => {
    const selection = range && (range.from || range.to) ? rangeTrend(d, cur, lang, range) : null
    return { selection, periods: selection?.points || monthlyTrend(d, cur, lang, end, Number(span)) }
  }, [d, cur, lang, end, span, range, state.rates])
  const months = periods.map((p) => p.key)
  const amounts = periods.map((p) => p.amount)
  const captions = {
    day: tr('按天', 'Daily'),
    week: tr('每 7 天', 'Weekly'),
    month: tr('按月', 'Monthly'),
    year: tr('按年', 'Yearly'),
  }
  const caption = selection ? captions[selection.unit] : ''
  if (!periods.length) return null
  const n = 3
  const step = niceStep((Math.max(...amounts) || 3000) / n)
  const left = 37,
    right = 16,
    top = 10,
    bottom = 26
  const x = (i: number) =>
    left + (months.length === 1 ? 0.5 : i / (months.length - 1)) * (size.w - left - right)
  const y = (v: number) => size.h - bottom - (v / (step * n)) * (size.h - bottom - top)
  const path = smooth(amounts.map((v, i) => ({ x: x(i), y: y(v) })))
  const gap = (size.w - left - right) / Math.max(1, months.length - 1)
  // Keep the hit zones aligned with the chart during a resize, before the
  // browser delivers its next ResizeObserver notification.
  const relativeX = (pixels: number) => (pixels * 100) / size.w + '%'
  const labelEvery = Math.max(1, Math.ceil((selection ? 43 : 35) / Math.max(gap, 1)))
  const pointer = active !== undefined && months[active] ? active : undefined
  return (
    <section className={'panel trend-panel' + (wide ? ' wide' : '')}>
      <PanelHead
        title={
          <>
            {tr('消费趋势', 'Spending trend')}
            <span className="title-unit">{cur}</span>
          </>
        }
      >
        {selection ? (
          <span className="sub">{caption}</span>
        ) : (
          <Choice
            label={tr('趋势时段', 'Chart period')}
            className="quiet"
            align="end"
            value={span}
            options={(['6', '12'] as const).map((m) => [m, tr('近 ' + m + ' 个月', m + ' months')])}
            onChange={(v) => {
              setSpan(v)
              focus(undefined)
            }}
          />
        )}
      </PanelHead>
      <div
        className="trend-plot"
        ref={box}
        onMouseLeave={() => focus(undefined)}
        onBlur={(ev) => {
          if (!ev.currentTarget.contains(ev.relatedTarget as Node)) focus(undefined)
        }}
      >
        <svg
          width="100%"
          height="100%"
          viewBox={'0 0 ' + size.w + ' ' + size.h}
          preserveAspectRatio="none"
          aria-hidden
        >
          <defs>
            <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
              <stop stopColor="var(--chart)" stopOpacity=".245" />
              <stop offset="1" stopColor="var(--chart)" stopOpacity=".012" />
            </linearGradient>
          </defs>
          {Array.from({ length: n + 1 }, (_, i) => (
            <g key={i}>
              <text x={0} y={y(i * step) + 4}>
                {masked ? '••' : tickLabel(i * step)}
              </text>
              <line
                x1={left}
                x2={size.w - 6}
                y1={y(i * step)}
                y2={y(i * step)}
                stroke="var(--line)"
                strokeDasharray={i ? '4 4' : undefined}
              />
            </g>
          ))}
          {months.map((m, i) =>
            (months.length - 1 - i) % labelEvery === 0 ? (
              <text key={m} x={x(i)} textAnchor="middle" y={size.h - 2}>
                {periods[i].label}
              </text>
            ) : null,
          )}
          {!masked && (
            <>
              <path
                fill={'url(#' + gradient + ')'}
                d={path + ' L' + x(months.length - 1) + ' ' + y(0) + ' H' + x(0) + ' Z'}
              />
              <path
                d={path}
                fill="none"
                stroke="var(--chart)"
                strokeWidth={wide ? 3 : 2.7}
                strokeLinecap="round"
              />
              {pointer !== undefined ? (
                <line
                  x1={x(pointer)}
                  x2={x(pointer)}
                  y1={Math.max(0, y(amounts[pointer]) - 7)}
                  y2={y(0)}
                  stroke="var(--chart)"
                  opacity=".55"
                  strokeDasharray="4 4"
                />
              ) : null}
              {amounts.map((v, i) => (
                <g key={i}>
                  {i === (pointer ?? amounts.length - 1) ? (
                    <circle cx={x(i)} cy={y(v)} r={8.5} fill="var(--chart)" opacity=".18" />
                  ) : null}
                  <circle
                    cx={x(i)}
                    cy={y(v)}
                    r={i === (pointer ?? amounts.length - 1) ? 4.6 : 3.1}
                    fill="var(--surface)"
                    stroke="var(--chart)"
                    strokeWidth="2.2"
                  />
                </g>
              ))}
            </>
          )}
        </svg>
        {masked ? (
          <div className="chart-hidden">{tr('金额已隐藏', 'Amounts hidden')}</div>
        ) : (
          months.map((m, i) => (
            <button
              key={m}
              type="button"
              className="point-target"
              aria-label={periods[i].title + ' · ' + number(amounts[i], cur) + ' ' + unit(cur, lang)}
              style={{
                left: relativeX(x(i)),
                width: relativeX(Math.min(Math.max(1, gap), 2 * x(i), 2 * (size.w - x(i)))),
              }}
              onMouseEnter={() => focus(i)}
              onFocus={() => focus(i)}
              onClick={() => {
                focus(i)
                onSelect?.(m, periods[i].filter)
              }}
            />
          ))
        )}
        {!masked && pointer !== undefined ? (
          <div
            role="tooltip"
            className="plot-tip"
            style={{
              left: relativeX(Math.max(70, Math.min(size.w - 70, x(pointer)))),
              top: y(amounts[pointer]) < 50 ? y(amounts[pointer]) + 14 : y(amounts[pointer]) - 48,
            }}
          >
            {periods[pointer].label} · {number(amounts[pointer], cur)} {unit(cur, lang)}
          </div>
        ) : null}
      </div>
    </section>
  )
}
