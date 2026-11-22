import { basename, extname } from 'node:path';
import type { ConvertSpec } from '../domain/conversion';
import { ConversionError } from '../domain/errors';
import type { FormatRegistry } from './format-registry';
import type { ConversionEngine } from './conversion-engine';
import type { JobCommand, JobExecutionContext, JobOutcome } from './job-queue';
import type { FileSystemPort } from './ports';

export type CompressionLevel = 'low' | 'medium' | 'high';

/** Port for the PDF / container utilities (implemented with pdf-lib, Ghostscript, tesseract). */
export interface DocumentToolkit {
  merge(inputs: readonly string[], outputPath: string, ctx: JobExecutionContext): Promise<void>;
  /** ranges like "1-3,5,7-" or "each" for one file per page. Returns files written into outDir. */
  split(input: string, outDir: string, ranges: string, ctx: JobExecutionContext): Promise<string[]>;
  compress(input: string, outputPath: string, level: CompressionLevel, ctx: JobExecutionContext): Promise<string>;
  extractImages(input: string, outDir: string, ctx: JobExecutionContext): Promise<string[]>;
  ocr(input: string, outputPath: string, output: 'pdf' | 'txt', language: string, ctx: JobExecutionContext): Promise<void>;
}

export class ConvertFileCommand implements JobCommand {
  readonly kind = 'convert' as const;
  readonly title: string;
  readonly inputs: readonly string[];

  constructor(private readonly engine: ConversionEngine, readonly spec: ConvertSpec, formats: FormatRegistry) {
    this.inputs = [spec.inputPath];
    this.title = `${basename(spec.inputPath)} → ${formats.get(spec.outputFormat)?.name ?? spec.outputFormat}`;
  }

  async execute(ctx: JobExecutionContext): Promise<JobOutcome> {
    return this.engine.convert(this.spec, { signal: ctx.signal, progress: ctx.progress, log: ctx.log });
  }
}

/** Shared plumbing for toolkit commands: temp dir in, verified files moved out. */
abstract class ToolkitCommand implements JobCommand {
  abstract readonly kind: JobCommand['kind'];
  abstract readonly title: string;
  abstract readonly inputs: readonly string[];
  abstract readonly spec: { outputDir: string };

  constructor(protected readonly toolkit: DocumentToolkit, protected readonly fs: FileSystemPort) {}

  protected abstract run(tempDir: string, ctx: JobExecutionContext): Promise<{ files: { path: string; name: string; ext: string }[]; warnings?: string[] }>;

  async execute(ctx: JobExecutionContext): Promise<JobOutcome> {
    for (const input of this.inputs) {
      const st = await this.fs.stat(input);
      if (!st?.isFile) throw new ConversionError('INPUT_NOT_FOUND', `Input file not found: ${basename(input)}`);
    }
    await this.fs.ensureDir(this.spec.outputDir);
    if (!(await this.fs.canWrite(this.spec.outputDir))) throw new ConversionError('PERMISSION_DENIED', `Cannot write to ${this.spec.outputDir}`);
    const tempDir = await this.fs.createTempDir('tool-');
    try {
      const { files, warnings = [] } = await this.run(tempDir, ctx);
      if (ctx.signal.aborted) throw new ConversionError('CANCELLED', 'The job was cancelled.');
      const outputs: string[] = [];
      let bytes = 0;
      for (const f of files) {
        const dest = await this.fs.resolveOutputPath(this.spec.outputDir, f.name, f.ext, 'rename');
        if (!dest) continue;
        await this.fs.move(f.path, dest, false);
        bytes += (await this.fs.stat(dest))?.size ?? 0;
        outputs.push(dest);
      }
      ctx.progress(1, 'done');
      return { outputs, warnings, bytesWritten: bytes };
    } finally {
      await this.fs.removeDir(tempDir).catch(() => undefined);
    }
  }
}

const stem = (p: string) => basename(p, extname(p));

export class MergePdfCommand extends ToolkitCommand {
  readonly kind = 'pdf-merge' as const;
  readonly title: string;
  readonly inputs: readonly string[];
  constructor(toolkit: DocumentToolkit, fs: FileSystemPort, readonly spec: { inputs: string[]; outputDir: string; outputName?: string }) {
    super(toolkit, fs);
    if (spec.inputs.length < 2) throw new ConversionError('INVALID_OPTIONS', 'Merging needs at least two PDFs.');
    this.inputs = spec.inputs;
    this.title = `Merge ${spec.inputs.length} PDFs`;
  }
  protected async run(tempDir: string, ctx: JobExecutionContext) {
    const out = `${tempDir}/merged.pdf`;
    await this.toolkit.merge(this.inputs, out, ctx);
    return { files: [{ path: out, name: this.spec.outputName ?? 'merged', ext: 'pdf' }] };
  }
}

export class SplitPdfCommand extends ToolkitCommand {
  readonly kind = 'pdf-split' as const;
  readonly title: string;
  readonly inputs: readonly string[];
  constructor(toolkit: DocumentToolkit, fs: FileSystemPort, readonly spec: { input: string; ranges: string; outputDir: string }) {
    super(toolkit, fs);
    this.inputs = [spec.input];
    this.title = `Split ${basename(spec.input)} (${spec.ranges})`;
  }
  protected async run(tempDir: string, ctx: JobExecutionContext) {
    const parts = await this.toolkit.split(this.spec.input, tempDir, this.spec.ranges, ctx);
    return { files: parts.map((p) => ({ path: p, name: `${stem(this.spec.input)}-${stem(p)}`, ext: 'pdf' })) };
  }
}

export class CompressPdfCommand extends ToolkitCommand {
  readonly kind = 'pdf-compress' as const;
  readonly title: string;
  readonly inputs: readonly string[];
  constructor(toolkit: DocumentToolkit, fs: FileSystemPort, readonly spec: { input: string; level: CompressionLevel; outputDir: string }) {
    super(toolkit, fs);
    this.inputs = [spec.input];
    this.title = `Compress ${basename(spec.input)} (${spec.level})`;
  }
  protected async run(tempDir: string, ctx: JobExecutionContext) {
    const out = `${tempDir}/compressed.pdf`;
    const note = await this.toolkit.compress(this.spec.input, out, this.spec.level, ctx);
    return { files: [{ path: out, name: `${stem(this.spec.input)}-compressed`, ext: 'pdf' }], warnings: note ? [note] : [] };
  }
}

export class ExtractImagesCommand extends ToolkitCommand {
  readonly kind = 'extract-images' as const;
  readonly title: string;
  readonly inputs: readonly string[];
  constructor(toolkit: DocumentToolkit, fs: FileSystemPort, readonly spec: { input: string; outputDir: string }) {
    super(toolkit, fs);
    this.inputs = [spec.input];
    this.title = `Extract images from ${basename(spec.input)}`;
  }
  protected async run(tempDir: string, ctx: JobExecutionContext) {
    const files = await this.toolkit.extractImages(this.spec.input, tempDir, ctx);
    if (files.length === 0) return { files: [], warnings: ['No embedded images were found.'] };
    return { files: files.map((p) => ({ path: p, name: `${stem(this.spec.input)}-${stem(p)}`, ext: extname(p).slice(1) })) };
  }
}

export class OcrCommand extends ToolkitCommand {
  readonly kind = 'ocr' as const;
  readonly title: string;
  readonly inputs: readonly string[];
  constructor(toolkit: DocumentToolkit, fs: FileSystemPort, readonly spec: { input: string; output: 'pdf' | 'txt'; language: string; outputDir: string }) {
    super(toolkit, fs);
    this.inputs = [spec.input];
    this.title = `OCR ${basename(spec.input)} → ${spec.output === 'pdf' ? 'searchable PDF' : 'text'}`;
  }
  protected async run(tempDir: string, ctx: JobExecutionContext) {
    const out = `${tempDir}/ocr.${this.spec.output}`;
    await this.toolkit.ocr(this.spec.input, out, this.spec.output, this.spec.language, ctx);
    return { files: [{ path: out, name: `${stem(this.spec.input)}-ocr`, ext: this.spec.output }] };
  }
}
