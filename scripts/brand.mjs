import sharp from 'sharp'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { zipSync, strToU8 } from 'fflate'

const mark = await readFile('public/icons/mark.svg', 'utf8')
const tile = await readFile('public/icons/icon.svg', 'utf8')
const files = {}

for (const file of [
  'mark.svg',
  'icon.svg',
  'icon-180.png',
  'icon-192.png',
  'icon-512.png',
  'maskable-512.png',
  'og.jpg',
]) {
  files['icons/' + file] = await readFile('public/icons/' + file)
}

for (const [name, svg] of [
  ['app-icon', tile.replace('rx="19"', 'rx="0"')],
  ['mark', mark],
]) {
  const image = sharp(Buffer.from(svg), { density: 1400 }).resize(1024, 1024)
  if (name === 'app-icon') image.flatten({ background: '#ff693c' })
  files['icons/' + name + '-1024.png'] = await image.png().toBuffer()
}

// Editable SVG wordmarks stay sharp in print and use local fonts in the chosen language.
for (const variant of ['light', 'dark'])
  for (const lang of ['zh', 'en']) {
    const color = variant === 'light' ? '#222321' : '#fff8ec'
    const name = lang === 'zh' ? '饭团记' : 'Onigiri'
    const width = lang === 'zh' ? 210 : 227
    const label =
      '<text x="78" y="48" font-family="Inter, Noto Sans CJK SC, PingFang SC, Microsoft YaHei, sans-serif" font-size="40" font-weight="700" fill="' +
      color +
      '">' +
      name +
      '</text>'
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' +
      width +
      ' 64" role="img" aria-label="' +
      name +
      '">' +
      mark.replace('viewBox="0 0 64 64"', 'viewBox="0 0 64 64" width="64" height="64"') +
      label +
      '</svg>'
    files['wordmarks/' + lang + '-on-' + variant + '.svg'] = strToU8(svg)
  }

files['artwork/supper.webp'] = await readFile('src/assets/supper.webp')
const menu = sharp('src/assets/menu.webp')
const { width, height } = await menu.metadata()
for (let index = 0; index < 16; index++) {
  const item = menu.clone().extract({
    width: width / 4,
    height: height / 4,
    left: ((index % 4) * width) / 4,
    top: (Math.floor(index / 4) * height) / 4,
  })
  files['artwork/menu-' + String(index + 1).padStart(2, '0') + '.png'] = await item.png().toBuffer()
}
files['README.txt'] = strToU8(
  [
    '饭团记 · Onigiri',
    '',
    '图标原稿为 icons/mark.svg，橙色应用图标为 icons/icon.svg。',
    '1024 像素版包含透明标志和无圆角应用图标。iOS 使用 180 像素的不透明图标，Android 另有 maskable-512.png。',
    '中英组合标志在 wordmarks/ 中。on-light 用于浅底，on-dark 用于深底。文字可编辑，使用设备上的 Inter 和系统中文字体。',
    '主插画和 16 枚分类插画在 artwork/ 中，分享封面为 icons/og.jpg。',
    '主色为 #FF693C，浅色界面文字为 #222321，主要按钮底色为 #D2440D。',
    '',
    '标志和插画不含成员、账单、收款码与小票信息。',
  ].join('\n'),
)
await mkdir('brand', { recursive: true })
await writeFile('brand/Onigiri-Brand.zip', zipSync(files, { level: 6 }))
console.log('Brand kit:', Object.keys(files).length, 'assets')
