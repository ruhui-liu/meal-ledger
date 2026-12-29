import { build } from 'esbuild'
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const out = join(root, 'dist-team')
const migrations = join(root, 'drizzle')
const built = await build({
  absWorkingDir: root,
  entryPoints: ['server/index.ts'],
  outfile: 'dist-team/server/index.js',
  bundle: true,
  platform: 'neutral',
  format: 'esm',
  target: 'es2022',
  external: ['node:*', 'cloudflare:*'],
  define: { 'import.meta.env.MODE': '"together"' },
  write: false,
  metafile: true,
})

// No seed ledger or customer uploads may be statically bundled into the worker.
for (const file of Object.keys(built.metafile.inputs)) {
  const path = relative(root, resolve(root, file)).replaceAll('\\', '/')
  if (path.startsWith('data/') && path !== 'data/rates.json')
    throw new Error('Unexpected worker data dependency')
}
if (built.outputFiles.length !== 1) throw new Error('Expected one bundled worker')
const journal = JSON.parse(await readFile(join(migrations, 'meta/_journal.json'), 'utf8'))
if (!journal.entries?.length) throw new Error('Missing database migrations')
for (const { tag } of journal.entries) {
  if (!/^\d+_[\w-]+$/.test(tag) || !(await stat(join(migrations, tag + '.sql'))).isFile())
    throw new Error('Invalid database migration journal')
}

// Only replace generated outputs. Do not inherit an old hosting configuration
// if the current source tree has no such file.
for (const folder of ['server', 'drizzle', '.openai']) {
  await rm(join(out, folder), { recursive: true, force: true })
}
await mkdir(join(out, 'server'), { recursive: true })
await writeFile(built.outputFiles[0].path, built.outputFiles[0].contents)
await cp(migrations, join(out, 'drizzle'), { recursive: true })
const hosting = await readFile(join(root, '.openai/hosting.json')).catch((err) => {
  if (err.code !== 'ENOENT') throw err
})
if (hosting) {
  await mkdir(join(out, '.openai'))
  await writeFile(join(out, '.openai/hosting.json'), hosting)
}
for (const entry of await readdir(out)) {
  if (!['client', 'server', 'drizzle', '.openai'].includes(entry))
    throw new Error('Unexpected item under dist-team')
}
console.log('Shared worker and migrations packaged.')
