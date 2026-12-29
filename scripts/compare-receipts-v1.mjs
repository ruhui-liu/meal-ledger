// Optional v1 benchmark in a full Git clone. Old dependencies are isolated
// from the app, including the worker's two language files. No photo or text
// leaves this process. Output only the expected and reported fields.
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const base = '62bc5ee312637e8350f2fbf5d5286a82fe77b387'
const read = (path) => execFileSync('git', ['show', base + ':' + path], { maxBuffer: 4 * 1024 * 1024 })
const folder = process.argv[2]
if (!folder) throw new Error('Pass the isolated npm install directory. See docs/verification.md.')
const local = createRequire(resolve(folder, 'package.json'))
for (const [name, version] of Object.entries({
  'tesseract.js': '5.1.1',
  '@tesseract.js-data/eng': '1.0.0',
  '@tesseract.js-data/jpn': '1.0.0',
})) {
  if (local(name + '/package.json').version !== version)
    throw new Error('Expected ' + name + '@' + version)
}
const { createWorker } = local('tesseract.js')
const source = JSON.parse(read('data/ledger.json').toString('utf8'))
const temp = await mkdtemp(join(tmpdir(), 'onigiri-ocr-v1-'))
try {
  for (const language of ['eng', 'jpn']) {
    const file = language + '.traineddata.gz'
    const root = dirname(local.resolve('@tesseract.js-data/' + language + '/package.json'))
    await copyFile(join(root, '4.0.0_best_int', file), join(temp, file))
  }
  const parser = join(temp, 'receipt.mjs')
  await writeFile(parser, read('js/receipt.js'))
  const { parseReceipt } = await import(pathToFileURL(parser).href)
  let count = 0,
    amounts = 0,
    dates = 0
  for (const bill of source.bills) {
    if (!bill.photos?.length) continue
    const worker = await createWorker(['jpn', 'eng'], 1, { langPath: temp, cacheMethod: 'none' })
    try {
      const { data } = await worker.recognize(read('data/' + bill.photos[0]))
      const result = parseReceipt(data.text, '2026-12-29')
      count++
      if (result.amount === bill.amount) amounts++
      if (result.date === bill.date) dates++
      console.log(
        JSON.stringify({
          expectedDate: bill.date,
          expectedAmount: bill.amount,
          amount: result.amount,
          date: result.date,
          time: result.time,
          currency: result.currency,
        }),
      )
    } finally {
      await worker.terminate()
    }
  }
  console.log(JSON.stringify({ count, amounts, dates }))
} finally {
  await rm(temp, { recursive: true, force: true })
}
