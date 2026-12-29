import type { Box, QuarterTurns, Word } from './geometry'

// Grouping is performed in an upright image. Map a whole row back to the
// photograph for a visual check, including landscape and upside-down photos.
// All coordinates use the long edge as the unit so they survive downscaling.
export function rowRegion(
  pieces: Word[] | undefined,
  turn: QuarterTurns,
  image: Pick<ImageData, 'width' | 'height'>,
): Box | undefined {
  if (!pieces?.length) return
  const { width, height } = image
  const unit = Math.max(width, height)
  const first = pieces[0],
    last = pieces[pieces.length - 1]
  const angle =
    last.x - first.x > Math.max(first.height, last.height)
      ? Math.atan2(last.y - first.y, last.x - first.x)
      : first.angle
  const c = Math.cos(angle),
    s = Math.sin(angle)
  let x0 = Infinity,
    x1 = -Infinity,
    y0 = Infinity,
    y1 = -Infinity
  for (const p of pieces) {
    const x = p.x * c + p.y * s,
      y = p.y * c - p.x * s
    const a = Math.abs(Math.cos(p.angle - angle)),
      b = Math.abs(Math.sin(p.angle - angle))
    const dx = (p.width * a + p.height * b) / 2
    const dy = (p.width * b + p.height * a) / 2
    x0 = Math.min(x0, x - dx)
    x1 = Math.max(x1, x + dx)
    y0 = Math.min(y0, y - dy)
    y1 = Math.max(y1, y + dy)
  }
  const x = ((x0 + x1) * c - (y0 + y1) * s) / 2,
    y = ((x0 + x1) * s + (y0 + y1) * c) / 2
  const [cx, cy] =
    turn === 1
      ? [width - y, x]
      : turn === -1
        ? [y, height - x]
        : turn === 2
          ? [width - x, height - y]
          : [x, y]
  const padding = (y1 - y0) * 0.28
  return {
    x: cx / unit,
    y: cy / unit,
    width: (x1 - x0 + padding * 2) / unit,
    height: (y1 - y0 + padding) / unit,
    angle: angle + (turn * Math.PI) / 2,
  }
}
