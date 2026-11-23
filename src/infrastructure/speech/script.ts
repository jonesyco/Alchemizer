import { HTMLElement, NodeType, type Node, type TextNode } from 'node-html-parser';
import { bodyOf, decodeEntities, titleOf } from '../plugins/documents/html-utils';

/**
 * Turning a document into something worth listening to.
 *
 * Documents are parsed into a script of chapters and blocks (headings and
 * paragraphs), cleaned of things that read badly aloud (page numbers, running
 * headers, URLs, footnote markers), then cut into chunks small enough for the
 * voice model. Everything here is pure and synchronous, so it is unit-tested
 * without the model.
 */

export interface SpeechBlock {
  readonly kind: 'heading' | 'paragraph';
  readonly text: string;
}

export interface SpeechChapter {
  readonly title: string;
  readonly blocks: readonly SpeechBlock[];
}

export interface SpeechScript {
  readonly title: string;
  readonly chapters: readonly SpeechChapter[];
}

/** One call to the voice model, plus the silence that follows it. */
export interface SpeechUnit {
  readonly text: string;
  readonly chapter: number;
  readonly pauseAfterMs: number;
}

// ── HTML (also Markdown, DOCX and EPUB, which arrive as HTML) ───────────────

const SKIP = new Set(['script', 'style', 'head', 'noscript', 'template', 'pre', 'svg', 'math', 'img', 'figure', 'nav', 'button', 'select', 'iframe', 'object', 'audio', 'video', 'canvas']);
const BLOCK = new Set(['p', 'div', 'section', 'article', 'main', 'header', 'footer', 'aside', 'li', 'dd', 'dt', 'blockquote', 'figcaption', 'caption', 'address', 'ul', 'ol', 'dl', 'hr', 'body']);

interface RawBlock {
  kind: 'heading' | 'paragraph' | 'break';
  level?: number;
  text: string;
}

export function scriptFromHtml(html: string, fallbackTitle: string): SpeechScript {
  const raw: RawBlock[] = [];
  let buf = '';
  const flush = () => {
    const t = collapse(buf);
    if (t) raw.push({ kind: 'paragraph', text: t });
    buf = '';
  };

  const walk = (n: Node) => {
    if (n.nodeType === NodeType.TEXT_NODE) {
      buf += decodeEntities((n as TextNode).rawText);
      return;
    }
    if (!(n instanceof HTMLElement)) return;
    const tag = n.rawTagName?.toLowerCase() ?? '';
    if (SKIP.has(tag)) return;
    if (tag === 'br') return void (buf += ' ');
    // Footnote references: <sup>12</sup>, <sup>[a]</sup>, <a href="#fn1">1</a>
    if ((tag === 'sup' || tag === 'a') && /^\s*\[?[\da-z*†‡]{1,3}\]?\s*$/i.test(n.text) && (tag === 'sup' || /^#/.test(n.getAttribute('href') ?? ''))) return;
    if (/^h[1-6]$/.test(tag)) {
      flush();
      const t = collapse(decodeEntities(n.text));
      if (t) raw.push({ kind: 'heading', level: Number(tag[1]), text: t });
      return;
    }
    if (tag === 'table') {
      flush();
      for (const row of n.querySelectorAll('tr')) {
        const cells = row.querySelectorAll('th,td').map((c) => collapse(decodeEntities(c.text))).filter(Boolean);
        if (cells.length) raw.push({ kind: 'paragraph', text: endSentence(cells.join(', ')) });
      }
      return;
    }
    const isChapter = tag === 'section' && /\bchapter\b/.test(n.getAttribute('class') ?? '');
    const isBlock = BLOCK.has(tag);
    if (isBlock) flush();
    if (isChapter) raw.push({ kind: 'break', text: '' });
    for (const c of n.childNodes) walk(c);
    if (isBlock) flush();
  };
  walk(bodyOf(html));
  flush();
  return assemble(raw, titleOf(html, fallbackTitle));
}

/**
 * Groups blocks into chapters. The chapter level is the highest heading level
 * that occurs more than once, so a document with one <h1> title and several
 * <h2> sections gets chapters at <h2>. EPUB spine items always start a chapter.
 */
function assemble(raw: RawBlock[], title: string): SpeechScript {
  const counts = new Map<number, number>();
  for (const b of raw) if (b.kind === 'heading') counts.set(b.level!, (counts.get(b.level!) ?? 0) + 1);
  const levels = [...counts.keys()].sort((a, b) => a - b);
  const chapterLevel = levels.find((l) => counts.get(l)! >= 2) ?? 0;

  type Draft = { title: string; blocks: SpeechBlock[] };
  const chapters: Draft[] = [];
  let pendingBreak = false;

  for (const b of raw) {
    if (b.kind === 'break') {
      pendingBreak = true;
      continue;
    }
    const startsChapter = b.kind === 'heading' && chapterLevel > 0 && b.level! <= chapterLevel;
    let current = chapters[chapters.length - 1];
    if (!current || ((startsChapter || pendingBreak) && current.blocks.length > 0)) {
      current = { title: '', blocks: [] };
      chapters.push(current);
    }
    pendingBreak = false;
    current.blocks.push({ kind: b.kind === 'heading' ? 'heading' : 'paragraph', text: b.text });
    if (b.kind === 'heading' && !current.title) current.title = b.text;
  }
  return finish(chapters, title);
}

/**
 * Drops empty chapters, folds heading-only chapters ("Part One" directly
 * followed by "Chapter 1") into the next one, and names untitled chapters.
 */
function finish(chapters: { title: string; blocks: SpeechBlock[] }[], title: string): SpeechScript {
  const out: { title: string; blocks: SpeechBlock[] }[] = [];
  let carry: SpeechBlock[] = [];
  for (const ch of chapters) {
    const readable = ch.blocks.filter((b) => speakable(b.text));
    if (readable.length === 0) continue;
    if (!readable.some((b) => b.kind === 'paragraph')) {
      carry = [...carry, ...readable];
      continue;
    }
    out.push({ title: ch.title, blocks: [...carry, ...readable] });
    carry = [];
  }
  if (carry.length) {
    if (out.length) out[out.length - 1]!.blocks.push(...carry);
    else out.push({ title: '', blocks: carry });
  }
  out.forEach((ch, i) => {
    if (!ch.title) ch.title = i === 0 ? title : `Part ${i + 1}`;
  });
  return { title, chapters: out };
}

// ── Plain text (TXT, and PDF text from pdf.js or OCR) ──────────────────────

const CHAPTER_LINE = /^(?:(?:chapter|part|book|section|act)\s+(?:[\dIVXLC]+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|[a-z]+-[a-z]+)\b[^.!?]{0,70}|prologue|epilogue|introduction|preface|foreword|afterword|conclusion|appendix(?:\s+[A-Z\d]+)?|acknowledge?ments)\s*[:.]?$/i;
const PAGE_NUMBER = /^(?:page\s*)?(?:\d{1,4}|[ivxlc]{1,7})(?:\s*(?:of|\/)\s*\d{1,4})?$/i;

export function scriptFromText(text: string, fallbackTitle: string): SpeechScript {
  const lines = removePageFurniture(text.replace(/\r\n?/g, '\n'));
  const raw: RawBlock[] = [];
  let para: string[] = [];
  const lengths = lines.map((l) => l.trim().length).filter((n) => n > 0).sort((a, b) => a - b);
  const typical = lengths[Math.floor(lengths.length * 0.75)] ?? 80;

  const flush = () => {
    const t = joinLines(para);
    if (t) raw.push({ kind: 'paragraph', text: t });
    para = [];
  };

  for (const line of lines) {
    const t = line.trim();
    if (!t) {
      flush();
      continue;
    }
    if (t.length <= 80 && CHAPTER_LINE.test(t)) {
      flush();
      raw.push({ kind: 'heading', level: 1, text: t.replace(/[:.]$/, '') });
      continue;
    }
    para.push(t);
    // pdf.js rarely emits blank lines between paragraphs. A short line that
    // ends a sentence is the next best signal.
    if (/[.!?:"”’)]$/.test(t) && t.length < typical * 0.7) flush();
  }
  flush();
  // A text file has no markup for its title; use the file name.
  return assemble(raw, fallbackTitle);
}

/** Removes running headers/footers and page numbers from form-feed separated pages. */
export function removePageFurniture(text: string): string[] {
  const pages = text.split('\f');
  if (pages.length < 3) return pages.join('\n').split('\n').filter((l) => !PAGE_NUMBER.test(l.trim()) || l.trim().length === 0);

  const key = (l: string) => l.trim().toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ');
  // Headers and footers sit on the first and last lines; look one line further in on fuller pages.
  const edges = (lines: string[]) => {
    const idx = lines.map((l, i) => (l.trim() ? i : -1)).filter((i) => i >= 0);
    const depth = idx.length >= 6 ? 2 : 1;
    return idx.length <= 2 * depth ? idx.slice(0, 1).concat(idx.slice(-1)) : [...idx.slice(0, depth), ...idx.slice(-depth)];
  };
  const pageLines = pages.map((p) => p.split('\n'));
  const freq = new Map<string, number>();
  for (const lines of pageLines) {
    for (const k of new Set(edges(lines).map((i) => key(lines[i]!)))) freq.set(k, (freq.get(k) ?? 0) + 1);
  }
  const threshold = Math.max(3, Math.ceil(pages.length * 0.4));
  const out: string[] = [];
  for (const lines of pageLines) {
    const edge = new Set(edges(lines));
    lines.forEach((l, i) => {
      if (edge.has(i) && (PAGE_NUMBER.test(l.trim()) || (freq.get(key(l)) ?? 0) >= threshold)) return;
      out.push(l);
    });
  }
  return out;
}

/** Joins wrapped lines, repairing words hyphenated across a line break. */
function joinLines(lines: string[]): string {
  let s = '';
  for (const l of lines) {
    if (!s) s = l;
    else if (/[A-Za-z]-$/.test(s) && /^[a-z]/.test(l)) s = s.slice(0, -1) + l;
    else s += ' ' + l;
  }
  return collapse(s);
}

// ── Cleaning ───────────────────────────────────────────────────────────────

/** Rewrites things the voice would otherwise read badly. */
export function normalizeForSpeech(text: string): string {
  return collapse(
    text
      .normalize('NFKC')
      .replace(/[­​-‏⁠﻿]/g, '')
      .replace(/\bhttps?:\/\/(?:www\.)?([^/\s]+)[^\s)\]]*/gi, '$1')
      .replace(/\bwww\.([^/\s]+)[^\s)\]]*/gi, '$1')
      .replace(/\b([\w.+-]+)@([\w-]+(?:\.[\w-]+)+)\b/g, (_, user: string, host: string) => `${user} at ${host.replace(/\./g, ' dot ')}`)
      .replace(/\[(?:\d{1,3}(?:[,–-]\s*\d{1,3})*|[a-z]|citation needed)\]/gi, '')
      .replace(/\s&\s/g, ' and ')
      .replace(/(\d)\s?%/g, '$1 percent')
      .replace(/§\s?/g, 'section ')
      .replace(/\p{Extended_Pictographic}/gu, '')
      .replace(/^[\s•▪◦●○■□➢►▶·*-]+(?=\S)/, '')
      .replace(/\s*([.!?,;:])(?:\s*\1)+/g, '$1'),
  );
}

const collapse = (s: string) => s.replace(/\s+/g, ' ').trim();
const endSentence = (s: string) => (/[.!?:]$/.test(s) ? s : `${s}.`);
const speakable = (s: string) => /[\p{L}\p{N}]/u.test(s);

// ── Sentences and chunks ───────────────────────────────────────────────────

const ABBREVIATIONS = new Set(['mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st', 'mt', 'vs', 'etc', 'e.g', 'i.e', 'cf', 'fig', 'figs', 'no', 'nos', 'vol', 'pp', 'p', 'ch', 'ed', 'eds', 'inc', 'ltd', 'co', 'corp', 'dept', 'univ', 'gen', 'col', 'lt', 'sgt', 'capt', 'gov', 'sen', 'rep', 'rev', 'approx', 'est', 'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec', 'a.m', 'p.m', 'u.s', 'u.k']);

export function splitSentences(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  const re = /([.!?…]+)(["'”’)\]]*)\s+/g;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const end = m.index + m[1]!.length + m[2]!.length;
    const before = text.slice(start, m.index);
    const word = /([\p{L}.]+)$/u.exec(before)?.[1]?.toLowerCase() ?? '';
    const next = text[re.lastIndex] ?? '';
    if (m[1] === '.' && (ABBREVIATIONS.has(word) || /^\p{L}$/u.test(word))) continue;
    if (m[1] === '.' && /\p{Ll}/u.test(next)) continue;
    out.push(text.slice(start, end).trim());
    start = re.lastIndex;
  }
  const rest = text.slice(start).trim();
  if (rest) out.push(rest);
  return out.filter(Boolean);
}

/**
 * Packs sentences into chunks of at most `max` characters. The model has a
 * 510-token context; 260 characters leaves room for numbers that expand
 * ("$12.50" → "twelve dollars and fifty cents").
 */
export function chunkText(text: string, max = 260): string[] {
  const pieces = splitSentences(text).flatMap((s) => (s.length <= max ? [s] : splitLong(s, max)));
  const chunks: string[] = [];
  let cur = '';
  for (const p of pieces) {
    if (cur && cur.length + 1 + p.length > max) {
      chunks.push(cur);
      cur = p;
    } else cur = cur ? `${cur} ${p}` : p;
  }
  if (cur) chunks.push(cur);
  return chunks;
}

/** Splits an over-long sentence at clause punctuation, then at spaces. */
function splitLong(s: string, max: number): string[] {
  const out: string[] = [];
  let rest = s;
  while (rest.length > max) {
    const window = rest.slice(0, max);
    let cut = Math.max(window.lastIndexOf(', '), window.lastIndexOf('; '), window.lastIndexOf(': '), window.lastIndexOf(' — '), window.lastIndexOf(' – '));
    if (cut < max * 0.4) cut = window.lastIndexOf(' ');
    if (cut <= 0) cut = max;
    out.push(rest.slice(0, cut + 1).trim());
    rest = rest.slice(cut + 1).trim();
  }
  if (rest) out.push(rest);
  return out;
}

/** The whole job as a flat list of model calls, with natural pauses between them. */
export function planUnits(script: SpeechScript, speed = 1): SpeechUnit[] {
  const scale = 1 / Math.max(0.5, speed);
  const units: SpeechUnit[] = [];
  script.chapters.forEach((ch, ci) => {
    ch.blocks.forEach((b, bi) => {
      const lastBlock = bi === ch.blocks.length - 1;
      const text = normalizeForSpeech(b.kind === 'heading' ? endSentence(b.text) : b.text);
      const chunks = chunkText(text).filter(speakable);
      chunks.forEach((c, k) => {
        const lastChunk = k === chunks.length - 1;
        const pause = !lastChunk ? 150 : lastBlock ? 1400 : b.kind === 'heading' ? 750 : 500;
        units.push({ text: c, chapter: ci, pauseAfterMs: Math.round(pause * scale) });
      });
    });
  });
  return units;
}

export function wordCount(text: string): number {
  return (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;
}
