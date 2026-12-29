export interface Box {
  /** Centre, size, and clockwise angle in the original image. */
  x: number
  y: number
  width: number
  height: number
  angle: number
}
export interface Word extends Box {
  text: string
  confidence: number
}
export type Line = Pick<Word, 'text' | 'confidence'> & { pieces?: Word[]; region?: Box }
export type QuarterTurns = -1 | 0 | 1 | 2

/** Change the sampling axes without allocating another full-size image. */
export function turnBox(box: Box, turn: QuarterTurns): Box {
  if (!turn) return box
  const angle = box.angle + (turn * Math.PI) / 2
  if (turn === 2) return { ...box, angle }
  return { ...box, width: box.height, height: box.width, angle }
}

/** Reproject the recognized regions into upright coordinates before grouping them by row. */
export function upright(
  word: Word,
  turn: QuarterTurns,
  { width, height }: Pick<ImageData, 'width' | 'height'>,
): Word {
  if (!turn) return word
  const angle = word.angle - (turn * Math.PI) / 2
  if (turn === 1) return { ...word, angle, x: word.y, y: width - word.x }
  if (turn === -1) return { ...word, angle, x: height - word.y, y: word.x }
  return { ...word, angle, x: width - word.x, y: height - word.y }
}

/** Find a horizontal text strip around the DB detector's foreground pixels, allowing for camera tilt. */
function enclose(xs: Float32Array, ys: Float32Array, count: number): Box {
  let area = Infinity
  let box = { x: 0, y: 0, width: 0, height: 0, angle: 0 }
  const measure = (degrees: number) => {
    const angle = (degrees * Math.PI) / 180
    const c = Math.cos(angle),
      s = Math.sin(angle)
    let minX = Infinity,
      maxX = -Infinity,
      minY = Infinity,
      maxY = -Infinity
    for (let i = 0; i < count; i++) {
      const x = xs[i] * c + ys[i] * s,
        y = ys[i] * c - xs[i] * s
      minX = Math.min(minX, x)
      maxX = Math.max(maxX, x)
      minY = Math.min(minY, y)
      maxY = Math.max(maxY, y)
    }
    const w = maxX - minX,
      h = maxY - minY
    if (w * h >= area) return
    area = w * h
    const cx = (maxX + minX) / 2,
      cy = (maxY + minY) / 2
    // Recover the margins removed by DB's shrink operation using area / perimeter.
    const expand = (1.5 * w * h) / (w + h)
    box = { x: cx * c - cy * s, y: cx * s + cy * c, width: w + expand, height: h + expand, angle }
  }
  measure(0)
  for (let a = -42; a <= 42; a += 3) if (a !== 0) measure(a)
  const best = Math.round((box.angle * 180) / Math.PI)
  for (let a = best - 2.5; a <= best + 2.5; a += 0.5) measure(a)
  return box
}

/** Consume a single-channel segmentation map and extract connected components. */
export function detectBoxes(scores: Float32Array, width: number, height: number, image: ImageData) {
  const queue = new Int32Array(scores.length)
  const xs = new Float32Array(scores.length),
    ys = new Float32Array(scores.length)
  const boxes: Box[] = []
  for (let i = 0; i < scores.length; i++) {
    if (scores[i] < 0.3) continue
    let count = 1,
      sum = scores[i]
    scores[i] = 0
    queue[0] = i
    for (let j = 0; j < count; j++) {
      const idx = queue[j],
        x = idx % width,
        y = Math.floor(idx / width)
      xs[j] = ((x + 0.5) * image.width) / width
      ys[j] = ((y + 0.5) * image.height) / height
      for (let row = Math.max(0, y - 1); row <= Math.min(height - 1, y + 1); row++) {
        const last = row * width + Math.min(width - 1, x + 1)
        for (let k = row * width + Math.max(0, x - 1); k <= last; k++) {
          if (scores[k] < 0.3) continue
          sum += scores[k]
          scores[k] = 0
          queue[count++] = k
        }
      }
    }
    if (count < 12 || sum / count < 0.54) continue
    const box = enclose(xs, ys, count)
    if (box.height > 3 && box.width > 3) boxes.push(box)
  }
  // Bound the time spent on noisy backgrounds, keeping the most legible text first.
  return boxes.sort((a, b) => b.width * b.height - a.width * a.height).slice(0, 160)
}

/** A wide receipt can curve near the bottom, so correct each row using nearby text inclinations. */
export function joinRows(words: Word[], width: number, height: number): Line[] {
  const markers = words.filter((w) => w.width > 2.2 * w.height)
  const aligned = words
    .map((word) => {
      const nearby = markers
        .filter((m) => Math.abs(m.y - word.y) < height * 0.14)
        .map((m) => m.angle)
        .sort((a, b) => a - b)
      const slope = Math.tan(nearby[Math.floor(nearby.length / 2)] ?? word.angle)
      return { word, y: word.y + (width / 2 - word.x) * slope }
    })
    .sort((a, b) => a.y - b.y)
  const rows: { y: number; height: number; pieces: Word[] }[] = []
  for (const { word, y } of aligned) {
    const row = rows.at(-1)
    if (
      row &&
      Math.abs(y - row.y) < 0.5 * Math.max(row.height, word.height) &&
      !row.pieces.some((w) => Math.abs(word.x - w.x) < 0.35 * (word.width + w.width))
    ) {
      row.y = (row.y * row.pieces.length + y) / (row.pieces.length + 1)
      row.pieces.push(word)
    } else rows.push({ y, height: word.height, pieces: [word] })
  }
  return rows.map(({ pieces }) => ({
    pieces,
    text: pieces
      .sort((a, b) => a.x - b.x)
      .map((v) => v.text)
      .join(' '),
    confidence: pieces.reduce((s, v) => s + v.confidence, 0) / pieces.length,
  }))
}
