import sharp from 'sharp'
import { readFile, writeFile } from 'node:fs/promises'
const mark = await readFile('public/icons/mark.svg', 'utf8')
const tile = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80">
<rect width="80" height="80" rx="19" fill="#ff693c"/>
<g transform="translate(7 8)">${mark.replace('viewBox="0 0 64 64"', 'viewBox="0 0 64 64" width="66" height="66"').replace('#f25826', '#fff8e8')}</g>
</svg>`
await writeFile('public/icons/icon.svg', tile)
// iOS rounds icons itself. Opaque corners prevent a black border on the home screen.
await sharp(Buffer.from(tile.replace('rx="19"', 'rx="0"')), { density: 600 })
  .resize(180, 180)
  .flatten({ background: '#ff693c' })
  .png()
  .toFile('public/icons/icon-180.png')
for (const size of [192, 512])
  await sharp(Buffer.from(tile), { density: 600 })
    .resize(size, size)
    .png()
    .toFile('public/icons/icon-' + size + '.png')
const maskable = tile
  .replace('rx="19"', 'rx="0"')
  .replace('translate(7 8)', 'translate(12 12) scale(.85)')
await sharp(Buffer.from(maskable), { density: 600 })
  .resize(512, 512)
  .png()
  .toFile('public/icons/maskable-512.png')
