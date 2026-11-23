import { describe, expect, it } from 'vitest';
import { assertInside, sanitizeFileName } from '@infra/fs/path-safety';
import { validateManifest } from '@infra/plugins/manifest/manifest-plugin';
import { sniff } from '@infra/detection/magic-detector';
import { parseRanges } from '@infra/pdf/pdf-toolkit';
import { encodeIco, readIcoDirectory } from '@infra/plugins/image/ico';
import { rtfToText, htmlToRtf } from '@infra/plugins/documents/rtf';
import { join } from 'node:path';

describe('sanitizeFileName', () => {
  it.each([
    ['../../etc/passwd', '_.._etc_passwd'],
    ['..\\..\\Windows\\win.ini', '_.._Windows_win.ini'],
    ['CON', '_CON'],
    ['nul.txt', '_nul.txt'],
    ['report. ', 'report'],
    ['a<b>c:d"e|f?g*h', 'a_b_c_d_e_f_g_h'],
    ['', 'output'],
    ['...', 'output'],
  ])('%j → %j', (input, expected) => {
    expect(sanitizeFileName(input)).toBe(expected);
  });

  it('bounds length', () => expect(sanitizeFileName('x'.repeat(500)).length).toBe(180));
});

describe('assertInside', () => {
  const root = join('/tmp', 'out');
  it('allows children', () => expect(() => assertInside(root, join(root, 'a.txt'))).not.toThrow());
  it('blocks traversal', () => expect(() => assertInside(root, join(root, '..', 'a.txt'))).toThrow(/outside/));
  it('blocks the root itself', () => expect(() => assertInside(root, root)).toThrow());
});

describe('manifest validation', () => {
  const base = { schemaVersion: 1, id: 'x-tool', name: 'X', category: 'image', command: 'xtool', conversions: [{ from: ['png'], to: ['jpg'], args: ['{input}', '{output}'] }] };
  it('accepts a valid manifest', () => expect(validateManifest(base, 't').id).toBe('x-tool'));
  it.each(['cmd.exe', 'powershell', 'bash', 'python3', 'node', '/usr/bin/env', 'C:\\Windows\\System32\\mshta.exe'])('refuses interpreter %s', (command) => {
    expect(() => validateManifest({ ...base, command }, 't')).toThrow(/interpreter/);
  });
  it('refuses unknown placeholders', () => {
    expect(() => validateManifest({ ...base, conversions: [{ from: ['png'], to: ['jpg'], args: ['{input}', '{output}', '{env}'] }] }, 't')).toThrow(/placeholder/);
  });
  it('requires input and output placeholders', () => {
    expect(() => validateManifest({ ...base, conversions: [{ from: ['png'], to: ['jpg'], args: ['{input}'] }] }, 't')).toThrow(/\{output\}/);
  });
});

describe('magic sniffing', () => {
  const b = (...parts: (string | number[])[]) => Buffer.concat(parts.map((p) => (typeof p === 'string' ? Buffer.from(p, 'latin1') : Buffer.from(p))));
  it.each([
    [b([0xff, 0xd8, 0xff, 0xe0]), 'jpg'],
    [b('\x89PNG\r\n\x1a\n'), 'png'],
    [b('RIFF', [0, 0, 0, 0], 'WEBP'), 'webp'],
    [b('RIFF', [0, 0, 0, 0], 'WAVE'), 'wav'],
    [b([0, 0, 0, 0x1c], 'ftypavif'), 'avif'],
    [b([0, 0, 0, 0x18], 'ftypheic'), 'heic'],
    [b([0, 0, 0, 0x20], 'ftypM4A '), 'm4a'],
    [b([0, 0, 0, 0x20], 'ftypM4B '), 'm4b'],
    [b('fLaC', [0, 0, 0, 0]), 'flac'],
    [b('OggS', [0, 2], ' '.repeat(22), 'OpusHead'), 'opus'],
    [b('MThd', [0, 0, 0, 6]), 'midi'],
    [b('%PDF-1.7\n'), 'pdf'],
    [b('{\\rtf1\\ansi'), 'rtf'],
    [b('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), 'svg'],
    [b('<!DOCTYPE html><html></html>'), 'html'],
    [b([0, 0, 0, 0x20], 'ftypisom'), 'mp4'],
    [b([0, 0, 0, 0x14], 'ftypqt  '), 'mov'],
    [b([0, 0, 0, 0x18], 'ftyp3gp4'), '3gp'],
    [b([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x82, 0x84], 'webm'), 'webm'],
    [b([0x1a, 0x45, 0xdf, 0xa3, 0xa3, 0x42, 0x82, 0x88], 'matroska'), 'mkv'],
    [b('RIFF', [0, 0, 0, 0], 'AVI LIST'), 'avi'],
    [b('FLV', [1, 5, 0, 0, 0, 9]), 'flv'],
    [b([0, 0, 1, 0xba, 0x44, 0, 4]), 'mpeg'],
    [b('OggS', [0, 2], ' '.repeat(22), 'theora'), 'ogv'],
  ])('%#: detects %s', (buf, fmt) => {
    expect(sniff(buf)?.format).toBe(fmt);
  });

  it('keeps an audio extension on generic ISO brands as m4a', () => {
    expect(sniff(b([0, 0, 0, 0x20], 'ftypisom'), 'm4a')?.format).toBe('m4a');
  });

  it('treats .m4b files as audiobooks whatever their brand', () => {
    expect(sniff(b([0, 0, 0, 0x20], 'ftypisom'), 'm4b')?.format).toBe('m4b');
    expect(sniff(b([0, 0, 0, 0x20], 'ftypM4A '), 'm4b')?.format).toBe('m4b');
  });

  it('recognises MPEG-TS by repeated sync bytes', () => {
    const ts = Buffer.alloc(188 * 6, 0xff);
    for (let i = 0; i < 6; i++) ts[i * 188] = 0x47;
    expect(sniff(ts)?.format).toBe('ts');
  });
});

describe('page ranges', () => {
  it('parses lists and open ranges', () => expect(parseRanges('1-2, 4, 6-', 7)).toEqual([[0, 1], [3], [5, 6]]));
  it('splits each page', () => expect(parseRanges('each', 3)).toEqual([[0], [1], [2]]));
  it('rejects out-of-range', () => expect(() => parseRanges('0-2', 3)).toThrow());
});

describe('ICO encoder', () => {
  it('writes a valid directory', () => {
    const ico = encodeIco([{ size: 16, png: Buffer.alloc(10) }, { size: 256, png: Buffer.alloc(20) }]);
    expect(readIcoDirectory(ico)).toEqual([
      { width: 16, height: 16, bytes: 10, offset: 38 },
      { width: 256, height: 256, bytes: 20, offset: 48 },
    ]);
  });
});

describe('RTF', () => {
  it('round-trips text including non-ASCII', () => {
    const rtf = htmlToRtf('<h1>Héllo</h1><p>Plain <b>bold</b> — “quotes” 😀</p><ul><li>one</li><li>two</li></ul>');
    const text = rtfToText(rtf);
    expect(text).toContain('Héllo');
    expect(text).toContain('Plain bold — “quotes” 😀');
    expect(text).toMatch(/one[\s\S]*two/);
  });
  it('skips font tables and hidden destinations', () => {
    expect(rtfToText('{\\rtf1{\\fonttbl{\\f0 Arial;}}{\\*\\generator Foo;}Hello\\par World}').trim()).toBe('Hello\nWorld');
  });
});
