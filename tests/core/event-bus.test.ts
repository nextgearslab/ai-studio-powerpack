import { describe, expect, it, vi } from 'vitest';
import { EventBus } from '../../src/core/event-bus';

describe('EventBus', () => {
  it('delivers typed payloads and supports unsubscribe and once', () => {
    const bus = new EventBus();
    const received: Array<string | null> = [];
    const onceCalls: Array<string | null> = [];

    const unsub = bus.on('config:model-changed', ({ model }) => received.push(model));
    bus.once('config:model-changed', ({ model }) => onceCalls.push(model));

    bus.emit('config:model-changed', { model: 'gemini-2.5-pro' });
    bus.emit('config:model-changed', { model: 'gemini-2.5-flash' });
    unsub();
    bus.emit('config:model-changed', { model: null });

    expect(received).toEqual(['gemini-2.5-pro', 'gemini-2.5-flash']);
    expect(onceCalls).toEqual(['gemini-2.5-pro']);
  });

  it('isolates errors in one listener from sibling listeners', () => {
    const bus = new EventBus();
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const secondHandler = vi.fn();

    bus.on('config:model-changed', () => {
      throw new Error('boom');
    });
    bus.on('config:model-changed', secondHandler);

    bus.emit('config:model-changed', { model: 'gemini-2.5-pro' });

    expect(secondHandler).toHaveBeenCalledTimes(1);
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });
});
