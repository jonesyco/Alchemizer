import { readFile } from 'node:fs/promises';
import { posix } from 'node:path';
import { randomUUID } from 'node:crypto';
import JSZip from 'jszip';
import sharp from 'sharp';
import {
  AlignmentType,
  Document,
  ExternalHyperlink,
  HeadingLevel,
  ImageRun,
  LevelFormat,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
  type ParagraphChild,
} from 'docx';
import { HTMLElement, Node, NodeType, parse, TextNode } from 'node-html-parser';
import { ConversionError } from '../../../core/domain/errors';
import { bodyOf, decodeEntities, escapeHtml, titleOf, toXhtml } from './html-utils';

/** Zip bombs: refuse archives that would inflate beyond this. */
const MAX_UNCOMPRESSED = 1024 * 1024 * 1024;

export async function loadZip(path: string): Promise<JSZip> {
  try {
    const zip = await JSZip.loadAsync(await readFile(path));
    let total = 0;
    zip.forEach((_p, f) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      total += ((f as any)._data?.uncompressedSize as number | undefined) ?? 0;
    });
    if (total > MAX_UNCOMPRESSED) throw new ConversionError('INPUT_TOO_LARGE', 'The archive expands to more than 1 GB; refusing to open it.');
    return zip;
  } catch (err) {
    if (err instanceof ConversionError) throw err;
    throw new ConversionError('CORRUPT_INPUT', 'The file is not a valid ZIP-based document.', (err as Error).message);
  }
}

// ── EPUB → HTML ──────────────────────────────────────────────────────────────

const MIME_BY_EXT: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml', webp: 'image/webp' };

export async function epubToHtml(path: string): Promise<{ title: string; html: string; warnings: string[] }> {
  const zip = await loadZip(path);
  const container = await zip.file('META-INF/container.xml')?.async('string');
  const opfPath = container && /full-path="([^"]+)"/.exec(container)?.[1];
  if (!opfPath) throw new ConversionError('CORRUPT_INPUT', 'EPUB is missing META-INF/container.xml or its rootfile.');
  const opf = await zip.file(opfPath)?.async('string');
  if (!opf) throw new ConversionError('CORRUPT_INPUT', 'EPUB package document is missing.');
  const base = posix.dirname(opfPath);
  const title = decodeEntities(/<dc:title[^>]*>([\s\S]*?)<\/dc:title>/.exec(opf)?.[1]?.trim() ?? 'Untitled');
  const manifest = new Map<string, string>();
  for (const m of opf.matchAll(/<item\b[^>]*>/g)) {
    const id = /\bid="([^"]+)"/.exec(m[0])?.[1];
    const href = /\bhref="([^"]+)"/.exec(m[0])?.[1];
    if (id && href) manifest.set(id, posix.normalize(posix.join(base, decodeURIComponent(href))));
  }
  const spine = [...opf.matchAll(/<itemref\b[^>]*idref="([^"]+)"/g)].map((m) => manifest.get(m[1]!)).filter(Boolean) as string[];
  const chapters: string[] = [];
  const warnings: string[] = [];
  for (const chapterPath of spine) {
    const xhtml = await zip.file(chapterPath)?.async('string');
    if (!xhtml) continue;
    const body = bodyOf(xhtml);
    // Inline images as data URIs so downstream steps (PDF, DOCX) stay self-contained.
    for (const img of body.querySelectorAll('img')) {
      const src = img.getAttribute('src');
      if (!src || /^[a-z]+:/i.test(src)) continue;
      const target = posix.normalize(posix.join(posix.dirname(chapterPath), decodeURIComponent(src)));
      const file = zip.file(target);
      const mime = MIME_BY_EXT[posix.extname(target).slice(1).toLowerCase()];
      if (file && mime) img.setAttribute('src', `data:${mime};base64,${await file.async('base64')}`);
      else img.remove();
    }
    for (const el of body.querySelectorAll('script,style,link')) el.remove();
    chapters.push(`<section class="chapter">${body.innerHTML}</section>`);
  }
  if (chapters.length === 0) warnings.push('No readable chapters were found in the EPUB spine.');
  return { title, html: chapters.join('\n'), warnings };
}

// ── HTML → EPUB ──────────────────────────────────────────────────────────────

export async function htmlToEpub(html: string, fallbackTitle: string): Promise<Buffer> {
  const title = titleOf(html, fallbackTitle);
  const body = bodyOf(html);
  const zip = new JSZip();
  // The mimetype entry must be first and stored uncompressed.
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file(
    'META-INF/container.xml',
    `<?xml version="1.0" encoding="UTF-8"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
  );

  // Split into chapters at each <h1>; content before the first h1 is its own chapter.
  const chapters: { title: string; nodes: Node[] }[] = [];
  let current: { title: string; nodes: Node[] } = { title, nodes: [] };
  for (const n of body.childNodes) {
    if (n instanceof HTMLElement && n.rawTagName?.toLowerCase() === 'h1') {
      if (current.nodes.some((x) => x.text.trim())) chapters.push(current);
      current = { title: n.text.trim() || title, nodes: [n] };
    } else current.nodes.push(n);
  }
  if (current.nodes.some((x) => x.text.trim() || (x instanceof HTMLElement && x.querySelector('img')))) chapters.push(current);
  if (chapters.length === 0) chapters.push({ title, nodes: [] });

  const images: { id: string; href: string; mime: string }[] = [];
  const rewrite = (src: string): string | null => {
    const m = /^data:(image\/(png|jpeg|gif|svg\+xml|webp));base64,(.+)$/i.exec(src);
    if (!m) return null; // never reference remote or local-file resources from an EPUB
    const ext = { png: 'png', jpeg: 'jpg', gif: 'gif', 'svg+xml': 'svg', webp: 'webp' }[m[2]!.toLowerCase()]!;
    const id = `img${images.length + 1}`;
    const href = `images/${id}.${ext}`;
    zip.file(`OEBPS/${href}`, m[3]!, { base64: true });
    images.push({ id, href, mime: m[1]!.toLowerCase() });
    return `../${href}`;
  };

  const xhtml = (t: string, inner: string) =>
    `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en"><head><meta charset="utf-8"/><title>${escapeHtml(t)}</title><link rel="stylesheet" href="../style.css"/></head><body>${inner}</body></html>`;
  chapters.forEach((c, i) => zip.file(`OEBPS/text/ch${i + 1}.xhtml`, xhtml(c.title, c.nodes.map((n) => toXhtml(n, rewrite)).join(''))));
  zip.file('OEBPS/style.css', 'body{font-family:serif;line-height:1.5;margin:0 5%}img{max-width:100%}pre{white-space:pre-wrap}table{border-collapse:collapse}td,th{border:1px solid #999;padding:.2em .4em}');
  zip.file(
    'OEBPS/nav.xhtml',
    `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en"><head><meta charset="utf-8"/><title>Contents</title></head><body><nav epub:type="toc" id="toc"><h1>Contents</h1><ol>${chapters
      .map((c, i) => `<li><a href="text/ch${i + 1}.xhtml">${escapeHtml(c.title)}</a></li>`)
      .join('')}</ol></nav></body></html>`,
  );
  const modified = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  zip.file(
    'OEBPS/content.opf',
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:${randomUUID()}</dc:identifier>
    <dc:title>${escapeHtml(title)}</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">${modified}</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="css" href="style.css" media-type="text/css"/>
${chapters.map((_, i) => `    <item id="ch${i + 1}" href="text/ch${i + 1}.xhtml" media-type="application/xhtml+xml"/>`).join('\n')}
${images.map((im) => `    <item id="${im.id}" href="${im.href}" media-type="${im.mime}"/>`).join('\n')}
  </manifest>
  <spine>
${chapters.map((_, i) => `    <itemref idref="ch${i + 1}"/>`).join('\n')}
  </spine>
</package>`,
  );
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', mimeType: 'application/epub+zip' });
}

// ── PPTX → HTML (text outline) ───────────────────────────────────────────────

export async function pptxToHtml(path: string): Promise<{ html: string; slides: number }> {
  const zip = await loadZip(path);
  const slidePaths = Object.keys(zip.files)
    .filter((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p))
    .sort((a, b) => Number(/(\d+)\.xml$/.exec(a)![1]) - Number(/(\d+)\.xml$/.exec(b)![1]));
  const sections: string[] = [];
  for (const [i, p] of slidePaths.entries()) {
    const xml = (await zip.file(p)?.async('string')) ?? '';
    const paras = [...xml.matchAll(/<a:p>([\s\S]*?)<\/a:p>/g)]
      .map((m) => [...m[1]!.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map((t) => decodeEntities(t[1]!)).join(''))
      .filter((t) => t.trim());
    const [heading, ...rest] = paras;
    sections.push(
      `<section class="slide"><h2>Slide ${i + 1}${heading ? `: ${escapeHtml(heading)}` : ''}</h2>${rest.map((t) => `<p>${escapeHtml(t)}</p>`).join('')}</section>`,
    );
  }
  return { html: sections.join('\n'), slides: slidePaths.length };
}

// ── HTML → DOCX ──────────────────────────────────────────────────────────────

interface InlineStyle {
  bold?: boolean;
  italics?: boolean;
  underline?: boolean;
  code?: boolean;
  strike?: boolean;
}

const HEADINGS: Record<string, (typeof HeadingLevel)[keyof typeof HeadingLevel]> = {
  h1: HeadingLevel.HEADING_1,
  h2: HeadingLevel.HEADING_2,
  h3: HeadingLevel.HEADING_3,
  h4: HeadingLevel.HEADING_4,
  h5: HeadingLevel.HEADING_5,
  h6: HeadingLevel.HEADING_6,
};

/**
 * Maps the common HTML structure (headings, paragraphs, emphasis, links,
 * lists, tables, code, quotes, embedded images) onto native Word elements,
 * so the result is editable rather than an HTML blob inside a DOCX.
 */
export async function htmlToDocx(html: string, fallbackTitle: string): Promise<{ buffer: Buffer; warnings: string[] }> {
  const warnings = new Set<string>();
  const body = bodyOf(html);
  let listInstance = 0;

  const inlineRuns = async (n: Node, style: InlineStyle): Promise<ParagraphChild[]> => {
    if (n.nodeType === NodeType.TEXT_NODE) {
      const text = decodeEntities((n as TextNode).rawText).replace(/\s+/g, ' ');
      if (!text) return [];
      return [new TextRun({ text, bold: style.bold, italics: style.italics, underline: style.underline ? {} : undefined, strike: style.strike, font: style.code ? 'Consolas' : undefined })];
    }
    if (!(n instanceof HTMLElement)) return [];
    const tag = n.rawTagName?.toLowerCase() ?? '';
    const kids = async (s: InlineStyle) => (await Promise.all(n.childNodes.map((c) => inlineRuns(c, s)))).flat();
    switch (tag) {
      case 'strong':
      case 'b':
        return kids({ ...style, bold: true });
      case 'em':
      case 'i':
        return kids({ ...style, italics: true });
      case 'u':
        return kids({ ...style, underline: true });
      case 's':
      case 'del':
      case 'strike':
        return kids({ ...style, strike: true });
      case 'code':
      case 'kbd':
        return kids({ ...style, code: true });
      case 'br':
        return [new TextRun({ text: '', break: 1 })];
      case 'a': {
        const href = n.getAttribute('href') ?? '';
        const runs = (await kids(style)).filter((r): r is TextRun => r instanceof TextRun);
        if (/^(https?:|mailto:)/i.test(href)) return [new ExternalHyperlink({ link: href, children: [new TextRun({ text: n.text, style: 'Hyperlink' })] })];
        return runs;
      }
      case 'img':
        return imageRun(n.getAttribute('src') ?? '', warnings);
      case 'script':
      case 'style':
        return [];
      default:
        return kids(style);
    }
  };

  const blocks = async (n: Node, out: (Paragraph | Table)[], listCtx?: { ordered: boolean; level: number; instance: number }): Promise<void> => {
    if (n.nodeType === NodeType.TEXT_NODE) {
      const t = (n as TextNode).rawText.trim();
      if (t) out.push(new Paragraph({ children: await inlineRuns(n, {}) }));
      return;
    }
    if (!(n instanceof HTMLElement)) return;
    const tag = n.rawTagName?.toLowerCase() ?? '';
    if (HEADINGS[tag]) return void out.push(new Paragraph({ heading: HEADINGS[tag], children: await inlineRuns(n, {}) }));
    switch (tag) {
      case 'p':
        return void out.push(new Paragraph({ children: await inlineRuns(n, {}), spacing: { after: 120 } }));
      case 'pre':
        for (const line of decodeEntities(n.text).replace(/\n$/, '').split('\n')) out.push(new Paragraph({ children: [new TextRun({ text: line, font: 'Consolas', size: 19 })] }));
        return;
      case 'blockquote':
        return void out.push(new Paragraph({ children: await inlineRuns(n, { italics: true }), indent: { left: 720 } }));
      case 'hr':
        return void out.push(new Paragraph({ border: { bottom: { style: 'single', size: 6, color: 'AAAAAA', space: 1 } }, children: [] }));
      case 'ul':
      case 'ol': {
        const level = listCtx ? Math.min(listCtx.level + 1, 8) : 0;
        const ctx = { ordered: tag === 'ol', level, instance: tag === 'ol' && level === 0 ? ++listInstance : (listCtx?.instance ?? ++listInstance) };
        for (const li of n.childNodes) {
          if (!(li instanceof HTMLElement) || li.rawTagName?.toLowerCase() !== 'li') continue;
          const own = li.childNodes.filter((c) => !(c instanceof HTMLElement && ['ul', 'ol'].includes(c.rawTagName?.toLowerCase() ?? '')));
          const runs = (await Promise.all(own.map((c) => inlineRuns(c, {})))).flat();
          out.push(
            ctx.ordered
              ? new Paragraph({ children: runs, numbering: { reference: 'ordered', level: ctx.level, instance: ctx.instance } })
              : new Paragraph({ children: runs, bullet: { level: ctx.level } }),
          );
          for (const c of li.childNodes) if (c instanceof HTMLElement && ['ul', 'ol'].includes(c.rawTagName?.toLowerCase() ?? '')) await blocks(c, out, ctx);
        }
        return;
      }
      case 'table': {
        const rows: TableRow[] = [];
        for (const tr of n.querySelectorAll('tr')) {
          const cells = await Promise.all(
            tr.childNodes
              .filter((c): c is HTMLElement => c instanceof HTMLElement && ['td', 'th'].includes(c.rawTagName?.toLowerCase() ?? ''))
              .map(async (c) => new TableCell({ children: [new Paragraph({ children: await inlineRuns(c, { bold: c.rawTagName.toLowerCase() === 'th' }) })] })),
          );
          if (cells.length) rows.push(new TableRow({ children: cells }));
        }
        if (rows.length) out.push(new Table({ rows, width: { size: 100, type: WidthType.PERCENTAGE } }));
        return;
      }
      case 'img':
        return void out.push(new Paragraph({ children: await inlineRuns(n, {}) }));
      case 'script':
      case 'style':
      case 'head':
        return;
      default: {
        // Containers (div/section/article/body): recurse, but keep loose inline content together.
        const inlineBuffer: Node[] = [];
        const flush = async () => {
          if (inlineBuffer.some((x) => x.text.trim() || (x instanceof HTMLElement && x.rawTagName?.toLowerCase() === 'img'))) {
            out.push(new Paragraph({ children: (await Promise.all(inlineBuffer.map((x) => inlineRuns(x, {})))).flat() }));
          }
          inlineBuffer.length = 0;
        };
        for (const c of n.childNodes) {
          if (c instanceof HTMLElement && isBlock(c.rawTagName?.toLowerCase() ?? '')) {
            await flush();
            await blocks(c, out, listCtx);
          } else inlineBuffer.push(c);
        }
        await flush();
      }
    }
  };

  const children: (Paragraph | Table)[] = [];
  await blocks(body, children);
  const doc = new Document({
    title: titleOf(html, fallbackTitle),
    creator: 'Universal Converter',
    numbering: {
      config: [
        {
          reference: 'ordered',
          levels: Array.from({ length: 9 }, (_, level) => ({
            level,
            format: LevelFormat.DECIMAL,
            text: `%${level + 1}.`,
            alignment: AlignmentType.START,
            style: { paragraph: { indent: { left: 720 * (level + 1), hanging: 360 } } },
          })),
        },
      ],
    },
    sections: [{ children: children.length ? children : [new Paragraph('')] }],
  });
  return { buffer: await Packer.toBuffer(doc), warnings: [...warnings] };
}

const BLOCK_TAGS = new Set(['p', 'div', 'section', 'article', 'main', 'header', 'footer', 'nav', 'aside', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'table', 'pre', 'blockquote', 'hr', 'figure', 'body']);
const isBlock = (tag: string) => BLOCK_TAGS.has(tag);

async function imageRun(src: string, warnings: Set<string>): Promise<ParagraphChild[]> {
  const m = /^data:image\/(png|jpe?g|gif|bmp);base64,(.+)$/i.exec(src);
  if (!m) {
    warnings.add('External or linked images are not embedded (only inline images are).');
    return [];
  }
  const data = Buffer.from(m[2]!, 'base64');
  try {
    const meta = await sharp(data).metadata();
    const w = meta.width ?? 400;
    const h = meta.height ?? 300;
    const scale = Math.min(1, 600 / w);
    const type = m[1]!.toLowerCase().startsWith('jp') ? 'jpg' : (m[1]!.toLowerCase() as 'png' | 'gif' | 'bmp');
    return [new ImageRun({ type, data, transformation: { width: Math.round(w * scale), height: Math.round(h * scale) } })];
  } catch {
    warnings.add('An embedded image could not be decoded and was skipped.');
    return [];
  }
}

/** Parse helper re-exported for plugins that need a fragment parser. */
export const parseHtml = (html: string) => parse(html);
