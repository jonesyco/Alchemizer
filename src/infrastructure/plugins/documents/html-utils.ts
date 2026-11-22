import { readFile } from 'node:fs/promises';
import { HTMLElement, Node, NodeType, parse, TextNode } from 'node-html-parser';

export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Read a text-based input honouring the encoding the detector found. */
export async function readText(path: string, encoding?: string): Promise<string> {
  const buf = await readFile(path);
  const enc = encoding === 'windows-1252' ? 'windows-1252' : (encoding ?? 'utf-8');
  return new TextDecoder(enc).decode(buf).replace(/^﻿/, '');
}

const PRINT_CSS = `
  :root { color-scheme: light; }
  body { font-family: "Segoe UI", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif; line-height: 1.55; color: #1b1b1f; max-width: 46rem; margin: 2rem auto; padding: 0 1.25rem; }
  h1, h2, h3, h4 { line-height: 1.25; margin: 1.6em 0 0.5em; }
  pre, code { font-family: "Cascadia Code", Consolas, Menlo, monospace; font-size: 0.92em; }
  pre { background: #f4f4f6; padding: 0.8rem 1rem; border-radius: 6px; overflow-x: auto; white-space: pre-wrap; }
  table { border-collapse: collapse; margin: 1rem 0; }
  th, td { border: 1px solid #c9c9d1; padding: 0.35rem 0.6rem; text-align: left; vertical-align: top; }
  th { background: #f0f0f4; }
  img { max-width: 100%; height: auto; }
  blockquote { border-left: 3px solid #c9c9d1; margin: 1rem 0; padding: 0.1rem 1rem; color: #4a4a55; }
  section.slide { page-break-after: always; border-bottom: 1px solid #ddd; padding-bottom: 1rem; }
  @media print { body { margin: 0; max-width: none; } }
`;

/** Wrap a fragment into a complete, self-contained HTML document. */
export function htmlDocument(title: string, body: string): string {
  return `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${escapeHtml(title)}</title>\n<style>${PRINT_CSS}</style>\n</head>\n<body>\n${body}\n</body>\n</html>\n`;
}

/** Returns the <body> contents if the input is a full document, else the input. */
export function bodyOf(html: string): HTMLElement {
  const root = parse(html, { comment: false, blockTextElements: { script: false, style: false, noscript: false, pre: true } });
  return root.querySelector('body') ?? root;
}

export function titleOf(html: string, fallback: string): string {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
  const raw = (m?.[1] || h1?.[1] || fallback).replace(/<[^>]+>/g, '').trim();
  return decodeEntities(raw) || fallback;
}

export function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, '&');
}

const BLOCKS = new Set(['p', 'div', 'section', 'article', 'header', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'tr', 'blockquote', 'pre', 'table', 'ul', 'ol', 'br', 'hr']);

/** Readable plain text from HTML: block elements become line breaks, tables become tab-separated. */
export function htmlToText(html: string): string {
  const out: string[] = [];
  const walk = (n: Node, inPre: boolean) => {
    if (n.nodeType === NodeType.TEXT_NODE) {
      const t = decodeEntities((n as TextNode).rawText);
      out.push(inPre ? t : t.replace(/\s+/g, ' '));
      return;
    }
    if (!(n instanceof HTMLElement)) return;
    const tag = n.rawTagName?.toLowerCase() ?? '';
    if (['script', 'style', 'head', 'noscript', 'template'].includes(tag)) return;
    if (tag === 'br') return void out.push('\n');
    if (tag === 'li') out.push('\n• ');
    if (tag === 'td' || tag === 'th') out.push('\t');
    for (const c of n.childNodes) walk(c, inPre || tag === 'pre');
    if (BLOCKS.has(tag)) out.push('\n');
    if (/^h[1-6]$/.test(tag) || tag === 'p') out.push('\n');
  };
  walk(bodyOf(html), false);
  return (
    out
      .join('')
      .split('\n')
      .map((l) => l.replace(/^\t/, '').replace(/[ \t]+$/g, '').replace(/^ +/, ''))
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim() + '\n'
  );
}

export function textToHtml(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .split(/\n{2,}/)
    .map((para) => `<p>${escapeHtml(para).replace(/\n/g, '<br>\n')}</p>`)
    .join('\n');
}

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const DROP = new Set(['script', 'style', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'noscript', 'template']);

/**
 * Serialise a parsed HTML tree as well-formed XHTML (for EPUB), dropping
 * active content. `rewriteSrc` lets callers relocate images.
 */
export function toXhtml(node: Node, rewriteSrc?: (src: string) => string | null): string {
  if (node.nodeType === NodeType.TEXT_NODE) return escapeXmlText(decodeEntities((node as TextNode).rawText));
  if (!(node instanceof HTMLElement)) return '';
  const tag = node.rawTagName?.toLowerCase();
  const inner = () => node.childNodes.map((c) => toXhtml(c, rewriteSrc)).join('');
  if (!tag) return inner();
  if (DROP.has(tag)) return '';
  const attrs = Object.entries(node.attributes)
    .filter(([k, v]) => /^[a-z][a-z0-9-]*$/i.test(k) && !/^on/i.test(k) && !/^\s*javascript:/i.test(v))
    .map(([k, v]) => {
      let val = v;
      if (k === 'src' && rewriteSrc) {
        const r = rewriteSrc(v);
        if (r === null) return '';
        val = r;
      }
      return ` ${k.toLowerCase()}="${escapeXmlAttr(decodeEntities(val))}"`;
    })
    .join('');
  if (tag === 'img' && rewriteSrc && attrs.indexOf(' src=') === -1) return '';
  if (VOID.has(tag)) return `<${tag}${attrs}/>`;
  return `<${tag}${attrs}>${inner()}</${tag}>`;
}

const escapeXmlText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeXmlAttr = (s: string) => escapeXmlText(s).replace(/"/g, '&quot;');
