// Renders resources/icon.svg into the app and installer icons:
//   resources/icon.png  1024×1024, used for macOS, Linux and the README
//   resources/icon.ico  16–256 px, used for the Windows app, installer and uninstaller
// Run after editing the SVG: npm run icons
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import sharp from 'sharp';

const dir = resolve(import.meta.dirname, '../resources');
const svg = readFileSync(resolve(dir, 'icon.svg'));
// Render each size from the vector so small sizes stay crisp instead of being downscaled.
const render = (size) => sharp(svg, { density: Math.max(1, (72 * size * 2) / 1024) }).resize(size, size).png({ compressionLevel: 9 }).toBuffer();

writeFileSync(resolve(dir, 'icon.png'), await render(1024));

// ICO: classic 32-bit bitmap entries up to 128 px (read by every tool, including the
// NSIS installer), and a PNG-compressed 256 px entry as Windows itself uses.
const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const images = await Promise.all(sizes.map(async (size) => (size >= 256 ? render(size) : bitmapEntry(size))));

/** BITMAPINFOHEADER + bottom-up BGRA pixels + 1-bit AND mask (all zero: alpha decides). */
async function bitmapEntry(size) {
  const { data } = await sharp(await render(size)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const info = Buffer.alloc(40);
  info.writeUInt32LE(40, 0);
  info.writeInt32LE(size, 4);
  info.writeInt32LE(size * 2, 8); // colour + mask height
  info.writeUInt16LE(1, 12);
  info.writeUInt16LE(32, 14);
  info.writeUInt32LE(0, 16); // BI_RGB
  info.writeUInt32LE(size * size * 4, 20);
  const pixels = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const src = (y * size + x) * 4;
      const dst = ((size - 1 - y) * size + x) * 4;
      pixels[dst] = data[src + 2];
      pixels[dst + 1] = data[src + 1];
      pixels[dst + 2] = data[src];
      pixels[dst + 3] = data[src + 3];
    }
  }
  const mask = Buffer.alloc(Math.ceil(size / 32) * 4 * size);
  return Buffer.concat([info, pixels, mask]);
}
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0); // reserved
header.writeUInt16LE(1, 2); // type: icon
header.writeUInt16LE(sizes.length, 4);
let offset = 6 + 16 * sizes.length;
const entries = sizes.map((size, i) => {
  const e = Buffer.alloc(16);
  e.writeUInt8(size >= 256 ? 0 : size, 0); // 0 means 256
  e.writeUInt8(size >= 256 ? 0 : size, 1);
  e.writeUInt8(0, 2); // no palette
  e.writeUInt8(0, 3);
  e.writeUInt16LE(1, 4); // colour planes
  e.writeUInt16LE(32, 6); // bits per pixel
  e.writeUInt32LE(images[i].length, 8);
  e.writeUInt32LE(offset, 12);
  offset += images[i].length;
  return e;
});
writeFileSync(resolve(dir, 'icon.ico'), Buffer.concat([header, ...entries, ...images]));
console.log(`icon.png and icon.ico (${sizes.join(', ')} px) written to ${dir}`);
