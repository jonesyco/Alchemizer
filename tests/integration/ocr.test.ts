import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { TesseractOcr } from '@infra/ocr/tesseract-ocr';

// Opt-in: first run downloads ~10 MB of language data. ALCHEMIZER_TEST_OCR=1 npm test
describe.runIf(process.env['ALCHEMIZER_TEST_OCR'] === '1')('OCR (tesseract.js)', () => {
  it('recognises text in an image and writes a searchable PDF', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'alchemizer-ocr-'));
    try {
      const img = join(dir, 'scan.png');
      await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1400" height="300"><rect width="100%" height="100%" fill="white"/><text x="60" y="180" font-family="Arial" font-size="90" fill="black">Invoice number 4821</text></svg>'))
        .png()
        .toFile(img);
      const ocr = new TesseractOcr(join(tmpdir(), 'alchemizer-tessdata-cache'));
      const pdfOut = join(dir, 'out.pdf');
      const text = await ocr.recognize([img], 'eng', { pdfOut });
      expect(text).toMatch(/Invoice number 4821/);
      expect((await PDFDocument.load(await readFile(pdfOut))).getPageCount()).toBe(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 180_000);
});
