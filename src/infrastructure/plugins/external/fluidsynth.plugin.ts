import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { ConversionRequest, ConversionResult, InputFile, ValidationResult } from '../../../core/domain/conversion';
import { VALID } from '../../../core/domain/conversion';
import type { ConversionContext, ConverterPlugin } from '../../../core/domain/plugin';
import type { PluginModule } from '../../../core/application/plugin-loader';
import type { ProcessRunner } from '../../../core/application/ports';
import { assertExitOk } from '../../process/node-process-runner';

/**
 * MIDI is a score, not audio: rendering it needs a synthesiser and a SoundFont.
 * MIDI → WAV here; the route planner chains WAV → MP3/FLAC/etc. through FFmpeg.
 * (Audio → MIDI is transcription, which is out of scope.)
 */
export class FluidSynthPlugin implements ConverterPlugin {
  readonly id = 'fluidsynth';
  readonly name = 'FluidSynth';
  readonly category = 'audio' as const;
  readonly supportedInputs = ['midi'];
  readonly supportedOutputs = ['wav'];
  readonly priority = 50;

  constructor(private readonly runner: ProcessRunner, private readonly exe: string, private readonly soundFont: string) {}

  async validate(_input: InputFile): Promise<ValidationResult> {
    return VALID;
  }

  async convert(req: ConversionRequest, ctx: ConversionContext): Promise<ConversionResult> {
    const rate = String(req.options.audio?.sampleRate ?? 44100);
    const r = await this.runner.run(this.exe, ['-ni', '-q', '-F', req.outputPath, '-r', rate, '-T', 'wav', this.soundFont, req.input.path], { signal: ctx.signal, timeoutMs: 15 * 60_000 });
    assertExitOk('FluidSynth', r);
    return { outputs: [req.outputPath], warnings: [`Rendered with SoundFont ${this.soundFont}`] };
  }
}

const SOUNDFONT_DIRS = ['/usr/share/sounds/sf2', '/usr/share/soundfonts', '/opt/homebrew/share/soundfonts', 'C:\\soundfonts', join(process.env['USERPROFILE'] ?? '', 'soundfonts')];

async function findSoundFont(configured?: string): Promise<string | null> {
  if (configured) return configured;
  for (const dir of SOUNDFONT_DIRS) {
    try {
      const sf = (await readdir(dir)).find((f) => /\.sf[23]$/i.test(f));
      if (sf) return join(dir, sf);
    } catch {
      /* not there */
    }
  }
  return null;
}

export const fluidSynthModule: PluginModule = {
  id: 'fluidsynth',
  name: 'FluidSynth (MIDI)',
  description: 'Renders MIDI to audio using a SoundFont.',
  async load(env) {
    const exe = await env.tools.find('fluidsynth');
    if (!exe) return { plugins: [], notes: ['FluidSynth not found. Install it (plus a .sf2 SoundFont) to convert MIDI to audio.'] };
    const sf = await findSoundFont((await env.settings()).soundFontPath);
    if (!sf) return { plugins: [], notes: ['FluidSynth found but no SoundFont (.sf2). Set one in Settings.'] };
    return { plugins: [new FluidSynthPlugin(env.runner, exe, sf)] };
  },
};
