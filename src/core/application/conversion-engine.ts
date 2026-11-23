import { basename, extname, join } from 'node:path';
import type { ConvertOutcome, ConvertSpec, InputFile, MediaMetadata } from '../domain/conversion';
import { ConversionError, toConversionError } from '../domain/errors';
import { primaryExtension, type FormatDescriptor, type FormatId } from '../domain/format';
import type { LogLevel } from '../domain/plugin';
import type { FormatRegistry } from './format-registry';
import type { PluginRegistry, Route } from './plugin-registry';
import type { FileSystemPort, FormatDetector, Logger, MetadataProbe } from './ports';
import { estimateOutputBytes } from './size-estimator';

export interface EngineRunContext {
  signal: AbortSignal;
  progress(fraction: number, stage: string): void;
  log(level: LogLevel, message: string): void;
}

export interface InspectResult {
  path: string;
  name: string;
  size: number;
  format?: FormatId;
  category?: string;
  confidence: string;
  encoding?: string;
  extensionMismatch?: FormatId;
  metadata?: MediaMetadata;
  availableOutputs: FormatId[];
  error?: string;
}

export interface EngineConfig {
  maxInputBytes: number;
  /** Extra headroom required on the output volume beyond the size estimate. */
  diskSafetyMarginBytes: number;
}

const STAGE = {
  validate: [0, 0.02],
  detect: [0.02, 0.04],
  plan: [0.04, 0.05],
  process: [0.05, 0.95],
  verify: [0.95, 0.97],
  output: [0.97, 1],
} as const;

/**
 * The conversion pipeline from the spec:
 *   Input → Validation → Format Detection → Converter Selection
 *         → Processing Pipeline → Output Generation → Verification
 *
 * Every hop writes into a private temp dir. Only a verified final file is moved
 * into the user's output folder, so a crash or cancel never leaves half-written
 * files where the user will find them.
 */
export class ConversionEngine {
  constructor(
    private readonly formats: FormatRegistry,
    private readonly plugins: PluginRegistry,
    private readonly detector: FormatDetector,
    private readonly probe: MetadataProbe,
    private readonly fs: FileSystemPort,
    private readonly logger: Logger,
    private readonly config: EngineConfig,
  ) {}

  async inspect(path: string): Promise<InspectResult> {
    const stat = await this.fs.stat(path);
    const base = { path, name: basename(path), size: stat?.size ?? 0, availableOutputs: [] as FormatId[] };
    if (!stat?.isFile) return { ...base, confidence: 'none', error: 'File not found' };
    const detection = await this.detector.detect(path);
    if (!detection.format) return { ...base, confidence: detection.confidence, error: 'Unrecognised file type' };
    const format = this.formats.require(detection.format);
    let metadata: MediaMetadata | undefined;
    try {
      metadata = await this.probe.probe(path, format.id);
    } catch (err) {
      this.logger.log('debug', `metadata probe failed for ${path}`, err);
    }
    return {
      ...base,
      format: format.id,
      category: format.category,
      confidence: detection.confidence,
      encoding: detection.encoding,
      extensionMismatch: detection.extensionMismatch,
      metadata,
      availableOutputs: this.plugins.reachableFrom(format.id),
    };
  }

  estimate(input: InspectResult, to: FormatId, options: ConvertSpec['options']): number | null {
    const target = this.formats.get(to);
    if (!target) return null;
    return estimateOutputBytes(input.size, input.metadata, target, options);
  }

  async convert(spec: ConvertSpec, ctx: EngineRunContext): Promise<ConvertOutcome> {
    // `detail` is a converter's own description ("chapter 3 of 12"), shown instead of the stage name.
    const stage = (name: keyof typeof STAGE, f = 0, detail?: string) => {
      const [a, b] = STAGE[name];
      ctx.progress(a + (b - a) * Math.min(1, Math.max(0, f)), detail || name);
    };
    const checkAbort = () => {
      if (ctx.signal.aborted) throw new ConversionError('CANCELLED', 'The job was cancelled.');
    };

    // ── 1. Validation ──────────────────────────────────────────────────────
    stage('validate');
    const target = this.formats.get(spec.outputFormat);
    if (!target) throw new ConversionError('UNSUPPORTED_FORMAT', `"${spec.outputFormat}" is not a supported output format.`);
    const stat = await this.fs.stat(spec.inputPath);
    if (!stat) throw new ConversionError('INPUT_NOT_FOUND', `Input file not found: ${basename(spec.inputPath)}`);
    if (!stat.isFile) throw new ConversionError('INPUT_NOT_FOUND', `Not a regular file: ${basename(spec.inputPath)}`);
    if (stat.size === 0) throw new ConversionError('INPUT_EMPTY', 'The input file is empty.');
    if (stat.size > this.config.maxInputBytes) {
      throw new ConversionError('INPUT_TOO_LARGE', `The input is larger than the configured limit (${formatBytes(this.config.maxInputBytes)}).`);
    }
    await this.fs.ensureDir(spec.outputDir).catch((err) => {
      throw toConversionError(err);
    });
    if (!(await this.fs.canWrite(spec.outputDir))) {
      throw new ConversionError('PERMISSION_DENIED', `Cannot write to the output folder: ${spec.outputDir}`);
    }
    checkAbort();

    // ── 2. Format detection ───────────────────────────────────────────────
    stage('detect');
    const detection = await this.detector.detect(spec.inputPath);
    if (!detection.format) throw new ConversionError('UNSUPPORTED_FORMAT', 'This file type is not recognised.');
    const source = this.formats.require(detection.format);
    if (detection.extensionMismatch) {
      ctx.log('warn', `File extension says ${detection.extensionMismatch} but contents are ${source.id}; using ${source.id}.`);
    }
    const input: InputFile = {
      path: spec.inputPath,
      name: basename(spec.inputPath),
      size: stat.size,
      format: source.id,
      category: source.category,
      encoding: detection.encoding,
    };

    // ── 3. Converter selection ────────────────────────────────────────────
    stage('plan');
    const route = this.plugins.planRoute(source.id, target.id);
    if (!route) {
      throw new ConversionError('NO_CONVERTER_ROUTE', `No installed converter can turn ${source.name} into ${target.name}.`);
    }
    ctx.log('info', `Route: ${describeRoute(route)}`);

    // Pre-flight disk check against an estimate (2× for intermediates in temp).
    let metadata: MediaMetadata | undefined;
    try {
      metadata = await this.probe.probe(spec.inputPath, source.id, ctx.signal);
    } catch {
      /* metadata is optional here; the plugin's validate() decides if the file is usable */
    }
    const estimate = estimateOutputBytes(stat.size, metadata, target, spec.options) ?? stat.size;
    const free = await this.fs.freeSpace(spec.outputDir);
    if (free !== null && free < estimate + this.config.diskSafetyMarginBytes) {
      throw new ConversionError('INSUFFICIENT_DISK_SPACE', `Not enough free space: about ${formatBytes(estimate)} needed, ${formatBytes(free)} available.`);
    }

    // Check "skip existing" up front so it doesn't waste a conversion. The real
    // destination is resolved again at output time (another job may have taken the name).
    const policy = spec.options.collision ?? 'rename';
    const baseName = spec.outputName ?? basename(spec.inputPath, extname(spec.inputPath));
    if ((await this.fs.resolveOutputPath(spec.outputDir, baseName, primaryExtension(target), policy)) === null) {
      ctx.log('info', 'Output already exists; skipped.');
      ctx.progress(1, 'skipped');
      return { outputs: [], bytesWritten: 0, warnings: ['Skipped: output already exists'], route: routeIds(route), skipped: true };
    }
    checkAbort();

    // ── 4. Processing pipeline ────────────────────────────────────────────
    const tempDir = await this.fs.createTempDir('job-');
    const warnings: string[] = [];
    try {
      let current: InputFile = input;
      let produced: readonly string[] = [];
      for (let i = 0; i < route.length; i++) {
        checkAbort();
        const step = route[i]!;
        const isFinal = i === route.length - 1;
        const stepFormat = this.formats.require(step.to);
        const hopProgress = (f: number, detail?: string) => stage('process', (i + Math.min(1, Math.max(0, f))) / route.length, detail);
        hopProgress(0);

        const validation = await step.plugin.validate(current, ctx.signal);
        for (const issue of validation.issues) {
          if (issue.severity === 'warning') warnings.push(issue.message);
          ctx.log(issue.severity === 'error' ? 'error' : 'warn', `[${step.plugin.id}] ${issue.message}`);
        }
        if (!validation.valid) {
          const first = validation.issues.find((x) => x.severity === 'error');
          throw new ConversionError(issueCode(first?.code), first?.message ?? 'The input failed validation.');
        }

        const hopOut = join(tempDir, `step${i + 1}.${primaryExtension(stepFormat)}`);
        ctx.log('info', `Step ${i + 1}/${route.length}: ${step.from} → ${step.to} via ${step.plugin.name}`);
        const result = await step.plugin.convert(
          { input: current, outputFormat: step.to, outputPath: hopOut, options: spec.options, isFinalStep: isFinal },
          { signal: ctx.signal, tempDir, reportProgress: (f, detail) => hopProgress(f, detail), log: (lvl, msg) => ctx.log(lvl, `[${step.plugin.id}] ${msg}`) },
        );
        warnings.push(...result.warnings);
        if (result.outputs.length === 0) throw new ConversionError('TOOL_FAILED', `${step.plugin.name} produced no output.`);
        if (!isFinal && result.outputs.length > 1) ctx.log('warn', 'Intermediate step produced multiple files; only the first is carried forward.');
        produced = result.outputs;
        const hopStat = await this.fs.stat(produced[0]!);
        if (!hopStat?.isFile || hopStat.size === 0) throw new ConversionError('TOOL_FAILED', `${step.plugin.name} produced an empty file.`);
        // Keep the user's file name on intermediates: later steps use it for titles and tags.
        current = { path: produced[0]!, name: `${basename(input.name, extname(input.name))}.${primaryExtension(stepFormat)}`, size: hopStat.size, format: stepFormat.id, category: stepFormat.category };
      }

      // ── 5. Verification (in temp, before the user can see the file) ─────
      stage('verify');
      await this.verify(produced[0]!, target);

      // ── 6. Output generation ────────────────────────────────────────────
      stage('output');
      const outputs: string[] = [];
      let bytes = 0;
      for (let i = 0; i < produced.length; i++) {
        const src = produced[i]!;
        const name = i === 0 ? baseName : `${baseName}-${basename(src, extname(src))}`;
        const ext = i === 0 ? primaryExtension(target) : extname(src).slice(1) || primaryExtension(target);
        const dest = await this.placeOutput(src, spec.outputDir, name, ext, i === 0 ? policy : 'rename');
        if (!dest) continue;
        bytes += (await this.fs.stat(dest))?.size ?? 0;
        outputs.push(dest);
      }
      ctx.progress(1, 'done');
      return { outputs, bytesWritten: bytes, warnings, route: routeIds(route) };
    } catch (err) {
      throw ctx.signal.aborted ? new ConversionError('CANCELLED', 'The job was cancelled.') : toConversionError(err);
    } finally {
      await this.fs.removeDir(tempDir).catch((err) => this.logger.log('warn', `Failed to clean temp dir ${tempDir}`, err));
    }
  }

  /** Move into place without clobbering a file another job created a moment ago. */
  private async placeOutput(src: string, dir: string, name: string, ext: string, policy: 'rename' | 'overwrite' | 'skip'): Promise<string | null> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const dest = await this.fs.resolveOutputPath(dir, name, ext, policy);
      if (!dest) return null;
      try {
        await this.fs.move(src, dest, policy === 'overwrite');
        return dest;
      } catch (err) {
        if (!(err instanceof ConversionError && err.code === 'OUTPUT_EXISTS') || policy !== 'rename') throw err;
      }
    }
    throw new ConversionError('OUTPUT_EXISTS', 'Could not find a free output file name.');
  }

  private async verify(path: string, target: FormatDescriptor): Promise<void> {
    const stat = await this.fs.stat(path);
    if (!stat?.isFile || stat.size === 0) throw new ConversionError('VERIFICATION_FAILED', 'The converter produced an empty file.');
    if (target.textBased) return; // no magic bytes to check
    const detected = await this.detector.detect(path);
    if (detected.confidence !== 'magic' || !detected.format) return;
    const actual = this.formats.get(detected.format);
    // m4a/alac share a container; accept same-category, same-container matches.
    const compatible = detected.format === target.id || (actual && sameContainer(actual, target));
    if (!compatible) {
      throw new ConversionError('VERIFICATION_FAILED', `Output verification failed: expected ${target.name} but produced ${actual?.name ?? detected.format}.`);
    }
  }
}

function sameContainer(a: FormatDescriptor, b: FormatDescriptor): boolean {
  return a.category === b.category && a.extensions.some((e) => b.extensions.includes(e));
}

function issueCode(code: string | undefined) {
  const known = ['CORRUPT_INPUT', 'MISSING_CODEC', 'MISSING_TOOL', 'UNSUPPORTED_FORMAT', 'INVALID_OPTIONS', 'INPUT_TOO_LARGE'] as const;
  return (known as readonly string[]).includes(code ?? '') ? (code as (typeof known)[number]) : 'CORRUPT_INPUT';
}

function routeIds(route: Route): string[] {
  return route.map((s) => `${s.from}→${s.to} (${s.plugin.id})`);
}

export function describeRoute(route: Route): string {
  return [route[0]?.from, ...route.map((s) => s.to)].join(' → ') + `  [${route.map((s) => s.plugin.id).join(', ')}]`;
}

export function formatBytes(n: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 10 || i === 0 ? 0 : 1)} ${units[i]}`;
}
