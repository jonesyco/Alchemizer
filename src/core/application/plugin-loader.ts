import type { ConverterPlugin } from '../domain/plugin';
import type { FormatRegistry } from './format-registry';
import type { PluginRegistry } from './plugin-registry';
import type { AppSettings, HtmlRenderer, Logger, OcrService, PdfRasterizer, ProcessRunner, SpeechSynthesizer, ToolLocator } from './ports';

/** What a plugin module may use while it decides whether it can run here. */
export interface PluginEnvironment {
  readonly tools: ToolLocator;
  readonly runner: ProcessRunner;
  readonly formats: FormatRegistry;
  readonly logger: Logger;
  readonly htmlRenderer: HtmlRenderer | null;
  readonly rasterizer: PdfRasterizer | null;
  readonly ocr: OcrService | null;
  readonly speech: SpeechSynthesizer | null;
  /** Writable directory for caches that survive restarts (resumable read-aloud jobs). */
  readonly cacheDir: string;
  readonly settings: () => Promise<AppSettings>;
}

export interface PluginLoadResult {
  readonly plugins: readonly ConverterPlugin[];
  /** Human-readable notes: missing tools, missing codecs, degraded features. */
  readonly notes?: readonly string[];
}

/**
 * A plugin module is a factory. It inspects the machine (is FFmpeg installed?
 * which encoders does it have?) and returns zero or more converter plugins.
 * Modules that find nothing usable return no plugins instead of throwing.
 */
export interface PluginModule {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  load(env: PluginEnvironment): Promise<PluginLoadResult>;
}

export interface PluginStatus {
  moduleId: string;
  name: string;
  description: string;
  state: 'active' | 'unavailable' | 'error';
  plugins: { id: string; name: string; category: string; inputs: string[]; outputs: string[]; priority: number }[];
  notes: string[];
}

export async function loadPluginModules(modules: readonly PluginModule[], env: PluginEnvironment, registry: PluginRegistry): Promise<PluginStatus[]> {
  const results = await Promise.all(
    modules.map(async (m): Promise<PluginStatus> => {
      try {
        const { plugins, notes = [] } = await m.load(env);
        const registered: PluginStatus['plugins'] = [];
        const allNotes = [...notes];
        for (const p of plugins) {
          try {
            registry.register(p);
            registered.push({ id: p.id, name: p.name, category: p.category, inputs: [...p.supportedInputs], outputs: [...p.supportedOutputs], priority: p.priority ?? 50 });
          } catch (err) {
            allNotes.push(`Could not register ${p.id}: ${(err as Error).message}`);
          }
        }
        return { moduleId: m.id, name: m.name, description: m.description, state: registered.length ? 'active' : 'unavailable', plugins: registered, notes: allNotes };
      } catch (err) {
        env.logger.log('error', `Plugin module ${m.id} failed to load`, err);
        return { moduleId: m.id, name: m.name, description: m.description, state: 'error', plugins: [], notes: [(err as Error).message] };
      }
    }),
  );
  return results;
}
