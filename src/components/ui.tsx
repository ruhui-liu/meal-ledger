import {
  useState,
  useRef,
  useEffect,
  type CSSProperties,
  type ReactNode,
  type ComponentProps,
} from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import * as Menu from '@radix-ui/react-dropdown-menu'
import * as Popover from '@radix-ui/react-popover'
import {
  ArrowRight,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Plus,
  X,
  LoaderCircle,
  BookMarked,
  ArrowRightLeft,
  ImageOff,
} from 'lucide-react'
import { useApp, type Confirm } from '../context'
import { together } from '../together/contract'
import { useSheetNavigation } from '../sheetNavigation'
import { isZero, type Amounts } from '../calc'
import {
  currencies,
  currentMonth,
  isBill,
  monthLabel,
  monthOffset,
  number,
  pad,
  unit,
  type Transaction,
} from '../ledger'
import * as Store from '../store'
import type { Currency, Member, Mode } from '../types'

export function IconButton({
  label,
  className = '',
  ...props
}: ComponentProps<'button'> & { label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={'icon-btn ' + className}
      {...props}
    />
  )
}
export function AddButton({ className = '' }: { className?: string }) {
  const { show, tr } = useApp()
  return (
    <button
      type="button"
      className={'btn primary add-btn ' + className}
      onClick={() => show({ kind: 'editor' })}
    >
      <Plus size={20} strokeWidth={2.5} />
      {tr('记一笔', 'Add entry')}
    </button>
  )
}
export function Spinner({ size = 18 }: { size?: number }) {
  return <LoaderCircle className="spin" size={size} aria-hidden />
}
export function InlineError({ error }: { error?: string }) {
  return error ? (
    <div role="alert" className="notice error">
      <CircleAlert size={17} />
      <span>{error}</span>
    </div>
  ) : null
}
export function Empty({
  title,
  children,
  action,
}: {
  title: string
  children?: ReactNode
  action?: ReactNode
}) {
  return (
    <div className="empty">
      <img src="./icons/mark.svg" width="54" height="54" alt="" />
      <strong>{title}</strong>
      {children ? <p>{children}</p> : null}
      {action}
    </div>
  )
}
export function Money({
  value,
  cur,
  sign = false,
  cls = '',
  prefix,
  code = false,
}: {
  value: number
  cur: Currency
  sign?: boolean
  cls?: string
  prefix?: ReactNode
  code?: boolean
}) {
  const { lang, masked } = useApp()
  const s = isZero(value, cur) ? '' : value < 0 ? '−' : sign ? '+' : ''
  return (
    <span className={'money ' + cls}>
      {prefix}
      {masked ? '••••' : s + number(value, cur)}
      <span className="unit">{code ? cur : unit(cur, lang)}</span>
    </span>
  )
}
export function MoneyList({
  values,
  sign = false,
  color = false,
  empty = '—',
}: {
  values: Amounts
  sign?: boolean
  color?: boolean
  empty?: ReactNode
}) {
  const keys = currencies.filter((cur) => !isZero(values[cur] || 0, cur))
  return keys.length ? (
    <span className="money-list">
      {keys.map((cur) => (
        <Money
          key={cur}
          cur={cur}
          value={values[cur]!}
          sign={sign}
          cls={color ? (values[cur]! > 0 ? 'pos' : 'neg') : ''}
        />
      ))}
    </span>
  ) : (
    <>{empty}</>
  )
}
export function Avatar({ id, m, size = 32 }: { id?: string; m?: Member; size?: number }) {
  const { member } = useApp()
  const person = m || member(id || '')
  const [failed, setFailed] = useState('')
  const src = person.avatar
  const style = { '--size': size + 'px', '--a-color': person.color || '#6e767b' } as CSSProperties
  return (
    <span className="avatar" aria-hidden="true" title={person.name} style={style}>
      {src && failed !== src ? (
        <img alt="" src={src} onError={() => setFailed(src)} />
      ) : (
        (person.short || person.name).slice(0, 3)
      )}
    </span>
  )
}
export function FaceName({ id, size = 30 }: { id: string; size?: number }) {
  const { member } = useApp()
  return (
    <span className="face-name">
      <Avatar id={id} size={size} />
      <span>{member(id).name}</span>
    </span>
  )
}
export function Faces({ ids, max = 4, size = 28 }: { ids: string[]; max?: number; size?: number }) {
  const { member } = useApp()
  const names = ids.map((id) => member(id).name).join('、')
  return (
    <span
      className="faces"
      title={names}
      aria-label={names}
      style={{ '--size': size + 'px' } as CSSProperties}
    >
      {ids.slice(0, max).map((id) => (
        <Avatar key={id} id={id} size={size} />
      ))}
      {ids.length > max ? <span className="avatar count">+{ids.length - max}</span> : null}
    </span>
  )
}

function illustration(r: Transaction) {
  if (!isBill(r)) return -2
  if (r.kind === 'carry') return -1
  const s = r.title
  if (/电影|爆米花|影院|cinema|movie/i.test(s)) return 3
  if (/串|烧肉|烤|牛角|鳥|鸟贵/.test(s)) return 5
  if (/面|麵|一风堂|三商|用心棒|拉麺|ramen/i.test(s)) return 1
  if (/寿司|鮨|sushi/i.test(s)) return 7
  if (/火|锅|烫|煲|鍋|momo|mo-mo/i.test(s)) return 4
  if (/星巴克|咖啡|cafe|coffee|茶|スタバ/i.test(s)) return 8
  if (/麦当|burger|汉堡|薯条|肯德基|麦记/i.test(s)) return 9
  if (/饺|餃/.test(s)) return 10
  if (/酒|beer|bar|居酒屋/i.test(s)) return 11
  if (/claude|team|订阅|软件|电脑|会员|chatgpt/i.test(s)) return 13
  if (/包子|小笼|点心|小籠|包店/.test(s)) return 14
  if (/蛋糕|甜|c[aä]ke|冰淇淋/i.test(s)) return 15
  if (r.meal === '早餐') return 6
  return r.meal === '午餐' ? 0 : r.meal === '晚餐' ? 2 : r.meal === '夜宵' ? 14 : 12
}
export function Food({ entry, index }: { entry?: Transaction; index?: number }) {
  const n = entry ? illustration(entry) : (index ?? 12)
  const x = [0, 100 / 3, 200 / 3, 100][n % 4],
    y = [0, 100 / 3, 200 / 3, 100][Math.floor(n / 4)]
  return (
    <span aria-hidden className={'food dish-' + n}>
      {n < 0 ? (
        n === -1 ? (
          <BookMarked size={21} />
        ) : (
          <ArrowRightLeft size={22} />
        )
      ) : (
        <span style={{ backgroundPosition: x + '% ' + y + '%' }} />
      )}
    </span>
  )
}
export function MediaImage({
  src,
  alt,
  className = '',
}: {
  src: string
  alt: string
  className?: string
}) {
  if (together && !src.startsWith('data:'))
    return <PrivateMedia key={src} src={src} alt={alt} className={className} />
  return <StandardMedia src={src} alt={alt} className={className} />
}

interface MediaProps {
  src: string
  alt: string
  className: string
}
function PrivateMedia({ src, alt, className }: MediaProps) {
  const { tr } = useApp()
  const [data, setData] = useState<string>()
  useEffect(() => {
    let alive = true
    Store.loadMedia(src).then(
      (url) => {
        if (alive) setData(url)
      },
      () => {
        if (alive) setData('')
      },
    )
    return () => {
      alive = false
    }
  }, [src])
  if (data === undefined)
    return (
      <span className="broken" role="status">
        <Spinner />
      </span>
    )
  if (!data)
    return (
      <span className="broken" role="img" aria-label={tr('图片无法加载', 'Image unavailable')}>
        <ImageOff size={24} />
      </span>
    )
  return <img src={data} alt={alt} className={className} onError={() => setData('')} />
}
function StandardMedia({ src, alt, className }: MediaProps) {
  const [fallback, setFallback] = useState<string>()
  const [broken, setBroken] = useState(false)
  const { tr } = useApp()
  useEffect(() => {
    setFallback(undefined)
    setBroken(false)
  }, [src])
  const url = Store.mediaUrl(src)
  if (broken || !url)
    return (
      <span className="broken" role="img" aria-label={tr('图片无法加载', 'Image unavailable')}>
        <ImageOff size={24} />
      </span>
    )
  return (
    <img
      src={fallback || url}
      alt={alt}
      className={className}
      referrerPolicy="no-referrer"
      onError={async () => {
        if (fallback) return setBroken(true)
        try {
          const data = await Store.loadMedia(src)
          if (data && data !== url) setFallback(data)
          else setBroken(true)
        } catch {
          setBroken(true)
        }
      }}
    />
  )
}

type Option<T> = readonly [T, ReactNode]
type Options<T> = {
  options: readonly Option<T>[]
  value: T
  onChange: (v: T) => void
  label: string
  className?: string
}
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
  className = '',
}: Options<T>) {
  return (
    <span className={'segmented ' + className} role="group" aria-label={label}>
      {options.map(([id, node]) => (
        <button type="button" aria-pressed={value === id} onClick={() => onChange(id)} key={id}>
          {node}
        </button>
      ))}
    </span>
  )
}
export function Choice<T extends string>({
  options,
  value,
  onChange,
  label,
  className = '',
  children,
  align = 'start',
  end,
}: Options<T> & { children?: ReactNode; align?: 'start' | 'end' | 'center'; end?: ReactNode }) {
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger type="button" className={'choice ' + className}>
        <span className="sr-only">{label} · </span>
        {children || options.find(([key]) => key === value)?.[1] || label}
        <ChevronDown size={16} />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          className="menu"
          align={align}
          sideOffset={7}
          collisionPadding={12}
          aria-label={label}
        >
          {options.map(([id, item]) => (
            <Menu.Item
              key={id}
              className="menu-item"
              data-selected={id === value}
              onSelect={() => onChange(id)}
            >
              {item}
              {id === value ? <Check size={16} /> : null}
            </Menu.Item>
          ))}
          {end ? (
            <>
              <Menu.Separator className="rule" />
              {end}
            </>
          ) : null}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  )
}
export function ModePicker({
  mode,
  onChange,
  split = true,
}: {
  mode: Mode
  onChange: (mode: Mode) => void
  split?: boolean
}) {
  const { tr } = useApp()
  const options: Option<Mode>[] = [
    ['JPY', tr('日元', 'JPY')],
    ['CNY', tr('人民币', 'CNY')],
  ]
  if (split) options.unshift(['split', tr('分币种', 'Separate')])
  return (
    <Segmented<Mode>
      label={tr('显示币种', 'Display currency')}
      value={mode}
      options={options}
      onChange={onChange}
    />
  )
}

export function MonthPicker({ month, onChange }: { month: string; onChange: (v: string) => void }) {
  const { tr, lang, d } = useApp()
  const [open, setOpen] = useState(false)
  const [year, setYear] = useState(+month.slice(0, 4))
  const filled = new Set([...d.bills, ...d.payments].map((b) => b.date.slice(0, 7)))
  const pick = (value: string) => {
    onChange(value)
    setOpen(false)
  }
  return (
    <div className="month-picker">
      <IconButton label={tr('上个月', 'Previous month')} onClick={() => pick(monthOffset(month, -1))}>
        <ChevronLeft size={17} />
      </IconButton>
      <Popover.Root
        open={open}
        onOpenChange={(v) => {
          setYear(+month.slice(0, 4))
          setOpen(v)
        }}
      >
        <Popover.Trigger className="month-current">
          <span className="sr-only">{tr('选择月份', 'Choose month')} · </span>
          <CalendarDays size={17} />
          {monthLabel(month, lang)}
          <ChevronDown className="phone" size={15} />
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            aria-label={tr('选择月份', 'Choose month')}
            className="month-pop menu"
            align="end"
            sideOffset={10}
            collisionPadding={12}
          >
            <div className="row spread">
              <IconButton
                label={tr('上一年', 'Previous year')}
                disabled={year <= 1}
                onClick={() => setYear((y) => y - 1)}
              >
                <ChevronLeft />
              </IconButton>
              <strong>{year}</strong>
              <IconButton
                label={tr('下一年', 'Next year')}
                disabled={year >= 9999}
                onClick={() => setYear((y) => y + 1)}
              >
                <ChevronRight />
              </IconButton>
            </div>
            <div className="months">
              {Array.from({ length: 12 }, (_, i) => {
                const value = String(year).padStart(4, '0') + '-' + pad(i + 1)
                return (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={value === month}
                    data-filled={filled.has(value)}
                    onClick={() => pick(value)}
                  >
                    {monthLabel(value, lang, false)}
                  </button>
                )
              })}
            </div>
            <button type="button" className="text-btn" onClick={() => pick(currentMonth())}>
              {tr('回到本月', 'This month')}
            </button>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      <IconButton label={tr('下个月', 'Next month')} onClick={() => pick(monthOffset(month, 1))}>
        <ChevronRight size={17} />
      </IconButton>
    </div>
  )
}

export function Sheet({
  title,
  children,
  footer,
  small = false,
  className = '',
  onClose,
  busy = false,
  lock = false,
  transfer,
}: {
  title: ReactNode
  children: ReactNode
  footer?: ReactNode
  small?: boolean
  className?: string
  onClose?: () => void
  busy?: boolean
  lock?: boolean
  transfer?: Pick<ComponentProps<'div'>, 'onPaste' | 'onDragOver' | 'onDragLeave' | 'onDrop'>
}) {
  const { tr, back } = useApp()
  const close = onClose || back
  useSheetNavigation(() => {
    if (!busy) close()
  })
  const card = useRef<HTMLDivElement>(null)
  return (
    <Dialog.Root
      open
      onOpenChange={(v) => {
        if (!v && !busy) close()
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content
          {...transfer}
          ref={card}
          aria-describedby={undefined}
          className={'sheet ' + (small ? 'small ' : '') + className}
          onOpenAutoFocus={(ev) => {
            ev.preventDefault()
            card.current?.focus()
          }}
          onInteractOutside={(ev) => {
            if (busy || lock || (ev.target instanceof Element && ev.target.closest('.menu')))
              ev.preventDefault()
          }}
        >
          <header className="sheet-head">
            <Dialog.Title>{title}</Dialog.Title>
            <IconButton label={tr('关闭', 'Close')} disabled={busy} onClick={close}>
              <X size={20} />
            </IconButton>
          </header>
          <div className="sheet-body">{children}</div>
          {footer ? <footer className="sheet-foot">{footer}</footer> : null}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
export function ConfirmDialog({
  request,
  resolve,
}: {
  request: Confirm
  resolve: (confirm: boolean) => void
}) {
  const { tr } = useApp()
  return (
    <Sheet
      title={request.title}
      small
      onClose={() => resolve(false)}
      className="confirm"
      footer={
        <>
          <button className="btn" onClick={() => resolve(false)}>
            {tr('取消', 'Cancel')}
          </button>
          <button
            className={'btn ' + (request.danger ? 'danger' : 'primary')}
            onClick={() => resolve(true)}
          >
            {request.confirm}
          </button>
        </>
      }
    >
      <div className="confirm-body">{request.body}</div>
    </Sheet>
  )
}
export function PanelHead({
  title,
  action,
  children,
  onClick,
}: {
  title: ReactNode
  action?: string
  children?: ReactNode
  onClick?: () => void
}) {
  return (
    <div className="panel-head">
      <h2>{title}</h2>
      {action ? (
        <button className="text-btn see-all" onClick={onClick}>
          {action}
          <ArrowRight size={16} />
        </button>
      ) : (
        children
      )}
    </div>
  )
}
export function PageHead({
  title,
  subtitle,
  children,
}: {
  title: ReactNode
  subtitle?: ReactNode
  children?: ReactNode
}) {
  return (
    <div className="page-head">
      <div className="head-title">
        <h1>{title}</h1>
        {subtitle ? <span className="head-sub">{subtitle}</span> : null}
      </div>
      <div className="head-controls">{children}</div>
    </div>
  )
}
