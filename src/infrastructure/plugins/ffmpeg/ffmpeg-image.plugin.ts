import type { ConversionRequest, ConversionResult, InputFile, ValidationResult } from '../../../core/domain/conversion';
import { VALID, invalid } from '../../../core/domain/conversion';
import type { ConversionContext, ConverterPlugin } from '../../../core/domain/plugin';
import type { PluginModule } from '../../../core/application/plugin-loader';
import type { ProcessRunner } from '../../../core/application/ports';
import { assertExitOk } from '../../process/node-process-runner';

/**
 * Covers raster formats libvips doesn't: BMP and ICO (read) and BMP (write).
 * It hands off to the sharp plugin through PNG, so BMP → WebP is a two-hop route.
 */
export class FfmpegImagePlugin implements ConverterPlugin {
  readonly id = 'ffmpeg-image';
  readonly name = 'FFmpeg';
  readonly category = 'image' as const;
  readonly supportedInputs = ['bmp', 'ico', 'png', 'jpg', 'tiff', 'gif', 'webp'];
  readonly supportedOutputs = ['png', 'bmp'];
  readonly priority = 20;

  constructor(private readonly runner: ProcessRunner, private readonly ffmpeg: string) {}

  canConvert(from: string, to: string): boolean {
    // Only fill gaps: decode BMP/ICO, encode BMP.
    return ((from === 'bmp' || from === 'ico') && to === 'png') || (to === 'bmp' && from !== 'bmp');
  }

  async validate(input: InputFile): Promise<ValidationResult> {
    return input.size > 0 ? VALID : invalid('CORRUPT_INPUT', 'Empty image.');
  }

  async convert(req: ConversionRequest, ctx: ConversionContext): Promise<ConversionResult> {
    const codec = req.outputFormat === 'bmp' ? 'bmp' : 'png';
    // Flatten to 24-bit for BMP (widest compatibility); keep alpha for PNG.
    const pixFmt = codec === 'bmp' ? 'bgr24' : 'rgba';
    const args = ['-hide_banner', '-nostdin', '-y', '-i', req.input.path, '-frames:v', '1', '-c:v', codec, '-pix_fmt', pixFmt, '-f', 'image2', req.outputPath];
    const r = await this.runner.run(this.ffmpeg, args, { signal: ctx.signal, timeoutMs: 120_000 });
    assertExitOk('FFmpeg', r);
    const warnings = req.input.format === 'ico' ? ['ICO input: the first icon image in the file was used.'] : [];
    return { outputs: [req.outputPath], warnings };
  }
}

export const ffmpegImageModule: PluginModule = {
  id: 'ffmpeg-image',
  name: 'FFmpeg (image gap-filler)',
  description: 'Reads BMP and ICO, writes BMP.',
  async load(env) {
    const ffmpeg = await env.tools.find('ffmpeg');
    return ffmpeg ? { plugins: [new FfmpegImagePlugin(env.runner, ffmpeg)] } : { plugins: [], notes: ['FFmpeg not found; BMP/ICO input disabled.'] };
  },
};
