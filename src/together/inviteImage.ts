import { toCanvas } from 'qrcode'

const scale = 16

// Label the expiry with the sender's offset. A screenshot can be forwarded
// across time zones, or the sender may be travelling when the code expires.
function localDeadline(ms: number, en: boolean) {
  const when = new Date(ms)
  const offset = -when.getTimezoneOffset()
  const two = (n: number) => String(n).padStart(2, '0')
  const zone =
    'UTC' +
    (offset >= 0 ? '+' : '−') +
    two(Math.floor(Math.abs(offset) / 60)) +
    ':' +
    two(Math.abs(offset) % 60)
  const time = when.toLocaleString(en ? 'en-US' : 'zh-CN', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
  return (en ? 'Expires ' : '有效期至 ') + time + '  ·  ' + zone
}

// Draw a shareable ticket locally. Deliberately accept no profile, account,
// receipt, email, or ledger details. Only the QR carries the invitation URL.
function ticket(
  qr: HTMLCanvasElement,
  direct: boolean,
  expires: number,
  en: boolean,
  logo: HTMLImageElement | null,
) {
  const card = document.createElement('canvas')
  card.width = 960
  card.height = 1320
  const c = card.getContext('2d')
  if (!c) return ''
  const ink = '#30241d'
  const cream = '#ffebd6'
  const family = 'system-ui, "PingFang SC", "Noto Sans CJK SC", sans-serif'
  const line = (label: string, y: number, size: number, weight: number, color: string, x = 480) => {
    c.fillStyle = color
    c.font = `${weight} ${size}px ${family}`
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    c.fillText(label, x, y, 760)
  }
  const circle = (x: number) => {
    c.fillStyle = cream
    c.beginPath()
    c.arc(x, 308, 28, 0, Math.PI * 2)
    c.fill()
  }
  c.fillStyle = cream
  c.fillRect(0, 0, 960, 1320)
  c.save()
  c.beginPath()
  c.roundRect(48, 56, 864, 1184, 62)
  c.clip()
  c.fillStyle = '#fffefa'
  c.fillRect(48, 56, 864, 1184)
  c.fillStyle = '#ffd7ac'
  c.fillRect(48, 56, 864, 252)
  c.restore()
  circle(48)
  circle(912)
  c.strokeStyle = '#df9d5d'
  c.lineWidth = 3
  c.setLineDash([10, 12])
  c.beginPath()
  c.moveTo(92, 308)
  c.lineTo(868, 308)
  c.stroke()

  const brand = en ? 'Onigiri' : '饭团记'
  const marked = logo?.complete && logo.naturalWidth > 0
  line(brand, 144, 59, 800, ink, marked ? 533 : 480)
  if (marked) c.drawImage(logo, Math.round(480 - c.measureText(brand).width / 2 - 53), 100, 86, 86)
  const heading = direct
    ? en
      ? 'A personal invitation'
      : '你的专属邀请'
    : en
      ? 'Share the meal. Split the bill.'
      : '这顿饭，一起记'
  line(heading, 231, 44, 700, '#873611')

  // Keep the four-module quiet zone and whole pixels per module even for
  // long production hostnames. Avoid a logo or lettering inside the symbol.
  const modules = qr.width / scale
  const side = Math.floor(730 / modules) * modules
  c.imageSmoothingEnabled = false
  c.drawImage(qr, Math.floor((960 - side) / 2), Math.floor(700 - side / 2), side, side)
  line(en ? 'Scan and sign in with ChatGPT' : '扫码后用 ChatGPT 登录', 1100, 41, 700, ink)
  const hint = direct
    ? en
      ? 'Single use. Please keep this code private.'
      : '仅限本人使用一次，请勿转发'
    : en
      ? 'Add your nickname and wait for approval.'
      : '填写昵称，等管理员确认后即可记账'
  line(hint, 1168, 33, 500, '#514c47')
  line(localDeadline(expires, en), 1280, 28, 500, '#784225')
  return card.toDataURL('image/png')
}

export async function inviteImages(
  url: string,
  direct: boolean,
  expires: number,
  en: boolean,
  logo: HTMLImageElement | null,
) {
  const qr = await toCanvas(url, {
    errorCorrectionLevel: 'M',
    scale,
    margin: 4,
    color: { dark: '#19211e', light: '#ffffff' },
  })
  const image = qr.toDataURL('image/png')
  let download = image
  try {
    download = ticket(qr, direct, expires, en, logo) || image
  } catch {
    // Browsers without roundRect can still save and scan the plain code.
  }
  return { image, download }
}
