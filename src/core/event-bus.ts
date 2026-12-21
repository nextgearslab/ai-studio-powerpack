import type { PowerpackEvents, TypedEventBus } from './types';

type Handler<T> = (payload: T) => void;

export class EventBus implements TypedEventBus {
  private readonly listeners = new Map<keyof PowerpackEvents, Set<Handler<unknown>>>();

  on<K extends keyof PowerpackEvents>(event: K, handler: Handler<PowerpackEvents[K]>): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(handler as Handler<unknown>);
    return () => this.off(event, handler);
  }

  once<K extends keyof PowerpackEvents>(event: K, handler: Handler<PowerpackEvents[K]>): () => void {
    const wrapped: Handler<PowerpackEvents[K]> = (payload) => {
      this.off(event, wrapped);
      handler(payload);
    };
    return this.on(event, wrapped);
  }

  off<K extends keyof PowerpackEvents>(event: K, handler: Handler<PowerpackEvents[K]>): void {
    const set = this.listeners.get(event);
    if (!set) return;
    set.delete(handler as Handler<unknown>);
    if (set.size === 0) {
      this.listeners.delete(event);
    }
  }

  emit<K extends keyof PowerpackEvents>(event: K, payload: PowerpackEvents[K]): void {
    const set = this.listeners.get(event);
    if (!set || set.size === 0) return;
    // Snapshot so handlers mutating subscriptions mid-emit never skip or loop
    const snapshot = Array.from(set);
    for (const handler of snapshot) {
      try {
        handler(payload);
      } catch (err) {
        console.error(`[AI Studio Powerpack] EventBus handler error for "${String(event)}":`, err);
      }
    }
  }

  clear(): void {
    this.listeners.clear();
  }
}
