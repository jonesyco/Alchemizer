import { copyFile, mkdir, readdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ConversionRequest, ConversionResult, InputFile, ValidationResult } from '../../../core/domain/conversion';
import { VALID } from '../../../core/domain/conversion';
import { ConversionError } from '../../../core/domain/errors';
import type { ConversionContext, ConverterPlugin } from '../../../core/domain/plugin';
import type { PluginModule } from '../../../core/application/plugin-loader';
import type { ProcessRunner } from '../../../core/application/ports';
import { assertExitOk } from '../../process/node-process-runner';

const FAMILIES = {
  writer: { in: ['doc', 'docx', 'odt', 'rtf', 'txt', 'html'], out: ['pdf', 'docx', 'doc', 'odt', 'rtf', 'txt', 'html'] },
  calc: { in: ['xlsx', 'xls', 'csv'], out: ['xlsx', 'xls', 'csv', 'pdf', 'html'] },
  impress: { in: ['pptx', 'ppt'], out: ['pptx', 'ppt', 'pdf'] },
} as const;

/** --convert-to targets. Filters pin UTF-8 so text output is portable. */
const FILTERS: Record<string, string> = {
  txt: 'txt:Text (encoded):UTF8',
  csv: 'csv:Text - txt - csv (StarCalc):44,34,76,1',
  html: 'html',
  pdf: 'pdf',
  docx: 'docx',
  doc: 'doc',
  odt: 'odt',
  rtf: 'rtf',
  xlsx: 'xlsx',
  xls: 'xls',
  pptx: 'pptx',
  ppt: 'ppt',
};

/**
 * LibreOffice headless: highest-fidelity office conversions (DOCX → PDF,
 * PPTX → PDF, DOC → DOCX…). Each job gets a throw-away user profile so
 * conversions can run in parallel and can't be influenced by user macros.
 */
export class LibreOfficePlugin implements ConverterPlugin {
  readonly id = 'libreoffice';
  readonly name = 'LibreOffice';
  readonly category = 'document' as const;
  readonly supportedInputs = [...new Set(Object.values(FAMILIES).flatMap((f) => [...f.in]))];
  readonly supportedOutputs = [...new Set(Object.values(FAMILIES).flatMap((f) => [...f.out]))];
  readonly priority = 85;

  constructor(private readonly runner: ProcessRunner, private readonly soffice: string) {}

  canConvert(from: string, to: string): boolean {
    if (from === to) return false;
    return Object.values(FAMILIES).some((f) => (f.in as readonly string[]).includes(from) && (f.out as readonly string[]).includes(to));
  }

  async validate(_input: InputFile): Promise<ValidationResult> {
    return VALID; // LibreOffice reports unreadable files itself; magic-byte detection already ran.
  }

  async convert(req: ConversionRequest, ctx: ConversionContext): Promise<ConversionResult> {
    const work = join(ctx.tempDir, `lo-${Date.now()}`);
    const outDir = join(work, 'out');
    await mkdir(outDir, { recursive: true });
    // Work on a copy with a plain name: avoids lock files beside the user's original
    // and odd characters reaching LibreOffice's URL parsing.
    const ext = req.input.format === 'html' ? 'html' : req.input.format;
    const src = join(work, `input.${ext}`);
    await copyFile(req.input.path, src);

    const profile = pathToFileURL(join(work, 'profile')).href;
    const args = [`-env:UserInstallation=${profile}`, '--headless', '--invisible', '--nologo', '--norestore', '--nodefault', '--nolockcheck', '--convert-to', FILTERS[req.outputFormat]!, '--outdir', outDir, src];
    ctx.reportProgress(0.1, 'starting LibreOffice');
    const r = await this.runner.run(this.soffice, args, { signal: ctx.signal, timeoutMs: 10 * 60_000, cwd: work });
    assertExitOk('LibreOffice', r);

    const produced = (await readdir(outDir)).filter((f) => f.startsWith('input.'));
    if (produced.length === 0) {
      throw new ConversionError('TOOL_FAILED', 'LibreOffice did not produce an output file.', (r.stderr || r.stdout).slice(-500));
    }
    await rename(join(outDir, produced[0]!), req.outputPath);
    return { outputs: [req.outputPath], warnings: [] };
  }
}

export const libreOfficeModule: PluginModule = {
  id: 'libreoffice',
  name: 'LibreOffice (headless)',
  description: 'High-fidelity DOC/DOCX/ODT/RTF/PPT/PPTX/XLS/XLSX conversion and PDF export.',
  async load(env) {
    const soffice = await env.tools.find('soffice');
    return soffice
      ? { plugins: [new LibreOfficePlugin(env.runner, soffice)] }
      : { plugins: [], notes: ['LibreOffice not found. Install it for DOC/ODT/PPTX conversion and best-quality PDF export.'] };
  },
};
