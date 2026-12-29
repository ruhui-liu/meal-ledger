import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const vitest = fileURLToPath(new URL('../node_modules/vitest/vitest.mjs', import.meta.url))
const run = spawnSync(
  process.execPath,
  [
    vitest,
    'run',
    'tests/receipt.test.ts',
    'tests/receipt-amounts.test.ts',
    'tests/receipt.browser.test.ts',
    '--maxWorkers=1',
    ...process.argv.slice(2),
  ],
  {
    env: { ...process.env, RUN_RECEIPT_OCR: '1' },
    stdio: 'inherit',
  },
)
if (run.error) throw run.error
process.exitCode = run.status ?? 1
