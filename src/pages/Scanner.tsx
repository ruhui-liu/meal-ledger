import { useEffect, useRef, useState } from 'react'
import { Check, Download, ScanLine, ShieldCheck, Trash2 } from 'lucide-react'
import { useApp } from '../context'
import { InlineError, Sheet, Spinner } from '../components/ui'
import { requestModels, type ModelAction, type ModelStatus } from '../ocr/offline'

const mb = (bytes: number) => (bytes / 1e6).toFixed(1) + ' MB'

export default function Scanner() {
  const { tr, ask } = useApp()
  const [status, show] = useState<ModelStatus>()
  const [error, fail] = useState(false)
  const [running, change] = useState<ModelAction | null>('status')
  const active = useRef<AbortController | null>(null)
  const stop = () => active.current?.abort()
  const request = async (action: ModelAction) => {
    stop()
    const controller = new AbortController()
    active.current = controller
    fail(false)
    change(action)
    const result = await requestModels(action, controller.signal, (value) => {
      if (!controller.signal.aborted) show(value)
    })
    if (controller.signal.aborted) return
    if (result?.error || (!result && action !== 'status')) fail(true)
    else show(result)
    active.current = null
    change(null)
  }
  useEffect(() => {
    // The sheet may open before a first install has claimed this window.
    const service = navigator.serviceWorker
    const refresh = () => void request('status')
    service?.addEventListener('controllerchange', refresh)
    refresh()
    return () => {
      service?.removeEventListener('controllerchange', refresh)
      stop()
    }
  }, [])
  const ready = status?.done && status.total === status.loaded
  const downloading = running === 'download'
  const remove = async () => {
    if (
      !(await ask({
        title: tr('移除离线识别包？', 'Remove offline scanner?'),
        body: tr(
          '下次识别需联网重新下载。账目、小票照片和草稿都会保留。',
          'Your entries, photos and drafts will stay here. Your next scan will need a new download.',
        ),
        confirm: tr('移除', 'Remove'),
        danger: true,
      }))
    )
      return
    request('remove')
  }
  return (
    <Sheet title={tr('小票识别', 'Receipt scanner')} className="model-sheet">
      <div className="stack">
        <div className="setting-inset row">
          <span className="setting-icon">
            <ScanLine size={23} />
          </span>
          <span className="setting-label">
            <strong>PP-OCRv5 Mobile</strong>
            <small>
              {running === 'status'
                ? tr('检查离线资源…', 'Checking files…')
                : ready
                  ? tr('已可离线识别', 'Available offline')
                  : status
                    ? mb(status.loaded) + ' / ' + mb(status.total)
                    : tr('首次使用时下载', 'Downloads on first use')}
            </small>
          </span>
          {ready && <Check className="pos" size={20} />}
        </div>
        <p className="row sub">
          <ShieldCheck size={19} />
          {tr(
            '识别在本机完成。只有选择保留照片并保存到同步账本时，图片才会随账目上传。',
            'Text is read on-device. Photos are uploaded only when attached to a synced entry.',
          )}
        </p>
        {status ? (
          <div className="stack">
            {downloading && (
              <progress
                max={status.total}
                value={status.loaded}
                aria-label={tr('下载进度', 'Download progress')}
              />
            )}
            {ready ? (
              <button className="btn" type="button" disabled={!!running} onClick={remove}>
                <Trash2 />
                {tr('移除离线识别包', 'Remove offline scanner')} · {mb(status.total)}
              </button>
            ) : downloading ? (
              <button className="btn" onClick={() => request('status')}>
                {tr('取消下载', 'Cancel download')}
              </button>
            ) : (
              <button className="btn primary" disabled={!!running} onClick={() => request('download')}>
                <Download />
                {tr('下载离线识别包', 'Download scanner')} · {mb(status.total - status.loaded)}
              </button>
            )}
          </div>
        ) : running ? (
          <div className="center">
            <Spinner />
          </div>
        ) : (
          <p className="notice">
            {tr(
              '离线缓存还没就绪，仍可联网识别。首次打开请稍候，离线功能需要 HTTPS 或本机地址。',
              'Offline storage is not ready yet. You can still scan online. The first installation takes a moment and requires HTTPS or localhost.',
            )}
          </p>
        )}
        <InlineError
          error={
            error
              ? tr(
                  '识别包未就绪，请检查网络和可用空间后重试。',
                  'Check your connection and storage, then retry.',
                )
              : undefined
          }
        />
        <h3>{tr('拍小票时', 'For a clearer scan')}</h3>
        <ol className="model-tips">
          <li>
            {tr(
              '打开「记一笔」，点金额旁的「识别小票」。',
              'Select “Scan receipt” next to Amount when adding an expense.',
            )}
          </li>
          <li>
            {tr(
              '把纸张铺平，拍全日期和实付金额。避开反光和手指遮挡。',
              'Lay the receipt flat and capture the date and total. Avoid glare and covering the print.',
            )}
          </li>
          <li>
            {tr(
              '有多张小票时，可裁到单张重试。核对金额候选和菜品合计后再填入。',
              'Crop to one receipt at a time. Check the suggested total against the items before applying it.',
            )}
          </li>
        </ol>
      </div>
    </Sheet>
  )
}
