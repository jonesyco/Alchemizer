import { HTMLElement, Node, NodeType, TextNode } from 'node-html-parser';
import { bodyOf, decodeEntities, escapeHtml } from './html-utils';

// ── RTF reader ───────────────────────────────────────────────────────────────

interface Run {
  text: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
}

/** Destinations whose content is not body text. */
const SKIP_DESTINATIONS = new Set(['fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'header', 'footer', 'headerl', 'headerr', 'footerl', 'footerr', 'listtable', 'listoverridetable', 'rsidtbl', 'generator', 'xmlnstbl', 'themedata', 'colorschememapping', 'latentstyles', 'datastore', 'object', 'fldinst', 'filetbl', 'revtbl']);

/**
 * Pragmatic RTF parser: paragraphs and bold/italic/underline runs, Unicode
 * and code-page escapes. Tables become tab-separated lines; images are dropped.
 */
export function parseRtf(rtf: string): Run[][] {
  const paragraphs: Run[][] = [[]];
  type State = { bold: boolean; italic: boolean; underline: boolean; skip: boolean; uc: number };
  const stack: State[] = [];
  let st: State = { bold: false, italic: false, underline: false, skip: false, uc: 1 };
  let pendingSkip = 0; // chars to skip after \uN
  const cp1252 = new TextDecoder('windows-1252');

  const emit = (text: string) => {
    if (st.skip || !text) return;
    const para = paragraphs[paragraphs.length - 1]!;
    const last = para[para.length - 1];
    if (last && last.bold === st.bold && last.italic === st.italic && last.underline === st.underline) last.text += text;
    else para.push({ text, bold: st.bold, italic: st.italic, underline: st.underline });
  };

  let i = 0;
  let groupStart = false;
  while (i < rtf.length) {
    const ch = rtf[i]!;
    if (ch === '{') {
      stack.push(st);
      st = { ...st };
      groupStart = true;
      i++;
      continue;
    }
    if (ch === '}') {
      st = stack.pop() ?? st;
      i++;
      continue;
    }
    if (ch === '\\') {
      const next = rtf[i + 1];
      if (next === '\\' || next === '{' || next === '}') {
        if (pendingSkip > 0) pendingSkip--;
        else emit(next);
        i += 2;
        continue;
      }
      if (next === "'") {
        const byte = parseInt(rtf.slice(i + 2, i + 4), 16);
        if (pendingSkip > 0) pendingSkip--;
        else if (!Number.isNaN(byte)) emit(cp1252.decode(new Uint8Array([byte])));
        i += 4;
        continue;
      }
      if (next === '*') {
        st.skip = true; // {\*\destination ...} is ignorable
        i += 2;
        continue;
      }
      if (next === '~') {
        emit('\u00a0');
        i += 2;
        continue;
      }
      if (next === '-' || next === '_') {
        i += 2;
        continue;
      }
      const m = /^\\([a-zA-Z]+)(-?\d+)? ?/.exec(rtf.slice(i, i + 40));
      if (!m) {
        i++;
        continue;
      }
      const word = m[1]!;
      const param = m[2] !== undefined ? Number(m[2]) : undefined;
      i += m[0].length;
      if (groupStart && SKIP_DESTINATIONS.has(word)) st.skip = true;
      groupStart = false;
      switch (word) {
        case 'par':
        case 'sect':
        case 'page':
          if (!st.skip) paragraphs.push([]);
          break;
        case 'line':
          emit('\n');
          break;
        case 'tab':
        case 'cell':
          emit('\t');
          break;
        case 'row':
          if (!st.skip) paragraphs.push([]);
          break;
        case 'b':
          st.bold = param !== 0;
          break;
        case 'i':
          st.italic = param !== 0;
          break;
        case 'ul':
          st.underline = param !== 0;
          break;
        case 'ulnone':
          st.underline = false;
          break;
        case 'plain':
          st.bold = st.italic = st.underline = false;
          break;
        case 'uc':
          st.uc = param ?? 1;
          break;
        case 'u':
          if (param !== undefined) emit(String.fromCharCode(param < 0 ? param + 65536 : param));
          pendingSkip = st.uc;
          break;
        case 'bullet':
          emit('•');
          break;
        case 'emdash':
          emit('—');
          break;
        case 'endash':
          emit('–');
          break;
        case 'lquote':
          emit('‘');
          break;
        case 'rquote':
          emit('’');
          break;
        case 'ldblquote':
          emit('“');
          break;
        case 'rdblquote':
          emit('”');
          break;
      }
      continue;
    }
    groupStart = false;
    if (ch === '\r' || ch === '\n') {
      i++;
      continue;
    }
    if (pendingSkip > 0) {
      pendingSkip--;
      i++;
      continue;
    }
    emit(ch);
    i++;
  }
  return paragraphs.filter((p, idx) => p.length > 0 || (idx > 0 && idx < paragraphs.length - 1));
}

export function rtfToText(rtf: string): string {
  return parseRtf(rtf).map((p) => p.map((r) => r.text).join('')).join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

export function rtfToHtml(rtf: string): string {
  return parseRtf(rtf)
    .map((p) => {
      const inner = p
        .map((r) => {
          let t = escapeHtml(r.text).replace(/\n/g, '<br>');
          if (r.underline) t = `<u>${t}</u>`;
          if (r.italic) t = `<em>${t}</em>`;
          if (r.bold) t = `<strong>${t}</strong>`;
          return t;
        })
        .join('');
      return inner.trim() ? `<p>${inner}</p>` : '';
    })
    .filter(Boolean)
    .join('\n');
}

// ── RTF writer ───────────────────────────────────────────────────────────────

const rtfEscape = (s: string) =>
  [...s]
    .map((c) => {
      const code = c.codePointAt(0)!;
      if (c === '\\' || c === '{' || c === '}') return `\\${c}`;
      if (c === '\n') return '\\line ';
      if (c === '\t') return '\\tab ';
      if (code < 0x80) return c;
      // RTF \u takes a signed 16-bit value; astral chars need surrogate pairs.
      if (code > 0xffff) {
        const hi = Math.floor((code - 0x10000) / 0x400) + 0xd800;
        const lo = ((code - 0x10000) % 0x400) + 0xdc00;
        return `\\u${hi - 65536}?\\u${lo - 65536}?`;
      }
      return `\\u${code > 32767 ? code - 65536 : code}?`;
    })
    .join('');

const HEADING_SIZE: Record<string, number> = { h1: 36, h2: 30, h3: 26, h4: 24, h5: 22, h6: 22 };

export function htmlToRtf(html: string): string {
  const out: string[] = ['{\\rtf1\\ansi\\ansicpg1252\\deff0\\uc1{\\fonttbl{\\f0\\fswiss Arial;}{\\f1\\fmodern Courier New;}}\\f0\\fs22\n'];
  const inline = (n: Node): string => {
    if (n.nodeType === NodeType.TEXT_NODE) return rtfEscape(decodeEntities((n as TextNode).rawText).replace(/\s+/g, ' '));
    if (!(n instanceof HTMLElement)) return '';
    const tag = n.rawTagName?.toLowerCase() ?? '';
    const inner = n.childNodes.map(inline).join('');
    switch (tag) {
      case 'strong':
      case 'b':
        return `{\\b ${inner}}`;
      case 'em':
      case 'i':
        return `{\\i ${inner}}`;
      case 'u':
        return `{\\ul ${inner}}`;
      case 'code':
        return `{\\f1 ${inner}}`;
      case 'br':
        return '\\line ';
      case 'script':
      case 'style':
        return '';
      default:
        return inner;
    }
  };
  const block = (n: Node, listDepth = 0): void => {
    if (n.nodeType === NodeType.TEXT_NODE) {
      const t = (n as TextNode).rawText.trim();
      if (t) out.push(`{\\pard ${rtfEscape(decodeEntities(t))}\\par}\n`);
      return;
    }
    if (!(n instanceof HTMLElement)) return;
    const tag = n.rawTagName?.toLowerCase() ?? '';
    if (HEADING_SIZE[tag]) return void out.push(`{\\pard\\sb240\\sa120\\b\\fs${HEADING_SIZE[tag]} ${n.childNodes.map(inline).join('')}\\par}\n`);
    if (tag === 'p') return void out.push(`{\\pard\\sa120 ${n.childNodes.map(inline).join('')}\\par}\n`);
    if (tag === 'pre') return void out.push(`{\\pard\\f1\\fs20 ${rtfEscape(decodeEntities(n.text))}\\par}\n`);
    if (tag === 'blockquote') return void out.push(`{\\pard\\li720\\i ${n.childNodes.map(inline).join('')}\\par}\n`);
    if (tag === 'ul' || tag === 'ol') {
      let k = 0;
      for (const li of n.childNodes) {
        if (!(li instanceof HTMLElement) || li.rawTagName?.toLowerCase() !== 'li') continue;
        k++;
        const marker = tag === 'ol' ? `${k}.` : '\\bullet';
        const own = li.childNodes.filter((c) => !(c instanceof HTMLElement && ['ul', 'ol'].includes(c.rawTagName?.toLowerCase() ?? '')));
        out.push(`{\\pard\\li${360 * (listDepth + 1)}\\fi-360 ${marker}\\tab ${own.map(inline).join('')}\\par}\n`);
        for (const c of li.childNodes) if (c instanceof HTMLElement && ['ul', 'ol'].includes(c.rawTagName?.toLowerCase() ?? '')) block(c, listDepth + 1);
      }
      return;
    }
    if (tag === 'tr') return void out.push(`{\\pard ${n.querySelectorAll('td,th').map((c) => c.childNodes.map(inline).join('')).join('\\tab ')}\\par}\n`);
    if (tag === 'hr') return void out.push('{\\pard\\brdrb\\brdrs\\brdrw10\\brsp20 \\par}\n');
    if (['script', 'style', 'head'].includes(tag)) return;
    for (const c of n.childNodes) block(c, listDepth);
  };
  block(bodyOf(html));
  out.push('}');
  return out.join('');
}
