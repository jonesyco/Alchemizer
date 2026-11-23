// Generates a small, realistic fixture set: node tests/e2e/make-fixtures.mjs <dir>
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import { Document, Packer, Paragraph, HeadingLevel, TextRun } from 'docx';
import { PDFDocument, StandardFonts } from 'pdf-lib';

const dir = resolve(process.argv[2] ?? 'tests/.tmp/fixtures');
mkdirSync(dir, { recursive: true });
const cover = await sharp({ create: { width: 500, height: 500, channels: 3, background: '#1d3557' } })
  .composite([{ input: Buffer.from('<svg width="500" height="500"><circle cx="250" cy="250" r="170" fill="#e63946"/><circle cx="250" cy="250" r="40" fill="#f1faee"/></svg>') }])
  .jpeg()
  .toBuffer();
writeFileSync(join(dir, 'cover.jpg'), cover);
execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=8', '-i', join(dir, 'cover.jpg'), '-map', '0:a', '-map', '1:v', '-c:a', 'libmp3lame', '-b:a', '192k', '-c:v', 'mjpeg', '-disposition:v', 'attached_pic', '-metadata', 'title=Evening Drive', '-metadata', 'artist=The Converters', '-metadata', 'album=Formats Vol. 1', join(dir, 'Evening Drive.mp3')]);
execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=6', '-f', 'lavfi', '-i', 'sine=frequency=220:duration=6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', '-metadata', 'title=Test Pattern', join(dir, 'Test pattern.mp4')]);
await sharp({ create: { width: 1600, height: 1000, channels: 4, background: { r: 42, g: 157, b: 143, alpha: 0.9 } } })
  .composite([{ input: Buffer.from('<svg width="1600" height="1000"><rect x="200" y="200" width="700" height="500" rx="40" fill="#e9c46a"/><circle cx="1150" cy="520" r="260" fill="#f4a261" fill-opacity=".85"/></svg>') }])
  .png()
  .toFile(join(dir, 'banner.png'));
writeFileSync(join(dir, 'README notes.md'), '# Release notes\n\nThis build adds **batch conversion** and _OCR_.\n\n- Faster audio\n- New formats\n');
writeFileSync(join(dir, 'Short story.md'), '# The Lighthouse\n\n## Evening\n\nThe keeper climbed the stairs as the sun went down. The lamp was cold.\n\n## Morning\n\nBy dawn the fog had lifted, and the boats came home.\n');
writeFileSync(join(dir, 'inventory.csv'), 'sku,item,qty\nA-1,Widget,12\nB-7,Gadget,4\n');
const doc = new Document({ sections: [{ children: [new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun('Quarterly report')] }), new Paragraph({ children: [new TextRun('Revenue grew '), new TextRun({ text: '12%', bold: true }), new TextRun(' over the previous quarter.')] })] }] });
writeFileSync(join(dir, 'Quarterly report.docx'), await Packer.toBuffer(doc));
const pdf = await PDFDocument.create();
const font = await pdf.embedFont(StandardFonts.Helvetica);
for (let i = 1; i <= 2; i++) pdf.addPage().drawText(`Contract page ${i}`, { x: 60, y: 720, size: 22, font });
writeFileSync(join(dir, 'contract.pdf'), await pdf.save());
console.log(dir);
