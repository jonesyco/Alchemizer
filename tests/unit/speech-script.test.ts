import { describe, expect, it } from 'vitest';
import { chunkText, normalizeForSpeech, planUnits, removePageFurniture, scriptFromHtml, scriptFromText, splitSentences, wordCount } from '@infra/speech/script';
import { ffmetadata, trimSilence } from '@infra/plugins/speech/speech.plugin';
import { estimateOutputBytes } from '@core/application/size-estimator';
import { BUILTIN_FORMATS } from '@core/domain/catalog';

const para = (n: number) => `Paragraph ${n} has a full sentence in it.`;

describe('scriptFromHtml', () => {
  it('uses the repeated heading level for chapters, not a single title', () => {
    const s = scriptFromHtml(`<h1>My Book</h1><p>Intro text.</p><h2>One</h2><p>${para(1)}</p><h3>Detail</h3><p>${para(2)}</p><h2>Two</h2><p>${para(3)}</p>`, 'file');
    expect(s.title).toBe('My Book');
    expect(s.chapters.map((c) => c.title)).toEqual(['My Book', 'One', 'Two']);
    expect(s.chapters[1]!.blocks.map((b) => b.kind)).toEqual(['heading', 'paragraph', 'heading', 'paragraph']);
  });

  it('starts a chapter per EPUB spine section and names it from its first heading', () => {
    const s = scriptFromHtml(`<section class="chapter"><h1>Cover</h1></section><section class="chapter"><h2>Begin</h2><p>${para(1)}</p></section><section class="chapter"><p>${para(2)}</p></section>`, 'book');
    // The heading-only cover folds into the next chapter rather than becoming a one-second chapter.
    expect(s.chapters.map((c) => c.title)).toEqual(['Begin', 'Part 2']);
    expect(s.chapters[0]!.blocks[0]).toEqual({ kind: 'heading', text: 'Cover' });
  });

  it('skips code, scripts, images and footnote markers; reads table rows', () => {
    const s = scriptFromHtml('<p>Text<sup>12</sup> here<a href="#fn3">3</a>.</p><pre>const x = 1;</pre><script>alert(1)</script><img alt="pic"><table><tr><th>Name</th><th>Age</th></tr><tr><td>Ann</td><td>31</td></tr></table>', 't');
    const text = s.chapters.flatMap((c) => c.blocks.map((b) => b.text));
    expect(text).toEqual(['Text here.', 'Name, Age.', 'Ann, 31.']);
  });

  it('returns no chapters for a document with nothing to say', () => {
    expect(scriptFromHtml('<p>   </p><img src="x.png">', 't').chapters).toEqual([]);
  });
});

describe('scriptFromText (TXT and PDF text)', () => {
  it('drops running headers, footers and page numbers', () => {
    const words = ['alpha', 'bravo', 'charlie', 'delta', 'echo'];
    const pages = words.map((w, i) => `The Annual Report 2024\nBody text about ${w} goes here.\nMore about ${w} follows.\nPage ${i + 1} of 5`).join('\f');
    const lines = removePageFurniture(pages);
    expect(lines.join('\n')).not.toMatch(/Annual Report|Page \d/);
    expect(lines.filter((l) => /Body text|More about/.test(l))).toHaveLength(10);
  });

  it('joins wrapped lines and repairs hyphenation', () => {
    const s = scriptFromText('This is an exam-\nple of a wrapped\nparagraph that ends here.\n\nSecond paragraph.', 'notes');
    expect(s.chapters[0]!.blocks.map((b) => b.text)).toEqual(['This is an example of a wrapped paragraph that ends here.', 'Second paragraph.']);
  });

  it('turns chapter lines into chapters', () => {
    const s = scriptFromText(`Chapter 1\n${para(1)}\n\nCHAPTER TWO: The Return\n${para(2)}\n\nEpilogue\n${para(3)}`, 'novel');
    expect(s.title).toBe('novel');
    expect(s.chapters.map((c) => c.title)).toEqual(['Chapter 1', 'CHAPTER TWO: The Return', 'Epilogue']);
  });

  it('does not mistake sentences that start with "Part" for chapters', () => {
    const s = scriptFromText('Part of the problem is that this sentence is long enough to be prose.\n\nMore.', 't');
    expect(s.chapters).toHaveLength(1);
  });
});

describe('normalizeForSpeech', () => {
  it.each([
    ['See https://www.example.com/a/b?c=1 for more', 'See example.com for more'],
    ['Mail jo.smith@mail.example.org today', 'Mail jo.smith at mail dot example dot org today'],
    ['As shown before.[12] Next', 'As shown before. Next'],
    ['Salt & pepper', 'Salt and pepper'],
    ['Up 25% today', 'Up 25 percent today'],
    ['ﬁnal ﬂow', 'final flow'],
    ['•   Bullet point', 'Bullet point'],
    ['Great!!! Really...', 'Great! Really.'],
    ['Done 🎉 now', 'Done now'],
    ['co­operate', 'cooperate'],
  ])('%j → %j', (input, expected) => {
    expect(normalizeForSpeech(input)).toBe(expected);
  });
});

describe('sentences and chunks', () => {
  it('splits sentences but not abbreviations, initials or decimals', () => {
    expect(splitSentences('Dr. Smith met J. R. Doe at 3.5 p.m. on Main St. today. It rained! Did it stop? Yes.')).toEqual([
      'Dr. Smith met J. R. Doe at 3.5 p.m. on Main St. today.',
      'It rained!',
      'Did it stop?',
      'Yes.',
    ]);
  });

  it('packs sentences up to the limit and splits run-on sentences at clauses', () => {
    const long = Array.from({ length: 40 }, (_, i) => `${i ? 'clause' : 'Clause'} number ${i}`).join(', ') + '.';
    const chunks = chunkText(`Short one. Short two. ${long}`, 120);
    expect(chunks[0]).toBe('Short one. Short two.');
    expect(chunks.every((c) => c.length <= 120)).toBe(true);
    expect(chunks.join(' ').replace(/\s+/g, ' ')).toBe(`Short one. Short two. ${long}`);
  });

  it('plans pauses: longer after headings and chapters, scaled by speed', () => {
    const s = scriptFromHtml(`<h2>A</h2><p>${para(1)}</p><h2>B</h2><p>${para(2)}</p>`, 't');
    const units = planUnits(s, 1);
    expect(units.map((u) => [u.text, u.chapter, u.pauseAfterMs])).toEqual([
      ['A.', 0, 750],
      [para(1), 0, 1400],
      ['B.', 1, 750],
      [para(2), 1, 1400],
    ]);
    expect(planUnits(s, 1.25)[0]!.pauseAfterMs).toBe(600);
  });

  it('counts words', () => expect(wordCount("It's a well-known fact — 42 times.")).toBe(6));
});

describe('audio helpers', () => {
  it('trims near-silence but keeps a short margin', () => {
    const rate = 1000;
    const s = new Float32Array(1000);
    s.fill(0.5, 400, 600);
    const t = trimSilence(s, rate);
    expect(t.length).toBe(200 + 2 * 30);
  });

  it('writes chapter metadata with escaping', () => {
    const script = { title: 'A=B; #1', chapters: [{ title: 'One', blocks: [] }, { title: 'Two\\Three', blocks: [] }] };
    const meta = ffmetadata(script, [0, 48_000], 96_000, 24_000, 'Heart');
    expect(meta).toContain('title=A\\=B\\; \\#1');
    expect(meta).toContain('[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=2000\ntitle=One');
    expect(meta).toContain('START=2000\nEND=4000\ntitle=Two\\\\Three');
    expect(ffmetadata({ title: 't', chapters: [{ title: 'only', blocks: [] }] }, [0], 10, 24_000, 'Heart')).not.toContain('[CHAPTER]');
  });

  it('estimates read-aloud size from the word count', () => {
    const mp3 = BUILTIN_FORMATS.find((f) => f.id === 'mp3')!;
    // 1,560 words ≈ 10 minutes at 2.6 words/s; 64 kbps → about 4.8 MB.
    const bytes = estimateOutputBytes(10_000, { wordCount: 1560 }, mp3, {})!;
    expect(bytes).toBeGreaterThan(4.6e6);
    expect(bytes).toBeLessThan(5e6);
    expect(estimateOutputBytes(10_000, { wordCount: 1560 }, mp3, { speech: { speed: 1.25 } })!).toBeLessThan(bytes);
  });
});
