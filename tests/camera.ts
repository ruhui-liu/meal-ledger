// Each case uses an in-memory camera variation of an original photo.
// No test image is uploaded to an OCR service or written back to the ledger.
export interface Capture {
  name: string
  edge?: number
  angle?: number
  quality?: number
  light?: number
  lossless?: boolean
  softness?: number
  fill?: number
  topWidth?: number
  rightHeight?: number
  shadow?: boolean
  reflection?: boolean
}
export const conditions: Capture[] = [
  { name: 'tilted', angle: 7 },
  { name: '720px', edge: 720, quality: 0.84 },
  { name: 'dim', light: 0.58, quality: 0.82 },
  { name: 'sideways', angle: 90, lossless: true },
  { name: 'inverted', angle: 180, lossless: true },
  { name: 'dim tilted 800px', angle: -5, edge: 800, light: 0.66, quality: 0.8 },
  { name: 'narrow top edge', topWidth: 0.78 },
  { name: 'narrow right edge', rightHeight: 0.81 },
  { name: 'soft focus', softness: 1.15, quality: 0.86 },
  { name: 'hard shadow', shadow: true, quality: 0.87 },
  { name: 'glare', reflection: true, quality: 0.86 },
  { name: 'distant', fill: 0.62, quality: 0.84 },
]
export async function takePhoto({ profile, file }: { profile: Capture; file: string }) {
  const { angle = 0, light = 1, edge = Infinity, quality = 0.9, lossless = false } = profile
  const image = new Image()
  image.src = './data/media/receipts/' + file
  await image.decode()
  const radians = (angle * Math.PI) / 180
  const scale = Math.min(1, edge / Math.max(image.naturalWidth, image.naturalHeight))
  const width = Math.round(image.naturalWidth * scale),
    height = Math.round(image.naturalHeight * scale)
  const c = Math.abs(Math.cos(radians)),
    s = Math.abs(Math.sin(radians))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(width * c + height * s)
  canvas.height = Math.round(width * s + height * c)
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#665042'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.imageSmoothingQuality = 'high'
  ctx.save()
  ctx.translate(canvas.width / 2, canvas.height / 2)
  ctx.rotate(radians)
  if (profile.softness) ctx.filter = 'blur(' + profile.softness + 'px)'
  if (profile.fill) ctx.scale(profile.fill, profile.fill)
  ctx.drawImage(image, -width / 2, -height / 2, width, height)
  ctx.restore()
  if (profile.topWidth || profile.rightHeight) {
    // Exact inverse projective map with bilinear filtering into a separate in-memory canvas buffer.
    const source = ctx.getImageData(0, 0, width, height).data
    const target = ctx.createImageData(width, height)
    const buffer = target.data
    const t = profile.topWidth,
      r = profile.rightHeight ?? 1
    for (let row = 0; row < height; row++)
      for (let col = 0; col < width; col++) {
        const u = (col + 0.5) / width,
          v = (row + 0.5) / height
        const factor = t ? t + (1 - t) * v : 1 - (1 - r) * u
        const px = (t ? (u - 0.5) / factor + 0.5 : (u * r) / factor) * width - 0.5
        const py = (t ? v / factor : (v - 0.5) / factor + 0.5) * height - 0.5
        const dst = (row * width + col) * 4
        buffer[dst + 3] = 255
        if (px < 0 || px >= width - 1 || py < 0 || py >= height - 1) {
          buffer[dst] = 102
          buffer[dst + 1] = 80
          buffer[dst + 2] = 66
          continue
        }
        const x = Math.floor(px),
          y = Math.floor(py),
          fx = px - x,
          fy = py - y
        const pos = (y * width + x) * 4
        for (let ch = 0; ch < 3; ch++) {
          const p = pos + ch,
            q = p + width * 4
          buffer[dst + ch] =
            (source[p] * (1 - fx) + source[p + 4] * fx) * (1 - fy) +
            (source[q] * (1 - fx) + source[q + 4] * fx) * fy
        }
      }
    ctx.putImageData(target, 0, 0)
  }
  if (profile.shadow) {
    const g = ctx.createLinearGradient(0, height * 0.25, width, height * 0.75)
    g.addColorStop(0, '#35312f')
    g.addColorStop(0.43, '#595049')
    g.addColorStop(0.52, '#f1efe9')
    g.addColorStop(1, 'white')
    ctx.fillStyle = g
    ctx.globalCompositeOperation = 'multiply'
    ctx.fillRect(0, 0, width, height)
  }
  if (profile.reflection) {
    ctx.save()
    ctx.translate(width * 0.56, height * 0.48)
    ctx.rotate(-0.38)
    ctx.scale(0.58, 1.45)
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, width * 0.47)
    g.addColorStop(0, 'rgba(255,255,245,.81)')
    g.addColorStop(0.37, 'rgba(255,255,245,.62)')
    g.addColorStop(1, 'rgba(255,255,255,0)')
    ctx.fillStyle = g
    ctx.fillRect(-width, -height, width * 2, height * 2)
    ctx.restore()
  }
  if (light < 1) {
    const shadow = ctx.createLinearGradient(0, 0, canvas.width, canvas.height)
    for (const [stop, factor] of [
      [0, 0.68],
      [0.5, 1],
      [1, 1.23],
    ]) {
      const v = Math.round(255 * light * factor)
      shadow.addColorStop(stop, 'rgb(' + v + ',' + v + ',' + v + ')')
    }
    ctx.globalCompositeOperation = 'multiply'
    ctx.fillStyle = shadow
    ctx.fillRect(0, 0, canvas.width, canvas.height)
  }
  return canvas.toDataURL(lossless ? 'image/png' : 'image/jpeg', quality)
}
