import type { FormatDescriptor, FormatId, MediaCategory } from '../domain/format';

export class FormatRegistry {
  private readonly byId = new Map<FormatId, FormatDescriptor>();

  constructor(initial: readonly FormatDescriptor[] = []) {
    for (const f of initial) this.register(f);
  }

  register(format: FormatDescriptor): void {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(format.id)) throw new Error(`Invalid format id "${format.id}"`);
    if (format.extensions.length === 0) throw new Error(`Format ${format.id} needs at least one extension`);
    this.byId.set(format.id, format);
  }

  get(id: FormatId): FormatDescriptor | undefined {
    return this.byId.get(id);
  }

  require(id: FormatId): FormatDescriptor {
    const f = this.byId.get(id);
    if (!f) throw new Error(`Unknown format "${id}"`);
    return f;
  }

  has(id: FormatId): boolean {
    return this.byId.has(id);
  }

  /**
   * Formats that claim an extension. Several can match ("m4a" → m4a, alac);
   * the first registered is the canonical answer.
   */
  byExtension(ext: string): FormatDescriptor[] {
    const e = ext.replace(/^\./, '').toLowerCase();
    return [...this.byId.values()].filter((f) => f.extensions.includes(e));
  }

  list(category?: MediaCategory): FormatDescriptor[] {
    const all = [...this.byId.values()];
    return category ? all.filter((f) => f.category === category) : all;
  }
}
