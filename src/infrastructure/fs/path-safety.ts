import { isAbsolute, relative, resolve } from 'node:path';
import { ConversionError } from '../../core/domain/errors';

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

/**
 * Makes a user- or file-derived name safe to use as a single path segment:
 * no separators, no "..", no control or shell-special characters, no Windows
 * reserved device names, bounded length.
 */
export function sanitizeFileName(name: string, fallback = 'output'): string {
  let s = name
    .normalize('NFC')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '_')
    .replace(/^\.+/, '') // no hidden files / ".." segments
    .replace(/[. ]+$/, '') // Windows strips trailing dots/spaces, which breaks collision checks
    .trim();
  if (WINDOWS_RESERVED.test(s)) s = `_${s}`;
  if (s.length > 180) s = s.slice(0, 180);
  return s || fallback;
}

export function sanitizeExtension(ext: string): string {
  const s = ext.replace(/^\./, '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!s) throw new ConversionError('INVALID_OPTIONS', `Invalid file extension "${ext}"`);
  return s.slice(0, 10);
}

/** Throws PATH_TRAVERSAL unless `child` resolves to a location inside `parent`. */
export function assertInside(parent: string, child: string): string {
  const p = resolve(parent);
  const c = resolve(child);
  const rel = relative(p, c);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new ConversionError('PATH_TRAVERSAL', 'Refusing to write outside the output folder.', `${c} is not inside ${p}`);
  }
  return c;
}
