import { useEffect, useRef, useState } from 'react'
import {
  Check,
  Crop,
  Expand,
  FileCheck2,
  LockKeyhole,
  RefreshCcw,
  RotateCw,
  Undo2,
  ScanLine,
  X,
} from 'lucide-react'
import { useApp } from '../context'
import { IconButton, InlineError, Segmented, Sheet, Spinner } from '../components/ui'
import { recognizeReceipt, type ReceiptResult } from '../media'
import { mealFor, number, today, unit, errorText } from '../ledger'
import { isLedgerDate, parseNum, roundCur } from '../calc'
import { loadMedia } from '../store'
import { together } from '../together/contract'
import type { Currency } from '../types'
import type { Patch } from './form'
import { ReceiptStrip } from './ReceiptStrip'

export type ScanSource = { ref: string; original?: File; existing?: boolean; attachOnly?: boolean }
interface ReviewProps {
  source: ScanSource
  currentTitle: string
  onClose: () => void
  onApply: Patch
  canAttach: boolean
}
type Region = { x: number; y: number; w: number; h: number }
const full: Region = { x: 0, y: 0, w: 1, h: 1 }

async function cropData(url: string, rect: Region, spin: boolean) {
  const photo = new Image()
  if (!url.startsWith('data:')) photo.crossOrigin = 'anonymous'
  photo.src = url
  await photo.decode()
  const canvas = document.createElement('canvas')
  const { naturalWidth: w, naturalHeight: h } = photo
  const width = Math.round(w * rect.w),
    height = Math.round(h * rect.h)
  canvas.width = spin ? height : width
  canvas.height = spin ? width : height
  const ctx = canvas.getContext('2d')!
  if (spin) {
    ctx.translate(height, 0)
    ctx.rotate(Math.PI / 2)
  }
  ctx.drawImage(photo, rect.x * w, rect.y * h, width, height, 0, 0, width, height)
  return canvas.toDataURL('image/jpeg', 0.97)
}
export function ReceiptReview({ source, currentTitle, onClose, onApply, canAttach }: ReviewProps) {
  const { tr, lang, show, state, toast } = useApp()
  const [image, setImage] = useState('')
  const [reload, loadAgain] = useState(0)
  const original = useRef('')
  const preview = useRef<HTMLImageElement>(null)
  const [attach, keep] = useState(canAttach && state.mode === 'local' && !source.existing)
  const [progress, update] = useState(0)
  const [status, setStatus] = useState('')
  const [scan, finish] = useState<ReceiptResult>()
  const [retry, run] = useState(0)
  const [error, fail] = useState('')
  const [values, valuesSet] = useState({
    date: '',
    time: '',
    title: '',
    currency: 'JPY' as Currency,
    amount: '',
  })
  const [items, setItems] = useState<{ name: string; price: string }[]>([])
  const [useItems, itemize] = useState(false)
  const [crop, selectCrop] = useState(false)
  const [area, selectArea] = useState<Region>(full)
  const [started, begin] = useState(!source.attachOnly)
  const start = useRef<{ x: number; y: number } | null>(null)
  const ctrl = useRef<AbortController | null>(null)
  const patch = (v: Partial<typeof values>) => valuesSet((prev) => ({ ...prev, ...v }))
  useEffect(() => {
    let stale = false
    loadMedia(source.ref)
      .then((url) => {
        if (!url) throw new Error(tr('无法读取这张照片。', 'Could not load the image.'))
        if (stale) return
        original.current = url
        setImage(url)
      })
      .catch((err) => {
        if (!stale) fail(errorText(err))
      })
    return () => {
      stale = true
    }
  }, [source, reload])
  useEffect(() => {
    if (!image || !started) return
    const controller = new AbortController()
    const { signal } = controller
    const url = image === source.ref && source.original ? URL.createObjectURL(source.original) : ''
    ctrl.current = controller
    fail('')
    update(0)
    setStatus('loading')
    finish(undefined)
    recognizeReceipt(
      url || image,
      today(),
      (v, msg) => {
        if (!signal.aborted) {
          update(v)
          setStatus(msg)
        }
      },
      signal,
    )
      .then((result) => {
        if (signal.aborted) return
        if (!result.text.trim())
          throw new Error(
            tr(
              '没有找到清晰的文字，请调整识别区域或手动填写。',
              'No clear text. Crop to the receipt or enter it manually.',
            ),
          )
        finish(result)
        valuesSet({
          // A cropped or covered header can turn a manual restaurant name
          // into a fragment. Offer the scan without replacing a known label.
          title: currentTitle || result.title || '',
          date: result.date || '',
          time: result.time || '',
          currency: result.currency,
          amount: String(result.amount ?? ''),
        })
        setItems(result.items.map((it) => ({ name: it.name, price: String(it.price) })))
        itemize(false)
      })
      .catch((err) => {
        if (!signal.aborted) fail(errorText(err))
      })
    return () => {
      controller.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [image, retry, started, source, currentTitle])
  const retryScan = () => {
    fail('')
    begin(true)
    if (!image) loadAgain((n) => n + 1)
    else run((n) => n + 1)
  }
  const openPhoto = () =>
    show({ kind: 'photo', title: tr('小票原图', 'Original receipt'), photos: [source.ref] })
  const detectedTitle = scan?.title?.trim()
  const alternateTitle =
    currentTitle && detectedTitle && detectedTitle !== currentTitle
      ? values.title.trim() === currentTitle
        ? detectedTitle
        : currentTitle
      : ''
  const editing = !!scan && !crop
  const working = !error && !scan && started
  const startAgain = async (spin: boolean) => {
    try {
      const cropped = await cropData(image, spin ? full : area, spin)
      selectArea(full)
      selectCrop(false)
      setImage(cropped)
      finish(undefined)
      begin(true)
    } catch {
      toast(
        tr('无法调整照片，请重新选择', 'Could not adjust the photo. Please choose another.'),
        'error',
      )
    }
  }
  const pointer = (ev: React.PointerEvent<HTMLDivElement>) => {
    const b = ev.currentTarget.getBoundingClientRect()
    const u = (ev.clientX - b.x) / b.width,
      v = (ev.clientY - b.y) / b.height
    return { x: Math.max(0, Math.min(1, u)), y: Math.max(0, Math.min(1, v)) }
  }
  const subtotal = items.reduce((s, i) => s + parseNum(i.price), 0)
  const amount = parseNum(values.amount)
  const candidate = scan?.candidates.find((c) => c.amount === amount) ?? scan?.candidates[0]
  const validPrice = (n: number) =>
    n > 0 && n <= Number.MAX_SAFE_INTEGER / 100 && Math.abs(roundCur(n, values.currency) - n) < 1e-7
  const validAmount = validPrice(amount)
  const help = {
    credit: tr(
      '这可能是退款、收款或未完成的交易。请确认有实际支出后再填写。',
      'This may be a refund, incoming payment or cancelled transaction. Verify the charge before entering an amount.',
    ),
    zero: tr(
      '票面实付为零。请核对是否有需要分摊的支出。',
      'The receipt shows zero paid. Check whether there is an expense to split.',
    ),
    currency: tr(
      '检测到其他币种。请换算为人民币或日元后填写。',
      'Convert the charge to CNY or JPY before entering it.',
    ),
    unconfirmed: tr(
      '没有找到可靠的实付总额。请补拍合计行，或对照原图填写。',
      'No confirmed total. Scan the total line or enter the amount from the photo.',
    ),
  }
  const amountHint = !values.amount
    ? scan?.notice
      ? help[scan.notice]
      : tr('请先确认并填写实付总额。', 'Enter the total paid before continuing.')
    : values.currency === 'JPY'
      ? tr('请输入大于零的整数日元。', 'Enter a positive whole number of yen.')
      : tr('请输入正数，最多两位小数。', 'Use a positive amount with up to two decimal places.')
  const validItems = items.length > 0 && items.every((it) => validPrice(parseNum(it.price)))
  const agree = Number.isFinite(subtotal) && amount > 0 && Math.abs(subtotal - amount) < 0.00001
  const apply = (only = false) => {
    if (only) {
      onApply({ photos: [source.ref] })
      onClose()
      return
    }
    if (
      !editing ||
      !validAmount ||
      (values.date && !isLedgerDate(values.date)) ||
      (useItems && !validItems)
    )
      return
    const result: Parameters<Patch>[0] = {}
    if (values.date) result.date = values.date
    if (values.time && !source.existing) result.meal = mealFor(+values.time.slice(0, 2))
    if (values.title.trim() && values.title.trim() !== currentTitle) result.title = values.title.trim()
    if (amount > 0) {
      result.currency = values.currency
      result.amount = String(roundCur(amount, values.currency))
    }
    if (attach && !source.existing && canAttach) result.photos = [source.ref]
    if (useItems && validItems) {
      result.mode = 'items'
      result.items = items.map((it) => ({ ...it, members: [] }))
      result.currency = values.currency
    }
    onApply(result)
    onClose()
  }
  const attachLabel = tr('仅附照片', 'Attach only')
  const stage =
    status === 'loading'
      ? tr('准备本机识别模型', 'Preparing on-device model')
      : status === 'detecting'
        ? tr('定位小票文字', 'Locating receipt text')
        : tr('核对金额和菜品', 'Reading totals and items')
  return (
    <Sheet
      title={tr('小票识别', 'Scan receipt')}
      className="scan-sheet"
      onClose={onClose}
      footer={
        crop ? (
          <>
            <button className="btn" onClick={() => selectCrop(false)}>
              {tr('取消裁剪', 'Cancel')}
            </button>
            <button
              className="btn primary"
              disabled={area.w < 0.05 || area.h < 0.05}
              onClick={() => startAgain(false)}
            >
              {tr('识别选区', 'Read selection')}
            </button>
          </>
        ) : (
          <>
            {canAttach && !source.existing ? (
              <button type="button" className="btn" onClick={() => apply(true)}>
                {attachLabel}
              </button>
            ) : null}
            {editing ? (
              <button
                className="btn primary"
                disabled={
                  !!(values.date && !isLedgerDate(values.date)) ||
                  !validAmount ||
                  (useItems && !validItems)
                }
                onClick={() => apply()}
              >
                <Check />
                {tr('填入账目', 'Use details')}
              </button>
            ) : working ? (
              <button
                className="btn"
                onClick={() => {
                  ctrl.current?.abort()
                  onClose()
                }}
              >
                {tr('取消识别', 'Cancel scan')}
              </button>
            ) : (
              <button className="btn primary" onClick={retryScan}>
                <ScanLine />
                {tr('重新识别', 'Scan again')}
              </button>
            )}
          </>
        )
      }
    >
      <div className={'scan-content' + (working ? ' scanning' : '') + (crop ? ' cropping' : '')}>
        <div className="photo-check">
          {crop ? (
            <p className="hint">
              {tr(
                '拖动选择完整小票或合计区域，只影响本次识别。',
                'Drag around the receipt or total. The original photo is preserved.',
              )}
            </p>
          ) : null}
          <div className="scan-preview">
            <div
              className="region"
              onPointerDown={(ev) => {
                if (crop) {
                  start.current = pointer(ev)
                  ev.currentTarget.setPointerCapture(ev.pointerId)
                }
              }}
              onPointerMove={(ev) => {
                if (!start.current || !crop) return
                const { x, y } = pointer(ev),
                  p = start.current
                selectArea({
                  x: Math.min(x, p.x),
                  y: Math.min(y, p.y),
                  w: Math.abs(x - p.x),
                  h: Math.abs(y - p.y),
                })
              }}
              onPointerUp={() => {
                start.current = null
              }}
              onPointerCancel={() => {
                start.current = null
              }}
            >
              {image ? (
                <img
                  ref={preview}
                  src={image}
                  alt={tr('小票原图', 'Receipt preview')}
                  draggable={false}
                />
              ) : (
                <Spinner />
              )}
              {working ? <span className="scan-bar" /> : null}
              {crop ? (
                <span
                  className="crop-area"
                  style={{
                    left: area.x * 100 + '%',
                    top: area.y * 100 + '%',
                    width: area.w * 100 + '%',
                    height: area.h * 100 + '%',
                  }}
                />
              ) : null}
            </div>
          </div>
          {!crop && image ? (
            <div className="photo-tools">
              <button className="text-btn" onClick={openPhoto}>
                <Expand />
                {tr('原图', 'Photo')}
              </button>
              {!working ? (
                <>
                  <button
                    className="text-btn"
                    onClick={() => {
                      selectCrop(true)
                      selectArea(full)
                    }}
                  >
                    <Crop />
                    {tr('裁剪', 'Crop')}
                  </button>
                  <button className="text-btn" onClick={() => startAgain(true)}>
                    <RotateCw />
                    {tr('旋转', 'Rotate')}
                  </button>
                  {image !== original.current ? (
                    <button
                      className="text-btn"
                      onClick={() => {
                        setImage(original.current)
                        finish(undefined)
                        selectArea(full)
                        begin(true)
                      }}
                    >
                      <Undo2 />
                      {tr('还原', 'Reset')}
                    </button>
                  ) : null}
                </>
              ) : null}
            </div>
          ) : null}
          {editing && canAttach && !source.existing ? (
            <label className="check-line">
              <input type="checkbox" checked={attach} onChange={(e) => keep(e.target.checked)} />
              {tr('同时保存小票照片', 'Keep the photo with the entry')}
            </label>
          ) : null}
          {together && canAttach && !source.existing && !crop ? (
            <p className="hint">
              {tr(
                '识别在本机完成。附图随账目保存后，所有成员都能查看。',
                'Scanning stays on this device. Saving a photo with the entry shares it with all members.',
              )}
            </p>
          ) : null}
          {state.mode === 'github' && attach ? (
            <p className="notice">
              {tr(
                '保存后，照片也将同步到仓库。',
                'Saving this entry will upload the photo to the repository.',
              )}
            </p>
          ) : null}
        </div>
        {!crop ? (
          <div className="review stack">
            {working ? (
              <div role="status" className="ocr-progress">
                <b>
                  {stage} · {Math.round(progress * 100)}%
                </b>
                <progress value={progress} max={1} />
                <span className="hint">
                  <LockKeyhole size={13} />
                  {tr(
                    '照片在本机识别，首次需下载约 23 MB。',
                    'On-device only. The first scan downloads about 23 MB.',
                  )}
                </span>
              </div>
            ) : null}
            <InlineError error={error} />
            {editing ? (
              <>
                <div className="review-header">
                  <FileCheck2 size={19} />
                  <strong>{tr('请对照原图核对', 'Check against the receipt')}</strong>
                  <button className="text-btn" onClick={() => run((v) => v + 1)}>
                    <RefreshCcw />
                    {tr('重试', 'Retry')}
                  </button>
                </div>
                <div className="field">
                  <div className="spread">
                    <label className="label" htmlFor="scan-amount">
                      {tr('实付总额', 'Total paid')}
                    </label>
                    <Segmented<Currency>
                      label={tr('小票币种', 'Receipt currency')}
                      value={values.currency}
                      onChange={(currency) => patch({ currency })}
                      options={[
                        ['JPY', 'JPY'],
                        ['CNY', 'CNY'],
                      ]}
                    />
                  </div>
                  {candidate?.region ? (
                    <ReceiptStrip
                      image={preview}
                      region={candidate.region}
                      label={tr('查看小票金额原图', 'View original amount on receipt')}
                      onView={openPhoto}
                    />
                  ) : null}
                  <input
                    id="scan-amount"
                    aria-invalid={!validAmount}
                    inputMode="decimal"
                    value={values.amount}
                    onChange={(e) => patch({ amount: e.target.value })}
                    placeholder={tr('未识别出合计，请填写', 'Enter total')}
                  />
                  {!validAmount ? (
                    <p className="hint neg" role="status">
                      {amountHint}
                    </p>
                  ) : candidate && (candidate.confidence < 0.8 || scan.confidence < 0.7) ? (
                    <p className="hint neg">
                      {tr(
                        '部分字迹不清，请与票面数字逐位核对。',
                        'Some text is unclear. Please check each digit.',
                      )}
                    </p>
                  ) : null}
                  {scan.candidates.length > 1 ? (
                    <details className="candidates">
                      <summary>{tr('其他候选金额', 'More amounts')}</summary>
                      {scan.candidates.slice(0, 6).map(({ label, amount: n }, i) => (
                        <button type="button" key={i} onClick={() => patch({ amount: String(n) })}>
                          <span>{label}</span>
                          <b>{number(n, values.currency)}</b>
                        </button>
                      ))}
                    </details>
                  ) : null}
                </div>
                <div className="scan-place">
                  <label className="field">
                    <span>{tr('店名', 'Place')}</span>
                    <input
                      value={values.title}
                      onChange={(e) => patch({ title: e.target.value })}
                      placeholder={tr('不确定，可手动填写', 'Enter a place')}
                    />
                  </label>
                  {alternateTitle ? (
                    <button
                      type="button"
                      className="text-btn scan-place-choice"
                      onClick={() => patch({ title: alternateTitle })}
                    >
                      {alternateTitle === currentTitle ? <Undo2 /> : <RefreshCcw />}
                      <span>
                        {alternateTitle === currentTitle
                          ? tr(
                              '恢复原店名「' + alternateTitle + '」',
                              'Restore “' + alternateTitle + '”',
                            )
                          : tr(
                              '改用识别名「' + alternateTitle + '」',
                              'Use scanned name “' + alternateTitle + '”',
                            )}
                      </span>
                    </button>
                  ) : null}
                </div>
                <div className="two">
                  <label className="field">
                    <span>{tr('消费日期', 'Date')}</span>
                    <input
                      type="date"
                      value={values.date}
                      onChange={(e) => patch({ date: e.target.value })}
                    />
                  </label>
                  <label className="field">
                    <span>
                      {source.existing
                        ? tr('时间（仅供核对）', 'Time (reference)')
                        : tr('时间（推算餐别）', 'Time for meal type')}
                    </span>
                    <input
                      type="time"
                      readOnly={source.existing}
                      value={values.time}
                      onChange={(e) => patch({ time: e.target.value })}
                    />
                  </label>
                </div>
                {!values.date ? (
                  <p className="hint">
                    {tr(
                      '没有识别到日期，将保留账目里的日期。',
                      'No date detected. The entry date will be kept.',
                    )}
                  </p>
                ) : !isLedgerDate(values.date) ? (
                  <p className="hint neg" role="status">
                    {tr(
                      '请填写有效日期，或清空以保留原来的日期。',
                      'Enter a valid date or clear the field to keep the entry date.',
                    )}
                  </p>
                ) : values.date > today() ? (
                  <p className="hint neg">
                    {tr('这个日期晚于今天，请核对年份。', 'Future date. Check the year.')}
                  </p>
                ) : null}
                {items.length ? (
                  <div className="stack review-items">
                    <label className="check-line">
                      <input
                        type="checkbox"
                        checked={useItems}
                        onChange={(e) => itemize(e.target.checked)}
                      />
                      {tr(
                        '按识别的 ' + items.length + ' 项菜品分账',
                        'Split by ' + items.length + ' items',
                      )}
                    </label>
                    <p className={agree ? 'pos' : 'neg'}>
                      {validItems
                        ? tr('菜品合计 ', 'Items ') +
                          number(subtotal, values.currency) +
                          ' ' +
                          unit(values.currency, lang) +
                          (agree
                            ? tr(' · 与实付一致', ' · Matches total')
                            : tr(' · 请核对差额', ' · Check difference'))
                        : tr('请检查菜品金额', 'Check item prices')}
                    </p>
                    {useItems
                      ? items.map((it, i) => (
                          <div className="row" key={i}>
                            <input
                              aria-label={tr('菜名 ', 'Item ') + (i + 1)}
                              value={it.name}
                              onChange={(e) =>
                                setItems(
                                  items.map((row, j) =>
                                    j === i ? { ...row, name: e.target.value } : row,
                                  ),
                                )
                              }
                            />
                            <input
                              inputMode="decimal"
                              aria-label={tr('菜价 ', 'Price ') + (i + 1)}
                              value={it.price}
                              onChange={(e) =>
                                setItems(
                                  items.map((row, j) =>
                                    j === i ? { ...row, price: e.target.value } : row,
                                  ),
                                )
                              }
                            />
                            <IconButton
                              label={tr('移除', 'Remove') + (i + 1)}
                              onClick={() => {
                                setItems(items.filter((_, j) => j !== i))
                                if (items.length === 1) itemize(false)
                              }}
                            >
                              <X size={15} />
                            </IconButton>
                          </div>
                        ))
                      : null}
                  </div>
                ) : null}
                <details className="ocr-text">
                  <summary>{tr('查看识别原文', 'Recognized text')}</summary>
                  <pre>{scan.text}</pre>
                </details>
              </>
            ) : null}
          </div>
        ) : null}
      </div>
    </Sheet>
  )
}
