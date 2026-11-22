/**
 * Minimal dependency-injection container. Typed tokens, lazy singletons,
 * no decorators or reflection. The composition root (src/main/composition.ts)
 * is the only place that knows concrete classes.
 */
export interface Token<T> {
  readonly key: symbol;
  readonly __type?: T;
}

export function token<T>(description: string): Token<T> {
  return { key: Symbol(description) };
}

type Factory<T> = (c: Container) => T;

export class Container {
  private readonly factories = new Map<symbol, Factory<unknown>>();
  private readonly instances = new Map<symbol, unknown>();
  private readonly resolving = new Set<symbol>();

  register<T>(t: Token<T>, factory: Factory<T>): this {
    this.factories.set(t.key, factory);
    this.instances.delete(t.key);
    return this;
  }

  value<T>(t: Token<T>, instance: T): this {
    this.instances.set(t.key, instance);
    return this;
  }

  get<T>(t: Token<T>): T {
    if (this.instances.has(t.key)) return this.instances.get(t.key) as T;
    const factory = this.factories.get(t.key);
    if (!factory) throw new Error(`No provider for ${t.key.description}`);
    if (this.resolving.has(t.key)) throw new Error(`Circular dependency on ${t.key.description}`);
    this.resolving.add(t.key);
    try {
      const instance = factory(this) as T;
      this.instances.set(t.key, instance);
      return instance;
    } finally {
      this.resolving.delete(t.key);
    }
  }
}
