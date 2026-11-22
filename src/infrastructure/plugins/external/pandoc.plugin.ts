import type { ConversionRequest, ConversionResult, InputFile, ValidationResult } from '../../../core/domain/conversion';
import { VALID } from '../../../core/domain/conversion';
import type { ConversionContext, ConverterPlugin } from '../../../core/domain/plugin';
import type { PluginModule } from '../../../core/application/plugin-loader';
import type { ProcessRunner } from '../../../core/application/ports';
import { assertExitOk } from '../../process/node-process-runner';

const READERS: Record<string, string> = { md: 'gfm', html: 'html', docx: 'docx', odt: 'odt', epub: 'epub', rtf: 'rtf', csv: 'csv' };
const WRITERS: Record<string, string> = { md: 'gfm', html: 'html5', docx: 'docx', odt: 'odt', epub: 'epub3', rtf: 'rtf', txt: 'plain' };

/** Pandoc: structural document conversion (Markdown ⇄ DOCX/ODT/EPUB/HTML). */
export class PandocPlugin implements ConverterPlugin {
  readonly id = 'pandoc';
  readonly name = 'Pandoc';
  readonly category = 'document' as const;
  readonly supportedInputs: string[];
  readonly supportedOutputs = Object.keys(WRITERS);
  readonly priority = 60;

  constructor(private readonly runner: ProcessRunner, private readonly pandoc: string, readers: string[]) {
    this.supportedInputs = readers;
  }

  canConvert(from: string, to: string): boolean {
    return from !== to;
  }

  async validate(_input: InputFile): Promise<ValidationResult> {
    return VALID;
  }

  async convert(req: ConversionRequest, ctx: ConversionContext): Promise<ConversionResult> {
    const args = [
      '--sandbox', // pandoc may not read or write anything except the named input/output
      '-f', READERS[req.input.format]!,
      '-t', WRITERS[req.outputFormat]!,
      '-o', req.outputPath,
    ];
    if (['html', 'rtf'].includes(req.outputFormat)) args.push('--standalone');
    if (req.outputFormat === 'html') args.push('--embed-resources', `--metadata=title:${req.input.name.replace(/\.[^.]+$/, '')}`);
    args.push('--', req.input.path);
    const r = await this.runner.run(this.pandoc, args, { signal: ctx.signal, timeoutMs: 5 * 60_000 });
    assertExitOk('Pandoc', r);
    return { outputs: [req.outputPath], warnings: r.stderr.trim() ? [r.stderr.trim().split(/\r?\n/)[0]!] : [] };
  }
}

export const pandocModule: PluginModule = {
  id: 'pandoc',
  name: 'Pandoc',
  description: 'Markdown, HTML, DOCX, ODT, EPUB, RTF structural conversion.',
  async load(env) {
    const pandoc = await env.tools.find('pandoc');
    if (!pandoc) return { plugins: [], notes: ['Pandoc not found. Install it for richer Markdown/EPUB/ODT conversion.'] };
    const r = await env.runner.run(pandoc, ['--list-input-formats'], { timeoutMs: 15_000 });
    const available = new Set(r.stdout.split(/\r?\n/).map((s) => s.trim()));
    const readers = Object.entries(READERS).filter(([, reader]) => available.has(reader)).map(([id]) => id);
    return { plugins: [new PandocPlugin(env.runner, pandoc, readers)] };
  },
};
