import { readdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { ConversionRequest, ConversionResult, InputFile, ValidationResult } from '../../../core/domain/conversion';
import { VALID } from '../../../core/domain/conversion';
import { ConversionError } from '../../../core/domain/errors';
import type { FormatDescriptor, MediaCategory } from '../../../core/domain/format';
import type { ConversionContext, ConverterPlugin } from '../../../core/domain/plugin';
import type { PluginEnvironment, PluginModule } from '../../../core/application/plugin-loader';
import type { ProcessRunner } from '../../../core/application/ports';
import { assertExitOk } from '../../process/node-process-runner';

/**
 * Declarative plugins: a JSON manifest maps format pairs to a command-line
 * tool and an argument template. This is the third-party extension point,
 * and it is sandboxed by construction:
 *   - no plugin code runs in our process; the manifest is data;
 *   - the tool is spawned without a shell, so arguments can't inject commands;
 *   - placeholders only expand to paths we generated or to validated integers;
 *   - script interpreters and shells are refused as commands;
 *   - the tool runs with cwd = the job's private temp dir and a timeout.
 */
export interface ManifestConversion {
  from: string[];
  to: string[];
  args: string[];
  /** Overrides the manifest-level command for this conversion. */
  command?: string;
}

export interface PluginManifest {
  schemaVersion: 1;
  id: string;
  name: string;
  description?: string;
  category: MediaCategory;
  command: string;
  candidates?: string[];
  priority?: number;
  timeoutSec?: number;
  defaults?: Record<string, number>;
  formats?: (FormatDescriptor & { magic?: { offset: number; hex: string }[] })[];
  conversions: ManifestConversion[];
}

const PLACEHOLDERS = new Set(['input', 'output', 'tempDir', 'quality', 'width', 'height', 'bitrate', 'sampleRate']);
const FORBIDDEN_COMMANDS = /^(cmd|command|powershell|pwsh|bash|sh|zsh|fish|dash|ksh|csh|tcsh|python\d*(\.\d+)?|py|node|deno|bun|perl|ruby|php|lua|wscript|cscript|mshta|rundll32|regsvr32|osascript|env|sudo|doas|su|java|javaw)(\.exe)?$/i;

export function validateManifest(raw: unknown, source: string): PluginManifest {
  const m = raw as Partial<PluginManifest>;
  const fail = (msg: string): never => {
    throw new Error(`${source}: ${msg}`);
  };
  if (!m || typeof m !== 'object') fail('manifest must be an object');
  if (m.schemaVersion !== 1) fail('schemaVersion must be 1');
  if (typeof m.id !== 'string' || !/^[a-z0-9][a-z0-9-]{1,40}$/.test(m.id)) fail('id must be lowercase letters, digits and dashes');
  if (typeof m.name !== 'string' || !m.name) fail('name is required');
  if (!['audio', 'image', 'document'].includes(m.category as string)) fail('category must be audio, image or document');
  const checkCommand = (c: unknown) => {
    if (typeof c !== 'string' || !c) fail('command is required');
    // Split on both separators: path.basename on POSIX ignores "\\", which would let
    // "C:\\Windows\\System32\\mshta.exe" slip past the check.
    const name = (c as string).split(/[\\/]/).pop() ?? '';
    if (FORBIDDEN_COMMANDS.test(name)) fail(`command "${c}" is a shell or script interpreter, which manifests may not run`);
  };
  checkCommand(m.command);
  if (!Array.isArray(m.conversions) || m.conversions.length === 0) fail('conversions must be a non-empty array');
  for (const c of m.conversions!) {
    if (!Array.isArray(c.from) || !Array.isArray(c.to) || !Array.isArray(c.args)) fail('each conversion needs from[], to[] and args[]');
    if (c.command !== undefined) checkCommand(c.command);
    if (!c.args.some((a) => a.includes('{input}')) || !c.args.some((a) => a.includes('{output}'))) fail('args must reference {input} and {output}');
    for (const a of c.args) {
      if (typeof a !== 'string') fail('args must be strings');
      for (const [, name] of a.matchAll(/\{(\w+)\}/g)) if (!PLACEHOLDERS.has(name!)) fail(`unknown placeholder {${name}}`);
    }
  }
  for (const [k, v] of Object.entries(m.defaults ?? {})) if (!Number.isFinite(v)) fail(`default "${k}" must be a number`);
  return m as PluginManifest;
}

export class ManifestPlugin implements ConverterPlugin {
  readonly id: string;
  readonly name: string;
  readonly category: MediaCategory;
  readonly supportedInputs: string[];
  readonly supportedOutputs: string[];
  readonly priority: number;

  constructor(private readonly manifest: PluginManifest, private readonly executables: Map<string, string>, private readonly runner: ProcessRunner) {
    this.id = `manifest:${manifest.id}`;
    this.name = manifest.name;
    this.category = manifest.category;
    this.supportedInputs = [...new Set(manifest.conversions.flatMap((c) => c.from))];
    this.supportedOutputs = [...new Set(manifest.conversions.flatMap((c) => c.to))];
    this.priority = Math.max(1, Math.min(90, manifest.priority ?? 45));
  }

  private conversionFor(from: string, to: string) {
    return this.manifest.conversions.find((c) => c.from.includes(from) && c.to.includes(to) && this.executables.has(c.command ?? this.manifest.command));
  }

  canConvert(from: string, to: string): boolean {
    return !!this.conversionFor(from, to);
  }

  async validate(_input: InputFile): Promise<ValidationResult> {
    return VALID;
  }

  async convert(req: ConversionRequest, ctx: ConversionContext): Promise<ConversionResult> {
    const conv = this.conversionFor(req.input.format, req.outputFormat);
    if (!conv) throw new ConversionError('UNSUPPORTED_FORMAT', `${this.name} cannot convert ${req.input.format} → ${req.outputFormat}`);
    const exe = this.executables.get(conv.command ?? this.manifest.command)!;
    const o = req.options;
    const num = (v: number | undefined, key: string) => {
      const n = v ?? this.manifest.defaults?.[key];
      return n === undefined ? undefined : String(Math.round(n));
    };
    const values: Record<string, string | undefined> = {
      input: req.input.path,
      output: req.outputPath,
      tempDir: ctx.tempDir,
      quality: num(o.image?.quality, 'quality'),
      width: num(o.image?.width, 'width'),
      height: num(o.image?.height, 'height'),
      bitrate: num(o.audio?.bitrateKbps, 'bitrate'),
      sampleRate: num(o.audio?.sampleRate, 'sampleRate'),
    };
    const args: string[] = [];
    for (const a of conv.args) {
      let missing = false;
      const expanded = a.replace(/\{(\w+)\}/g, (_, k: string) => {
        const v = values[k];
        if (v === undefined) missing = true;
        return v ?? '';
      });
      // An argument whose placeholder has no value is dropped together with a preceding flag.
      if (missing) {
        if (args.length && args[args.length - 1]!.startsWith('-')) args.pop();
        continue;
      }
      args.push(expanded);
    }
    const r = await this.runner.run(exe, args, { signal: ctx.signal, cwd: ctx.tempDir, timeoutMs: (this.manifest.timeoutSec ?? 300) * 1000 });
    assertExitOk(this.name, r);
    return { outputs: [req.outputPath], warnings: [] };
  }
}

/** Builds one PluginModule per manifest file found in the given directories. */
export async function discoverManifestModules(dirs: readonly string[], log: (msg: string) => void): Promise<PluginModule[]> {
  const modules: PluginModule[] = [];
  for (const dir of dirs) {
    let files: string[];
    try {
      files = (await readdir(dir)).filter((f) => f.endsWith('.json'));
    } catch {
      continue;
    }
    for (const file of files) {
      const source = join(dir, file);
      let manifest: PluginManifest;
      try {
        manifest = validateManifest(JSON.parse(await readFile(source, 'utf8')), file);
      } catch (err) {
        log(`Ignoring plugin manifest: ${(err as Error).message}`);
        continue;
      }
      modules.push(manifestModule(manifest, source));
    }
  }
  return modules;
}

export function manifestModule(manifest: PluginManifest, source: string): PluginModule {
  return {
    id: `manifest:${manifest.id}`,
    name: manifest.name,
    description: manifest.description ?? `Declarative plugin from ${basename(source)}`,
    async load(env: PluginEnvironment) {
      for (const f of manifest.formats ?? []) if (!env.formats.has(f.id)) env.formats.register(f);
      const commands = new Set([manifest.command, ...manifest.conversions.map((c) => c.command).filter((c): c is string => !!c)]);
      const executables = new Map<string, string>();
      const missing: string[] = [];
      for (const c of commands) {
        const exe = await env.tools.findExecutable(c, manifest.candidates ?? []);
        if (exe) executables.set(c, exe);
        else missing.push(c);
      }
      if (executables.size === 0) return { plugins: [], notes: [`Tool not found: ${missing.join(', ')}`] };
      return { plugins: [new ManifestPlugin(manifest, executables, env.runner)], notes: missing.length ? [`Some conversions disabled; missing: ${missing.join(', ')}`] : [] };
    },
  };
}
