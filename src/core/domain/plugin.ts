import type { ConversionRequest, ConversionResult, InputFile, ValidationResult } from './conversion';
import type { FormatId, MediaCategory } from './format';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

/** Everything a plugin may touch while it runs. Plugins never see the job queue or UI. */
export interface ConversionContext {
  readonly signal: AbortSignal;
  /** Private, per-job scratch directory. Deleted when the job ends. */
  readonly tempDir: string;
  /** fraction in [0,1] for this hop; the engine maps it onto overall job progress. */
  reportProgress(fraction: number, stage?: string): void;
  log(level: LogLevel, message: string): void;
}

/**
 * The converter contract from the spec, with two deliberate changes:
 *  - validate() is async and receives our InputFile, because real validation
 *    needs to read the file (and Node has no browser `File`).
 *  - canConvert() lets a plugin declare a sparse matrix (e.g. LibreOffice can
 *    turn DOCX into PDF but not into XLSX) instead of "every input × every output".
 */
export interface ConverterPlugin {
  readonly id: string;
  readonly name: string;
  readonly category: MediaCategory;
  readonly supportedInputs: readonly FormatId[];
  readonly supportedOutputs: readonly FormatId[];
  /** Higher wins when several plugins offer the same hop. Built-ins use 10–100. */
  readonly priority?: number;

  canConvert?(from: FormatId, to: FormatId): boolean;
  validate(input: InputFile, signal?: AbortSignal): Promise<ValidationResult>;
  convert(request: ConversionRequest, ctx: ConversionContext): Promise<ConversionResult>;
}

export function pluginSupports(plugin: ConverterPlugin, from: FormatId, to: FormatId): boolean {
  if (!plugin.supportedInputs.includes(from) || !plugin.supportedOutputs.includes(to)) return false;
  return plugin.canConvert ? plugin.canConvert(from, to) : true;
}
