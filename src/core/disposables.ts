import type { DisposableTracker } from './types';

export class PluginDisposables implements DisposableTracker {
  private readonly timeouts = new Set<number>();
  private readonly intervals = new Set<number>();
  private readonly observers = new Set<MutationObserver>();
  private readonly abortControllers = new Set<AbortController>();
  private readonly cleanups = new Set<() => void>();
  private disposed = false;

  setTimeout(fn: () => void, ms: number): number {
    if (this.disposed) return -1;
    const id = window.setTimeout(() => {
      this.timeouts.delete(id);
      if (this.disposed) return;
      try {
        fn();
      } catch (err) {
        console.error('[AI Studio Powerpack] Tracked timeout error:', err);
      }
    }, ms);
    this.timeouts.add(id);
    return id;
  }

  clearTimeout(id: number): void {
    window.clearTimeout(id);
    this.timeouts.delete(id);
  }

  setInterval(fn: () => void, ms: number): number {
    if (this.disposed) return -1;
    const id = window.setInterval(() => {
      if (this.disposed) {
        this.clearInterval(id);
        return;
      }
      try {
        fn();
      } catch (err) {
        console.error('[AI Studio Powerpack] Tracked interval error:', err);
      }
    }, ms);
    this.intervals.add(id);
    return id;
  }

  clearInterval(id: number): void {
    window.clearInterval(id);
    this.intervals.delete(id);
  }

  addEventListener<K extends keyof WindowEventMap>(
    target: Window,
    type: K,
    listener: (ev: WindowEventMap[K]) => void,
    options?: boolean | AddEventListenerOptions
  ): () => void;
  addEventListener<K extends keyof DocumentEventMap>(
    target: Document,
    type: K,
    listener: (ev: DocumentEventMap[K]) => void,
    options?: boolean | AddEventListenerOptions
  ): () => void;
  addEventListener(
    target: EventTarget,
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions
  ): () => void;
  addEventListener(
    target: EventTarget,
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions
  ): () => void {
    if (this.disposed) return () => {};
    target.addEventListener(type, listener, options);
    const remove = () => {
      target.removeEventListener(type, listener, options);
      this.cleanups.delete(remove);
    };
    this.cleanups.add(remove);
    return remove;
  }

  observeMutations(
    target: Node,
    options: MutationObserverInit,
    callback: MutationCallback
  ): MutationObserver {
    const observer = new MutationObserver((records, obs) => {
      if (this.disposed) return;
      try {
        callback(records, obs);
      } catch (err) {
        console.error('[AI Studio Powerpack] Tracked MutationObserver error:', err);
      }
    });
    if (!this.disposed) {
      observer.observe(target, options);
      this.observers.add(observer);
    }
    return observer;
  }

  createAbortController(): AbortController {
    const ac = new AbortController();
    if (this.disposed) {
      ac.abort();
      return ac;
    }
    this.abortControllers.add(ac);
    return ac;
  }

  track(cleanup: () => void): () => void {
    if (this.disposed) {
      try {
        cleanup();
      } catch {}
      return () => {};
    }
    const wrapped = () => {
      this.cleanups.delete(wrapped);
      cleanup();
    };
    this.cleanups.add(wrapped);
    return wrapped;
  }

  disposeAll(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (const id of this.timeouts) {
      window.clearTimeout(id);
    }
    this.timeouts.clear();

    for (const id of this.intervals) {
      window.clearInterval(id);
    }
    this.intervals.clear();

    for (const obs of this.observers) {
      try {
        obs.disconnect();
      } catch {}
    }
    this.observers.clear();

    for (const ac of this.abortControllers) {
      try {
        ac.abort();
      } catch {}
    }
    this.abortControllers.clear();

    for (const cleanup of Array.from(this.cleanups)) {
      try {
        cleanup();
      } catch (err) {
        console.error('[AI Studio Powerpack] Cleanup error:', err);
      }
    }
    this.cleanups.clear();
  }
}
