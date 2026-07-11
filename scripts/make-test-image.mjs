#!/usr/bin/env node
// Generate a labeled 3840x2160 PNG test pattern for verifying pushes to the
// TV, without any image library. Corner markers confirm full-bleed display.
//
// Usage: node scripts/make-test-image.mjs [label] [out.png]
import { deflateSync } from 'node:zlib'
import { writeFileSync } from 'node:fs'

const W = 3840
const H = 2160
const label = (process.argv[2] ?? 'ART-DASH TEST').toUpperCase()
const out = process.argv[3] ?? 'test-image.png'

const px = Buffer.alloc(W * H * 3)
function set(x, y, r, g, b) {
  if (x < 0 || y < 0 || x >= W || y >= H) return
  const i = (y * W + x) * 3
  px[i] = r; px[i + 1] = g; px[i + 2] = b
}
function rect(x0, y0, w, h, r, g, b) {
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) set(x, y, r, g, b)
}

// Vertical navy gradient background.
for (let y = 0; y < H; y++) {
  const t = y / H
  const r = Math.round(12 + 18 * t), g = Math.round(17 + 28 * t), b = Math.round(38 + 52 * t)
  for (let x = 0; x < W; x++) set(x, y, r, g, b)
}
// Corner markers (alignment / overscan check).
const m = 120
for (const [cx, cy] of [[0, 0], [W - m, 0], [0, H - m], [W - m, H - m]]) rect(cx, cy, m, m, 240, 200, 60)
// Color bars.
const cols = [[214, 69, 69], [224, 148, 63], [222, 208, 82], [96, 190, 108], [86, 156, 214], [156, 106, 222]]
cols.forEach((c, i) => rect(320 + i * 540, 1350, 460, 480, c[0], c[1], c[2]))

// Minimal 5x7 bitmap font: A-Z, 0-9, space, dash.
const F = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'], B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'], D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'], F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01110', '10001', '10000', '10111', '10001', '10001', '01111'], H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'], J: ['00111', '00010', '00010', '00010', '00010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'], L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'], N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'], P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'], R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'], T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'], V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'], X: ['10001', '01010', '00100', '00100', '00100', '01010', '10001'],
  Y: ['10001', '01010', '00100', '00100', '00100', '00100', '00100'], Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  0: ['01110', '10001', '10011', '10101', '11001', '10001', '01110'], 1: ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  2: ['01110', '10001', '00001', '00010', '00100', '01000', '11111'], 3: ['01110', '10001', '00001', '00110', '00001', '10001', '01110'],
  4: ['00010', '00110', '01010', '10010', '11111', '00010', '00010'], 5: ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  6: ['01110', '10000', '11110', '10001', '10001', '10001', '01110'], 7: ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  8: ['01110', '10001', '10001', '01110', '10001', '10001', '01110'], 9: ['01110', '10001', '10001', '01111', '00001', '00001', '01110'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
}
function text(s, x0, y0, scale, r, g, b) {
  let x = x0
  for (const ch of s) {
    const glyph = F[ch] ?? F[' ']
    glyph.forEach((row, gy) => {
      for (let gx = 0; gx < 5; gx++) if (row[gx] === '1') rect(x + gx * scale, y0 + gy * scale, scale, scale, r, g, b)
    })
    x += 6 * scale
  }
}
// Scale label to fit the width.
const scale = Math.max(8, Math.min(36, Math.floor((W - 640) / (6 * label.length))))
text(label, 320, 500, scale, 235, 238, 245)

// PNG encode (8-bit RGB, no filter).
function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const td = Buffer.concat([Buffer.from(type), data])
  let crc = 0xffffffff
  for (const byte of td) {
    crc ^= byte
    for (let k = 0; k < 8; k++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1
  }
  const crcB = Buffer.alloc(4)
  crcB.writeUInt32BE((crc ^ 0xffffffff) >>> 0)
  return Buffer.concat([len, td, crcB])
}
const ihdr = Buffer.alloc(13)
ihdr.writeUInt32BE(W, 0)
ihdr.writeUInt32BE(H, 4)
ihdr[8] = 8
ihdr[9] = 2
const raw = Buffer.alloc((W * 3 + 1) * H)
for (let y = 0; y < H; y++) px.copy(raw, y * (W * 3 + 1) + 1, y * W * 3, (y + 1) * W * 3)
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw, { level: 6 })),
  chunk('IEND', Buffer.alloc(0)),
])
writeFileSync(out, png)
console.log(JSON.stringify({ file: out, width: W, height: H, bytes: png.length, label }))
