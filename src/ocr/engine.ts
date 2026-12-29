import { rowRegion } from './proof'
import type * as ORT from 'onnxruntime-web/wasm'
import { gunzipSync } from 'fflate'
import {
  detectBoxes,
  joinRows,
  turnBox,
  upright,
  type Box,
  type Line,
  type Word,
  type QuarterTurns,
} from './geometry'
import { detectorInput, localContrast, recognizerInput, type Input } from './prepare'
import { clockFragment, itemCheck, timestampStatus } from './parser'

export type Progress = (fraction: number, status: string) => void
type Pass = 'standard' | 'label' | 'timestamp' | 'narrow' | 'price'
type Recognize = (batch: Box[], mode?: Pass) => Promise<Word[]>
const batchSize = 4

const meanScore = (words: Word[]) =>
  words.reduce((sum, word) => sum + (word.text ? word.confidence : 0), 0) / words.length

/** Read one normal batch first, away from tiny symbols and oversized headings. A clear
 * improvement in the opposite direction avoids reading an entire upside-down receipt twice.
 */
export async function orientationSample(regions: Box[], recognize: Recognize) {
  if (regions.length < batchSize * 2) return
  const index = Math.floor(regions.length / (2 * batchSize)) * batchSize
  const batch = regions.slice(index, index + batchSize)
  const forward = await recognize(batch)
  const score = meanScore(forward)
  if (score < 0.72) {
    const reverse = await recognize(batch.map((b) => turnBox(b, 2)))
    if (meanScore(reverse) > Math.max(0.8, score + 0.16)) return { index, words: reverse, flipped: true }
  }
  return { index, words: forward, flipped: false }
}

/** CTC greedy decoding. Position zero is blank. Repeated classes collapse until the next blank. */
export function decode(output: Float32Array, chars: string[], box: Box): Word {
  let last = 0,
    score = 0,
    count = 0,
    text = ''
  for (let i = 0; i < output.length; i += chars.length) {
    let idx = 0
    for (let j = 1; j < chars.length; j++) if (output[i + j] > output[i + idx]) idx = j
    if (idx && idx !== last) {
      score += output[i + idx]
      count++
      text += chars[idx]
    }
    last = idx
  }
  return { ...box, text: text.trim(), confidence: count ? score / count : 0 }
}

async function infer(ort: typeof ORT, session: ORT.InferenceSession, input: Input) {
  const tensor = new ort.Tensor('float32', input.data, input.dims)
  const result = await session.run({ [session.inputNames[0]]: tensor })
  tensor.dispose()
  return result[session.outputNames[0]]
}

async function load(base: string, progress: Progress) {
  let received = 0
  let last = 0
  // All resources are same-origin. A cold model download can be the longest part of a scan.
  const onChunk = (size: number) => {
    received += size
    const fraction = 0.03 + Math.min(1, received / 23_000_000) * 0.21
    if (fraction - last < 0.003) return
    last = fraction
    progress(fraction, 'loading')
  }
  const asset = async (name: string) => {
    const res = await fetch(base + name, { mode: 'same-origin' })
    if (!res.ok) throw new Error(name)
    const stream =
      res.body && typeof TransformStream !== 'undefined'
        ? res.body.pipeThrough(
            new TransformStream<Uint8Array, Uint8Array>({
              transform(chunk, controller) {
                onChunk(chunk.byteLength)
                controller.enqueue(chunk)
              },
            }),
          )
        : null
    const bytes = new Uint8Array(await (stream ? new Response(stream) : res).arrayBuffer())
    if (!stream) onChunk(bytes.length)
    // A static server may have applied Content-Encoding to the .gz file already.
    return bytes[0] === 31 && bytes[1] === 139 ? gunzipSync(bytes) : bytes
  }
  const [ort, wasm, det, rec, dict]: [typeof ORT, Uint8Array, Uint8Array, Uint8Array, Uint8Array] =
    await Promise.all([
      import(/* @vite-ignore */ base + 'ort.mjs'),
      asset('ort.wasm.gz'),
      asset('detection.ort.gz'),
      asset('recognition.onnx.gz'),
      asset('dictionary.txt'),
    ])
  ort.env.wasm.numThreads = 1
  ort.env.wasm.proxy = false
  ort.env.wasm.wasmBinary = wasm
  ort.env.logLevel = 'error'
  const chars = ['', ...new TextDecoder().decode(dict).split(/\r?\n/).filter(Boolean)]
  return { ort, det, rec, chars }
}

// A faded currency symbol can look like an extra leading digit. Require independent evidence
// from the image and an exact match to the printed total before replacing a single price.
async function checkPrices(words: Word[], recognize: Recognize, rows: (words: Word[]) => Line[]) {
  const lines = rows(words)
  const uncertain = words.filter(
    (w) => w.confidence > 0.48 && w.confidence < 0.9 && /^\d{3,6}$/.test(w.text),
  )
  if (!uncertain.length) return lines
  const bill = itemCheck(lines)
  if (!bill || bill.sum <= bill.total) return lines
  const probes = uncertain.filter((w) => bill.prices.includes(Number(w.text))).slice(0, 4)
  for (const word of probes) {
    const [alt] = await recognize([word], 'price')
    const amount = alt.text.match(/^[¥￥]\s*(\d+)$/)?.[1]
    if (!amount || alt.confidence < 0.72 || word.text.slice(1) !== amount) continue
    if (Math.abs(bill.sum - Number(word.text) + Number(amount) - bill.total) > 0.005) continue
    const next = rows(words.map((w) => (w === word ? alt : w)))
    const checked = itemCheck(next)
    if (checked?.total === bill.total && Math.abs(checked.sum - bill.total) < 0.005) return next
  }
  return lines
}

export async function run(image: ImageData, base: string, progress: Progress) {
  const { ort, det, rec, chars } = await load(base, progress)
  const options: ORT.InferenceSession.SessionOptions = { executionProviders: ['wasm'] }
  progress(0.25, 'detecting')
  const detector = await ort.InferenceSession.create(det, options)
  const detection = await infer(ort, detector, detectorInput(image))
  const boxes = detectBoxes(detection.data as Float32Array, detection.dims[3], detection.dims[2], image)
  detection.dispose()
  await detector.release()
  if (!boxes.length) return []

  const recognition = await ort.InferenceSession.create(rec, options)
  const recognize = async (batch: Box[], mode: Pass = 'standard') => {
    const crops =
      mode === 'label'
        ? batch.map((b) => ({ ...b, width: b.width * 1.12, height: b.height * 1.18 }))
        : batch
    const input = recognizerInput(image, crops, mode === 'label' ? 1.5 : mode === 'narrow' ? 0.8 : 1)
    if (mode === 'timestamp') localContrast(input, 8, 3, 0.35)
    if (mode === 'narrow') localContrast(input, 6, 3, 0.3)
    if (mode === 'price') localContrast(input, 16, 5, 0.32)
    if (mode === 'label') {
      const values = input.data
      for (let i = 0; i < values.length; i++) values[i] = Math.min(1, Math.max(-1, values[i] * 1.65))
    }
    const output = await infer(ort, recognition, input)
    if (output.dims[2] !== chars.length) throw new Error('Dictionary mismatch')
    const n = output.dims[1] * chars.length
    const values = output.data as Float32Array
    const words = batch.map((box, j) => decode(values.subarray(j * n, (j + 1) * n), chars, box))
    output.dispose()
    return words
  }

  let turn: QuarterTurns = 0
  const vertical = boxes.filter((b) => b.height > 1.6 * b.width)
  if (vertical.length > boxes.length / 2) {
    // A sideways photo has vertical text strips. Read both directions before scanning the rest.
    const probes = vertical.slice(0, 2)
    const [a, b] = [probes.map((box) => turnBox(box, 1)), probes.map((box) => turnBox(box, -1))]
    const results = await recognize([...a, ...b])
    turn = meanScore(results.slice(0, a.length)) >= meanScore(results.slice(a.length)) ? 1 : -1
  }
  const read = async (turns: QuarterTurns, start: number, end: number) => {
    // Group similar widths to keep padding and the peak CTC output buffer small on phones.
    let regions = boxes
      .map((b) => turnBox(b, turns))
      .sort((a, b) => a.width / a.height - b.width / b.height)
    progress(start, 'recognizing text')
    const sample = turns ? undefined : await orientationSample(regions, recognize)
    if (sample?.flipped) {
      turns = 2
      regions = regions.map((b) => turnBox(b, turns))
    }
    const words: Word[] = []
    let processed = sample?.words.length ?? 0
    for (let i = 0; i < regions.length; i += batchSize) {
      if (i === sample?.index) {
        words.push(...sample.words)
        continue
      }
      if (processed) progress(start + ((end - start) * processed) / regions.length, 'recognizing text')
      const batch = await recognize(regions.slice(i, i + batchSize))
      words.push(...batch)
      processed += batch.length
    }
    return { turn: turns, words }
  }
  let page = await read(turn, 0.4, 0.87)
  // Retain a fallback for short receipts or a sample consisting only of ambiguous numbers.
  if (!page.turn && boxes.length >= 3 && meanScore(page.words) < 0.72) {
    const opposite = await recognize(boxes.slice(0, 4).map((box) => turnBox(box, 2)))
    if (meanScore(opposite) > meanScore(page.words) + 0.15) page = await read(2, 0.87, 0.94)
  }
  turn = page.turn
  const words = page.words
  // Re-read uncertain CJK names with extra context, contrast and wider strokes.
  const retry = words
    .filter((w) => w.confidence < 0.87 && /[ぁ-ヿ一-鿿]/.test(w.text) && !/[0-9¥￥]/.test(w.text))
    .sort((a, b) => a.y - b.y)
    .slice(0, 8)
  for (let i = 0; i < retry.length; i += 4) {
    progress(0.94 + (0.03 * i) / retry.length, 'recognizing text')
    const batch = retry.slice(i, i + 4)
    const alternatives = await recognize(batch, 'label')
    alternatives.forEach((alt, j) => {
      const first = batch[j]
      if (alt.confidence > first.confidence + 0.04 && alt.text.length >= first.text.length)
        Object.assign(first, alt)
    })
  }
  progress(0.97, 'recognizing text')
  // A malformed date can have a high average score if only one digit was lost.
  for (const word of words.filter((w) => timestampStatus(w.text) === 'damaged').slice(0, 2)) {
    for (const mode of ['timestamp', 'narrow'] as const) {
      const [alt] = await recognize([word], mode)
      if (alt.confidence < 0.75 || timestampStatus(alt.text) !== 'readable') continue
      if (clockFragment.test(word.text) && !clockFragment.test(alt.text)) continue
      Object.assign(word, alt)
      break
    }
  }
  const sideways = Math.abs(turn) === 1
  const lines = await checkPrices(words, recognize, (candidates) => {
    const visible = candidates
      .filter((w) => w.text && w.confidence > 0.48)
      .map((w) => upright(w, turn, image))
    return joinRows(
      visible,
      sideways ? image.height : image.width,
      sideways ? image.width : image.height,
    )
  })
  await recognition.release()
  return lines.map(({ text, confidence, pieces }) => ({
    text,
    confidence,
    region: rowRegion(pieces, turn, image),
  }))
}
