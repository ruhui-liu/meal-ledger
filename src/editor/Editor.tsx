import { useEffect, useRef, useState } from 'react'
import { ImagePlus, Paperclip, ScanLine, X, FilePenLine, FileCheck2, Undo2 } from 'lucide-react'
import { useApp, useTask, type EditorOptions } from '../context'
import { billError, paymentError } from '../calc'
import { entryOf, isBill, moneyText, titleOf, type Transaction } from '../ledger'
import { equal } from '../storage/changes'
import { putMedia } from '../store'
import { settlementPayments } from '../settlement'
import { together } from '../together/contract'
import type { Ledger } from '../types'
import { useReceiptTransfer } from './receiptTransfer'
import { resizeImage } from '../media'
import { Detail } from '../components/Details'
import { Empty, IconButton, InlineError, MediaImage, Segmented, Sheet, Spinner } from '../components/ui'
import {
  changeForm,
  shouldRound,
  draftKey,
  duplicates,
  initialForm,
  loadDraft,
  makeRecord,
  updateDraft,
  type Form,
  type Patch,
} from './form'
import { AmountField, Place, When, DateInput } from './Fields'
import { Payers, SplitFields } from './Expense'
import { matchSettlement, paymentBalance, Repayment } from './Payment'
import { ReceiptReview, type ScanSource } from './ReceiptReview'
import { canEditEntry, canManageLedger } from './SharedAccess'

export function Editor({ options }: { options: EditorOptions }) {
  const { d, tr, me, prefs } = useApp()
  const [opened] = useState(d)
  const [source] = useState(() => entryOf(d, options.id || options.copy || ''))
  const [type, setType] = useState<'bill' | 'payment'>(
    source ? (isBill(source) ? 'bill' : 'payment') : options.type || 'bill',
  )
  const [key] = useState(draftKey)
  const [restored, restore] = useState<Form | null>()
  const newEntry = !options.id && !options.copy && !options.due && !options.payer
  const [initial] = useState(() => initialForm(d, me, prefs, options, source))
  useEffect(() => {
    let left = false
    if (newEntry)
      loadDraft(key, initial)
        .then((saved) => {
          if (!left) restore(saved)
        })
        .catch(() => restore(null))
    else restore(null)
    return () => {
      left = true
    }
  }, [initial, key, newEntry])
  // Old edit links still lead to the entry, where copying an expense is allowed.
  if (options.id && !canEditEntry(options.id)) return <Detail id={options.id} />
  if (
    ((options.id || options.copy) && !source) ||
    (source && !isBill(source) && source.settlementGroup) ||
    (options.copy && source && (!isBill(source) || source.kind === 'carry'))
  )
    return (
      <Sheet title={tr('记一笔', 'Add entry')}>
        <Empty title={tr('此记录无法单独编辑', 'Cannot edit this entry separately')} />
      </Sheet>
    )
  if (restored === undefined)
    return (
      <Sheet title={tr('记一笔', 'Add entry')}>
        <Spinner />
      </Sheet>
    )
  return (
    <EntryForm
      {...{ options, initial, source, type, setType, newEntry, restored }}
      cacheKey={key}
      expected={together && options.id ? opened : d}
    />
  )
}
interface EntryFormProps {
  options: EditorOptions
  expected: Ledger
  initial: Form
  source?: Transaction
  type: 'bill' | 'payment'
  setType: (v: 'bill' | 'payment') => void
  newEntry: boolean
  restored: Form | null
  cacheKey: string
}
function EntryForm({
  options,
  expected,
  initial,
  source,
  type,
  setType,
  newEntry,
  restored,
  cacheKey,
}: EntryFormProps) {
  const { d, me, lang, tr, member, state, save, ask, back, show, toast, setMonth, setPrefs } = useApp()
  const edit = !!options.id
  const isPay = type === 'payment'
  const active = edit ? source : undefined
  const carry = active && isBill(active) && active.kind === 'carry'
  const minor = shouldRound(active)
  const [form, setForm] = useState(() => restored || initial)
  const [pay, setPayment] = useState(initial)
  const [notice, notify] = useState(!!restored)
  const [exact, setExact] = useState(true)
  const [hasDraft, setDraft] = useState(!!restored)
  const [draftError, draftFail] = useState(false)
  const [scan, setScan] = useState<ScanSource>()
  // Keep one reversible fill. Later manual edits must never be lost to Undo.
  const [beforeScan, rememberScan] = useState<{ form: Form; more: boolean; notice: boolean }>()
  const [more, expand] = useState(!!form.note || !!form.photos.length)
  const [touched, touch] = useState(!!source || !!restored)
  const [resizing, resize] = useState(false)
  const { error, setError, busy, run } = useTask()
  const file = useRef<HTMLInputElement>(null)
  const saving = useRef(false)
  const f = isPay ? pay : form
  const draft = newEntry && type === 'bill'
  const patch: Patch = (p) => {
    setError('')
    if (isPay) setPayment((v) => ({ ...v, ...p }))
    else {
      rememberScan(undefined)
      setForm((v) => changeForm(v, p))
      if (p.members) touch(true)
    }
  }
  useEffect(() => {
    if (!newEntry || form === initial || form === restored || saving.current) return
    const useful =
      form.title.trim() || form.amount.trim() || form.photos.length || form.note || form.items.length
    let active = true
    updateDraft(cacheKey, useful ? form : undefined)
      .then(() => {
        if (active) {
          setDraft(!!useful)
          draftFail(false)
        }
      })
      .catch(() => {
        if (active) draftFail(true)
      })
    return () => {
      active = false
    }
  }, [cacheKey, form, initial, newEntry, restored])
  const record = makeRecord(f, isPay, me, active)
  const clear = async () => {
    try {
      await updateDraft(cacheKey)
      setForm(initial)
      rememberScan(undefined)
      notify(false)
      touch(false)
      setDraft(false)
      draftFail(false)
      setError('')
      expand(false)
    } catch {
      setError(tr('未能清除草稿，请重试', 'Unable to remove the draft. Please try again.'))
    }
  }
  const dismiss = async () => {
    if (busy || resizing) return
    const dirty = !equal(f, initial) || (!isPay && !equal(pay, initial)) || draftError
    const unsaved = dirty && (!draft || draftError || !equal(pay, initial))
    if (
      unsaved &&
      !(await ask({
        title: tr('放弃未保存的修改？', 'Discard changes?'),
        body: tr('关闭后，当前未保存的修改会丢失。', 'Unsaved changes in this form will be lost.'),
        confirm: tr('放弃修改', 'Discard'),
        danger: true,
      }))
    )
      return
    back()
  }
  const pickPhoto = async (files: FileList | null, recognize: boolean) => {
    if (!files?.length || resizing || busy) return
    if (recognize && files.length > 1) {
      setError(
        tr(
          '请一次识别一张小票。多张图片可以在「备注与照片」中添加。',
          'Scan one receipt at a time. Use Notes & photos to attach multiple images.',
        ),
      )
      return
    }
    const selected = Array.from(files)
    resize(true)
    setError('')
    try {
      if (!recognize && selected.length + form.photos.length > 4)
        throw new Error(tr('每笔最多 4 张照片', 'Up to 4 photos per entry'))
      const images: string[] = []
      for (const img of selected) images.push(await resizeImage(img))
      if (recognize) setScan({ ref: images[0], original: selected[0] })
      else {
        patch({ photos: [...form.photos, ...images] })
        expand(true)
      }
    } catch (err) {
      setError((err as Error).message)
    } finally {
      resize(false)
    }
  }
  const { transfer, dragging } = useReceiptTransfer(
    !isPay && !carry && !busy && !resizing && !scan,
    (files) => void pickPhoto(files, true),
  )
  const saveRecord = () =>
    run(async () => {
      if (resizing || saving.current) return
      if (cacheKey !== draftKey())
        throw new Error(tr('账本已切换，请重新打开', 'Ledger changed. Reopen the form.'))
      if (active && (!canEditEntry(active.id) || !equal(active, entryOf(d, active.id))))
        throw new Error(
          tr('账目已在其他地方修改。请重新打开核对。', 'Entry changed elsewhere. Reopen it to review.'),
        )
      const r = record
      const err = isBill(r) ? billError(r, (id) => member(id).name, lang) : paymentError(r, lang)
      if (err) throw new Error(err)
      if (isBill(r) && f.multi && f.payerIds.length < 2)
        throw new Error(
          tr(
            '请至少选择两位付款人，或切换为单人付款',
            'Choose at least two payers or switch to one payer.',
          ),
        )
      if (
        !isPay &&
        !equal(pay, initial) &&
        !(await ask({
          title: tr('还款尚未保存', 'Unsaved payment'),
          body: tr(
            '保存消费并关闭后，未完成的还款不会保留。',
            'Saving this expense will discard the unfinished payment.',
          ),
          confirm: tr('仅保存消费', 'Save expense only'),
        }))
      )
        return
      const dup = edit ? [] : duplicates(d, r)
      if (
        dup.length &&
        !(await ask({
          title: tr('可能已经记过了', 'Possible duplicate'),
          body: (
            <>
              <p>
                {tr(
                  '当天已有相似的记录，请核对后再保存。',
                  'There are similar entries for this day. Check before saving.',
                )}
              </p>
              {dup.slice(0, 4).map((row) => (
                <p key={row.id}>
                  <b>{titleOf(row, d, lang)}</b> · {moneyText(row.amount, row.currency, lang)}
                  {isBill(row) ? ' · ' + member(row.payer).name : ''}
                </p>
              ))}
            </>
          ),
          confirm: tr('仍然保存', 'Save anyway'),
        }))
      )
        return
      const plan = exact && !isBill(r) ? matchSettlement(d, f, edit) : null
      if (
        !isBill(r) &&
        !plan &&
        paymentBalance(d, r).overpaid &&
        !(await ask({
          title: tr('还款超过欠款', 'Payment exceeds debt'),
          body: tr(
            together
              ? '超出部分会记为收款人欠付款人的款项。请核对金额和付款方向。'
              : '超出的金额会记成对方欠你的款项。请核对金额和付款方向。',
            'The extra amount creates a debt in the opposite direction. Review the amount and direction.',
          ),
          confirm: tr('确认记录', 'Record payment'),
        }))
      )
        return
      saving.current = true
      try {
        const message =
          (edit ? tr('修改', 'Edit') : isPay ? tr('还款', 'Payment') : tr('记账', 'Expense')) +
          ' ' +
          r.date +
          ' ' +
          titleOf(r, d, lang) +
          ' ' +
          r.amount +
          r.currency
        if (isBill(r)) {
          if (r.photos)
            r.photos = await Promise.all(
              r.photos.map((photo) => (photo.startsWith('data:') ? putMedia(photo, 'receipts') : photo)),
            )
          // Write the new bill ID before publishing the balance. This also
          // migrates a restored v1 draft that has never been edited here.
          let tracked = true
          if (draft)
            await updateDraft(cacheKey, form, r.id).catch(() => {
              tracked = false
              draftFail(true)
            })
          await save({ t: 'putBill', v: r }, message, expected)
          if (!carry) setPrefs({ lastMembers: r.split.members, lastCur: r.currency })
          if (draft) {
            if (tracked)
              await updateDraft(cacheKey, undefined, r.id).catch(() => {
                tracked = false
              })
            if (!tracked)
              toast(tr('已记账，未能清空草稿', 'Saved, but draft could not be cleared.'), 'info')
          }
        } else if (plan) {
          const payments = settlementPayments(d, plan, {
            date: f.date,
            createdBy: me,
            lang,
            method: f.method,
            note: f.note.trim(),
          })
          await save({ t: 'batch', ops: payments.map((v) => ({ t: 'putPayment', v })) }, message, d)
        } else await save({ t: 'putPayment', v: r }, message, expected)
        if (!edit) setMonth(r.date.slice(0, 7))
        back()
      } finally {
        saving.current = false
      }
    })
  const label = edit
    ? tr('保存修改', 'Save changes')
    : isPay
      ? tr('记录还款', 'Record payment')
      : tr('保存账目', 'Save expense')
  const title = edit
    ? isPay
      ? tr('编辑还款', 'Edit payment')
      : tr('编辑账目', 'Edit expense')
    : options.due
      ? tr('记录还款', 'Record payment')
      : options.copy
        ? tr('复制为新账', 'Copy expense')
        : tr('记一笔', 'Add entry')
  const fields = { f, patch }
  if (isPay && !canManageLedger() && d.members.length < 2)
    return (
      <Sheet title={tr('记录还款', 'Record payment')} small onClose={dismiss}>
        <Empty
          title={tr('还款需要两位成员', 'A payment needs two people')}
          action={
            newEntry && (
              <button type="button" className="btn" onClick={() => setType('bill')}>
                {tr('改记消费', 'Enter an expense')}
              </button>
            )
          }
        >
          {tr('请联系账本管理员添加成员。', 'Ask the ledger owner to add another person.')}
        </Empty>
      </Sheet>
    )
  return (
    <>
      <Sheet
        title={
          <span className="editor-heading">
            {title}
            {newEntry ? (
              <Segmented<'bill' | 'payment'>
                options={[
                  ['bill', tr('消费', 'Expense')],
                  ['payment', tr('还款', 'Payment')],
                ]}
                label={tr('记账类型', 'Entry type')}
                value={type}
                onChange={(v) => {
                  if (resizing || busy) return
                  setError('')
                  setType(v)
                }}
              />
            ) : null}
          </span>
        }
        busy={busy || resizing}
        onClose={dismiss}
        className="editor-sheet"
        transfer={transfer}
        footer={
          <>
            <InlineError error={error} />
            {draft && hasDraft ? (
              <button
                type="button"
                disabled={busy || resizing}
                className="text-btn danger clear-draft"
                onClick={async () => {
                  if (
                    await ask({
                      title: tr('清空草稿？', 'Clear draft?'),
                      body: tr(
                        '将移除这笔未保存的消费和附图。',
                        'This removes the unsaved expense and attached images.',
                      ),
                      confirm: tr('清空', 'Clear'),
                      danger: true,
                    })
                  )
                    await clear()
                }}
              >
                {tr('清空草稿', 'Clear draft')}
              </button>
            ) : (
              <button type="button" className="btn cancel-btn" onClick={dismiss} disabled={busy}>
                {tr('取消', 'Cancel')}
              </button>
            )}
            <span className="flex" />
            {draft && !draftError && hasDraft ? (
              <span className="draft-state hint">
                {together ? tr('本机草稿', 'Local draft') : tr('已存草稿', 'Draft saved')}
              </span>
            ) : null}
            <button type="submit" form="editor-form" className="btn primary" disabled={busy || resizing}>
              {busy || resizing ? <Spinner /> : null}
              {label}
            </button>
          </>
        }
      >
        {dragging ? (
          <div className="receipt-drop" role="status">
            <ScanLine size={36} />
            {tr('松开以识别小票', 'Drop to scan the receipt')}
          </div>
        ) : null}
        <form
          className="stack entry-form"
          id="editor-form"
          autoComplete="off"
          inert={busy}
          aria-busy={busy}
          noValidate
          onSubmit={(ev) => {
            ev.preventDefault()
            void saveRecord()
          }}
        >
          {draft && notice ? (
            <div className="notice">
              <FilePenLine size={16} />
              <span className="flex">{tr('已恢复上次的草稿', 'Draft restored')}</span>
              <button type="button" onClick={() => notify(false)} aria-label={tr('知道了', 'Got it')}>
                <X size={16} />
              </button>
            </div>
          ) : null}
          {!isPay && beforeScan ? (
            <div className="notice success scan-applied" role="status">
              <FileCheck2 size={17} />
              <span className="flex">{tr('已填入小票信息', 'Receipt applied')}</span>
              <button
                type="button"
                className="text-btn"
                onClick={() => {
                  // A fresh object also persists a restored or previously empty draft.
                  setForm({ ...beforeScan.form })
                  expand(beforeScan.more)
                  notify(beforeScan.notice)
                  setError('')
                  rememberScan(undefined)
                }}
                disabled={busy || resizing}
              >
                <Undo2 size={15} />
                {tr('撤销填入', 'Undo')}
              </button>
            </div>
          ) : null}
          {draftError ? (
            <div className="notice">
              {tr('草稿未能保存，请勿直接关闭。', 'Could not save the draft. Keep this form open.')}
            </div>
          ) : null}
          {carry ? (
            <p className="notice">
              {tr(
                '此项为期初结转。付款人对应债权人，分摊人对应欠款人。',
                'Opening balance. The payer is the creditor, participants are debtors.',
              )}
            </p>
          ) : null}
          <AmountField
            {...fields}
            minor={minor}
            scanButton={
              !isPay && !carry ? (
                <>
                  <button
                    type="button"
                    className="text-btn scan-btn"
                    title={tr(
                      '选择照片，也可在记账窗口粘贴或拖入截图',
                      'Choose a photo, paste a screenshot or drag it into this window',
                    )}
                    onClick={() => file.current?.click()}
                    disabled={resizing || busy}
                  >
                    {resizing ? <Spinner /> : <ScanLine />}
                    {tr('识别小票', 'Scan receipt')}
                  </button>
                  <input
                    ref={file}
                    className="hidden-file"
                    aria-label={tr('拍摄或选择小票', 'Select receipt')}
                    type="file"
                    accept="image/*"
                    onChange={(e) => {
                      void pickPhoto(e.target.files, true)
                      e.target.value = ''
                    }}
                  />
                </>
              ) : null
            }
          />
          {isBill(record) ? (
            <>
              <Place {...fields} allowSuggest={!touched} />
              {carry ? (
                <DateInput value={f.date} onChange={(date) => patch({ date })} />
              ) : (
                <When {...fields} />
              )}
              <Payers {...fields} minor={minor} />
              <SplitFields {...fields} minor={minor} />
            </>
          ) : (
            <Repayment {...fields} record={record} exact={exact} setExact={setExact} editing={edit} />
          )}
          <div className="extras">
            <button
              type="button"
              className="text-btn"
              onClick={() => expand(!more)}
              aria-expanded={more}
            >
              <Paperclip />
              {isPay ? tr('备注', 'Note') : tr('备注与照片', 'Note & photos')}
              {!isPay && form.photos.length ? ' (' + form.photos.length + ')' : ''}
            </button>
            {more || f.note ? (
              <textarea
                aria-label={tr('备注', 'Note')}
                value={f.note}
                maxLength={3000}
                placeholder={tr('添加备注（选填）', 'Add a note (optional)')}
                onChange={(e) => patch({ note: e.target.value })}
              />
            ) : null}
            {!isPay && more ? (
              <>
                <div className="thumbs">
                  {form.photos.map((src, i) => (
                    <div key={i} className="receipt-thumb">
                      <button
                        type="button"
                        className="thumb"
                        onClick={() =>
                          show({
                            kind: 'photo',
                            photos: form.photos,
                            title: tr('小票', 'Receipts'),
                            start: i,
                          })
                        }
                      >
                        <MediaImage src={src} alt={tr('小票 ', 'Receipt ') + (i + 1)} />
                      </button>
                      <IconButton
                        className="remove-thumb"
                        label={tr('移除照片 ', 'Delete photo ') + (i + 1)}
                        onClick={() => patch({ photos: f.photos.filter((_, j) => j !== i) })}
                      >
                        <X size={13} />
                      </IconButton>
                      <button
                        type="button"
                        className="text-btn"
                        onClick={() => setScan({ ref: src, existing: true })}
                      >
                        {tr('识别', 'Scan')}
                      </button>
                    </div>
                  ))}
                  {form.photos.length < 4 ? (
                    <label className="thumb add-photo">
                      <ImagePlus size={21} />
                      <span>{form.photos.length} / 4</span>
                      <input
                        type="file"
                        multiple
                        className="hidden-file"
                        accept="image/*"
                        aria-label={tr('添加照片', 'Attach photos')}
                        onChange={(e) => {
                          void pickPhoto(e.target.files, false)
                          e.target.value = ''
                        }}
                      />
                    </label>
                  ) : null}
                </div>
                {together ? (
                  <p className="hint">
                    {tr(
                      '保存后，所有账本成员都能查看附图。',
                      'Everyone in this ledger can see attached photos once you save.',
                    )}
                  </p>
                ) : state.mode === 'github' ? (
                  <p className="hint">
                    {tr(
                      '附图将随账本保存到仓库，请注意隐私。',
                      'Images will be stored in the repository. Check your privacy settings.',
                    )}
                  </p>
                ) : null}
              </>
            ) : null}
          </div>
        </form>
      </Sheet>
      {scan ? (
        <ReceiptReview
          source={scan}
          currentTitle={form.title.trim()}
          onClose={() => setScan(undefined)}
          canAttach={form.photos.length < 4}
          onApply={(p) => {
            if (p.photos) expand(true)
            patch(p.photos ? { ...p, photos: [...form.photos, ...p.photos] } : p)
            if (p.amount) {
              notify(false)
              rememberScan({ form, more, notice })
            }
          }}
        />
      ) : null}
    </>
  )
}
