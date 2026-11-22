/**
 * Minimal ICO container writer. Modern ICO files may embed PNG images
 * directly (Vista+), which keeps this tiny and preserves alpha.
 */
export function encodeIco(images: { size: number; png: Buffer }[]): Buffer {
  if (images.length === 0 || images.length > 255) throw new Error('ICO needs 1–255 images');
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(images.length, 4);

  const dir = Buffer.alloc(16 * images.length);
  let offset = 6 + dir.length;
  images.forEach((img, i) => {
    if (img.size < 1 || img.size > 256) throw new Error(`Invalid icon size ${img.size}`);
    const o = i * 16;
    dir.writeUInt8(img.size === 256 ? 0 : img.size, o); // 0 means 256
    dir.writeUInt8(img.size === 256 ? 0 : img.size, o + 1);
    dir.writeUInt8(0, o + 2); // palette colours
    dir.writeUInt8(0, o + 3); // reserved
    dir.writeUInt16LE(1, o + 4); // colour planes
    dir.writeUInt16LE(32, o + 6); // bits per pixel
    dir.writeUInt32LE(img.png.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += img.png.length;
  });
  return Buffer.concat([header, dir, ...images.map((i) => i.png)]);
}

/** Returns the embedded images' sizes, for tests and verification. */
export function readIcoDirectory(buf: Buffer): { width: number; height: number; bytes: number; offset: number }[] {
  if (buf.readUInt16LE(2) !== 1) throw new Error('Not an icon file');
  const count = buf.readUInt16LE(4);
  return Array.from({ length: count }, (_, i) => {
    const o = 6 + i * 16;
    return { width: buf.readUInt8(o) || 256, height: buf.readUInt8(o + 1) || 256, bytes: buf.readUInt32LE(o + 8), offset: buf.readUInt32LE(o + 12) };
  });
}
