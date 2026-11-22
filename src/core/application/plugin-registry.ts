import type { FormatId } from '../domain/format';
import { pluginSupports, type ConverterPlugin } from '../domain/plugin';
import type { FormatRegistry } from './format-registry';

export interface RouteStep {
  readonly plugin: ConverterPlugin;
  readonly from: FormatId;
  readonly to: FormatId;
}

export type Route = readonly RouteStep[];

/**
 * Holds converter plugins and plans conversions across them.
 *
 * Conversions are a graph problem: formats are nodes and each plugin
 * contributes edges. A route may hop through intermediates (DOCX → HTML → PDF),
 * so adding one plugin can unlock many new pairs without touching the others.
 */
export class PluginRegistry {
  private readonly plugins = new Map<string, ConverterPlugin>();

  constructor(private readonly formats: FormatRegistry, private readonly maxHops = 3) {}

  register(plugin: ConverterPlugin): void {
    if (this.plugins.has(plugin.id)) throw new Error(`Plugin "${plugin.id}" is already registered`);
    for (const id of [...plugin.supportedInputs, ...plugin.supportedOutputs]) {
      if (!this.formats.has(id)) throw new Error(`Plugin "${plugin.id}" references unknown format "${id}"`);
    }
    this.plugins.set(plugin.id, plugin);
  }

  unregister(id: string): void {
    this.plugins.delete(id);
  }

  list(): ConverterPlugin[] {
    return [...this.plugins.values()];
  }

  /** Plugins that can do from → to in one step, best first. */
  direct(from: FormatId, to: FormatId): ConverterPlugin[] {
    return this.list()
      .filter((p) => pluginSupports(p, from, to))
      .sort((a, b) => (b.priority ?? 50) - (a.priority ?? 50));
  }

  /**
   * Best route from → to. Fewest hops wins; ties go to the highest total priority.
   * Same-format "conversions" (resize a PNG into a PNG) are allowed when a plugin
   * explicitly supports the pair.
   */
  planRoute(from: FormatId, to: FormatId): Route | null {
    const best = this.direct(from, to)[0];
    if (best) return [{ plugin: best, from, to }];

    type Node = { format: FormatId; path: RouteStep[]; score: number };
    let frontier: Node[] = [{ format: from, path: [], score: 0 }];
    const visited = new Set<FormatId>([from]);

    for (let hop = 1; hop <= this.maxHops; hop++) {
      const next = new Map<FormatId, Node>();
      const finishes: Node[] = [];
      for (const node of frontier) {
        for (const [target, plugin] of this.edgesFrom(node.format)) {
          const step: RouteStep = { plugin, from: node.format, to: target };
          const candidate: Node = { format: target, path: [...node.path, step], score: node.score + (plugin.priority ?? 50) };
          if (target === to) finishes.push(candidate);
          else if (!visited.has(target)) {
            const existing = next.get(target);
            if (!existing || existing.score < candidate.score) next.set(target, candidate);
          }
        }
      }
      if (finishes.length > 0) {
        finishes.sort((a, b) => b.score - a.score);
        return finishes[0]!.path;
      }
      for (const f of next.keys()) visited.add(f);
      frontier = [...next.values()];
      if (frontier.length === 0) break;
    }
    return null;
  }

  /** Every format reachable from `from`, for populating the "convert to" picker. */
  reachableFrom(from: FormatId): FormatId[] {
    const result = new Set<FormatId>();
    let frontier = new Set<FormatId>([from]);
    const visited = new Set<FormatId>([from]);
    for (let hop = 1; hop <= this.maxHops; hop++) {
      const next = new Set<FormatId>();
      for (const f of frontier) {
        for (const [target] of this.edgesFrom(f)) {
          result.add(target);
          if (!visited.has(target)) {
            visited.add(target);
            next.add(target);
          }
        }
      }
      frontier = next;
    }
    // A same-format target is only meaningful when some plugin supports it directly.
    if (this.direct(from, from).length > 0) result.add(from);
    else result.delete(from);
    return [...result];
  }

  /** Best plugin per outgoing edge. Self-loops are excluded from graph search. */
  private edgesFrom(from: FormatId): Map<FormatId, ConverterPlugin> {
    const edges = new Map<FormatId, ConverterPlugin>();
    for (const p of this.plugins.values()) {
      if (!p.supportedInputs.includes(from)) continue;
      for (const to of p.supportedOutputs) {
        if (to === from || !pluginSupports(p, from, to)) continue;
        const current = edges.get(to);
        if (!current || (current.priority ?? 50) < (p.priority ?? 50)) edges.set(to, p);
      }
    }
    return edges;
  }
}
