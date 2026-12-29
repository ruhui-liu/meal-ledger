import type { Box } from './geometry'

export interface Input {
  data: Float32Array
  dims: [number, number, number, number]
}

const mean = [0.485, 0.456, 0.406]
const deviation = [0.229, 0.224, 0.225]

/** Bilinear sampling into planar BGR. Done in the worker, without requiring OffscreenCanvas. */
function sample(
  image: ImageData,
  box: Box,
  output: Float32Array,
  cols: number,
  rows: number,
  width: number,
  offset: number,
  detector: boolean,
) {
  const { width: iw, height: ih, data } = image
  const c = Math.cos(box.angle),
    s = Math.sin(box.angle)
  const stride = cols * rows
  for (let y = 0; y < rows; y++) {
    const dy = ((y + 0.5) / rows - 0.5) * box.height
    for (let x = 0; x < width; x++) {
      const dx = ((x + 0.5) / width - 0.5) * box.width
      const px = Math.max(0, Math.min(iw - 1.01, box.x + dx * c - dy * s - 0.5))
      const py = Math.max(0, Math.min(ih - 1.01, box.y + dx * s + dy * c - 0.5))
      const x0 = Math.floor(px),
        y0 = Math.floor(py)
      const fx = px - x0,
        fy = py - y0
      const start = (y0 * iw + x0) * 4
      for (let ch = 0; ch < 3; ch++) {
        const i = start + (2 - ch),
          j = i + 4 * iw
        const top = data[i] * (1 - fx) + data[i + 4] * fx
        const bottom = data[j] * (1 - fx) + data[j + 4] * fx
        const v = top * (1 - fy) + bottom * fy
        output[offset + ch * stride + y * cols + x] = detector
          ? (v / 255 - mean[ch]) / deviation[ch]
          : v / 127.5 - 1
      }
    }
  }
}

export function detectorInput(image: ImageData, limit = 960): Input {
  const { width, height } = image
  const factor = Math.min(2, limit / Math.max(width, height))
  const dim = (v: number) => Math.max(32, Math.round((v * factor) / 32) * 32)
  const cols = dim(width),
    rows = dim(height)
  const data = new Float32Array(3 * cols * rows)
  sample(
    image,
    { x: width / 2, y: height / 2, width, height, angle: 0 },
    data,
    cols,
    rows,
    cols,
    0,
    true,
  )
  return { data, dims: [1, 3, rows, cols] }
}

/** PP-OCRv5 expects fixed height and variable-width CTC input. Pad only to the widest line in a batch. */
export function recognizerInput(image: ImageData, boxes: Box[], stretch = 1): Input {
  const lineWidth = (box: Box) =>
    Math.max(24, Math.min(800, Math.ceil((48 * stretch * box.width) / box.height)))
  const cols = Math.max(64, Math.ceil(Math.max(...boxes.map(lineWidth)) / 8) * 8)
  const size = 3 * 48 * cols
  const data = new Float32Array(size * boxes.length)
  boxes.forEach((box, i) => sample(image, box, data, cols, 48, lineWidth(box), size * i, false))
  return { data, dims: [boxes.length, 3, 48, cols] }
}

/** Bring out faded thermal ink under uneven lighting on a second read of a text strip.
 * An integral image gives the local paper tone in constant time at each pixel.
 */
export function localContrast(
  { data, dims: [batch, , rows, cols] }: Input,
  radius: number,
  gain: number,
  bias: number,
) {
  const stride = cols + 1
  const plane = rows * cols
  const luminance = new Float32Array(plane)
  const integral = new Float32Array(stride * (rows + 1))
  for (let sample = 0; sample < batch; sample++) {
    const start = 3 * plane * sample
    for (let y = 0; y < rows; y++)
      for (let x = 0; x < cols; x++) {
        const i = y * cols + x
        const j = y * stride + x
        const value = (data[start + i] + data[start + plane + i] + data[start + 2 * plane + i]) / 3
        luminance[i] = value
        integral[j + stride + 1] = value + integral[j + 1] + integral[j + stride] - integral[j]
      }
    for (let y = 0; y < rows; y++)
      for (let x = 0; x < cols; x++) {
        const left = Math.max(0, x - radius),
          right = Math.min(cols, x + radius + 1)
        const top = Math.max(0, y - radius),
          bottom = Math.min(rows, y + radius + 1)
        const sum =
          integral[bottom * stride + right] +
          integral[top * stride + left] -
          integral[top * stride + right] -
          integral[bottom * stride + left]
        const mean = sum / ((right - left) * (bottom - top))
        const i = y * cols + x
        const v = Math.min(1, Math.max(-1, (luminance[i] - mean) * gain + bias))
        for (let channel = 0; channel < 3; channel++) data[start + channel * plane + i] = v
      }
  }
}
