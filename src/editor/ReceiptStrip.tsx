import { useEffect, useRef, useState, type RefObject } from 'react'
import type { Box } from '../ocr/geometry'

// Draw only the corresponding pixels from the preview that is already on screen.
// Never persist or fetch a separate copy of the receipt for this crop.
export function ReceiptStrip({
  image,
  region,
  label,
  onView,
}: {
  image: RefObject<HTMLImageElement | null>
  region: Box
  label: string
  onView: () => void
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const [visible, show] = useState(false)
  useEffect(() => {
    const source = image.current,
      canvas = ref.current
    if (!source || !canvas) return
    const draw = () => {
      const ctx = canvas.getContext('2d')
      if (!source.naturalWidth || !ctx) return
      const unit = Math.max(source.naturalWidth, source.naturalHeight)
      const scale = Math.min(860 / region.width, 150 / region.height)
      canvas.width = Math.max(1, Math.round(scale * region.width))
      canvas.height = Math.max(1, Math.round(scale * region.height))
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.translate(canvas.width / 2, canvas.height / 2)
      ctx.rotate(-region.angle)
      ctx.scale(scale / unit, scale / unit)
      ctx.drawImage(source, -region.x * unit, -region.y * unit)
      show(true)
    }
    if (source.complete) draw()
    else source.addEventListener('load', draw)
    return () => source.removeEventListener('load', draw)
  }, [region, image])
  return (
    <button
      type="button"
      className="receipt-strip"
      onClick={onView}
      aria-label={label}
      hidden={!visible}
    >
      <canvas ref={ref} aria-hidden />
    </button>
  )
}
