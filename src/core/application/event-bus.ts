import type { DomainEvent } from '../domain/events';
import type { EventBus } from './ports';

export class InMemoryEventBus implements EventBus {
  private readonly handlers = new Set<(e: DomainEvent) => void>();

  publish(event: DomainEvent): void {
    for (const h of this.handlers) {
      try {
        h(event);
      } catch {
        // A faulty subscriber must never break the publisher.
      }
    }
  }

  subscribe(handler: (e: DomainEvent) => void): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }
}
