import {
  LOCAL_MIRROR_KEYS,
  type HookStatsSnapshot,
  type MainBridgeClient,
  type MainWorldFlagKey,
  type MainWorldFlags,
  type NetAbortedEvent,
  type NetDriveSaveEvent,
  type NetHookErrorEvent,
  type NetRpcCompleteEvent,
  type NetStaleBlockedEvent,
  type RouteChangeEvent,
  type StaleBlockedEndpoint,
  type TypedEventBus,
} from './types';

const CHANNEL_TAG = 'aispp-bridge-v1';
const MAX_EARLY_QUEUE = 100;

export const STALE_TAB_BLOCKED_ERROR_NAME = 'StaleTabBlockedError';

export function isStaleTabBlockedError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const rec = err as { name?: unknown; message?: unknown };
  return (
    rec.name === STALE_TAB_BLOCKED_ERROR_NAME ||
    (typeof rec.message === 'string' &&
      (rec.message.includes(STALE_TAB_BLOCKED_ERROR_NAME) ||
        rec.message.includes('Stale Tab Guard')))
  );
}

export const DEFAULT_MAIN_FLAGS: MainWorldFlags = {
  noIdleMatchMedia: true,
  noIdleKeepAlive: true,
  usageMeterNet: true,
};

export function readMainFlagsSync(): MainWorldFlags {
  try {
    const raw = localStorage.getItem(LOCAL_MIRROR_KEYS.MAIN_FLAGS);
    if (!raw) return { ...DEFAULT_MAIN_FLAGS };
    const parsed = JSON.parse(raw) as Partial<MainWorldFlags>;
    return {
      noIdleMatchMedia: parsed.noIdleMatchMedia !== false,
      noIdleKeepAlive: parsed.noIdleKeepAlive !== false,
      usageMeterNet: parsed.usageMeterNet !== false,
    };
  } catch {
    return { ...DEFAULT_MAIN_FLAGS };
  }
}

export function writeMainFlagsSync(partial: Partial<MainWorldFlags>): MainWorldFlags {
  const next: MainWorldFlags = { ...readMainFlagsSync(), ...partial };
  try {
    localStorage.setItem(LOCAL_MIRROR_KEYS.MAIN_FLAGS, JSON.stringify(next));
  } catch {
    // Ignore storage quota / disabled localStorage errors
  }
  return next;
}

export type MainToIsoMessage =
  | { type: 'route:change'; payload: RouteChangeEvent }
  | { type: 'net:rpc-complete'; payload: NetRpcCompleteEvent }
  | { type: 'net:drive-save'; payload: NetDriveSaveEvent }
  | { type: 'net:hook-error'; payload: NetHookErrorEvent }
  | { type: 'net:aborted'; payload: NetAbortedEvent }
  | { type: 'net:stats'; payload: HookStatsSnapshot }
  | { type: 'aispp:stale-net-blocked'; payload: NetStaleBlockedEvent };

export type IsoToMainMessage =
  | { type: 'bridge:ready'; payload: { flags: MainWorldFlags } }
  | { type: 'bridge:set-flag'; payload: { flag: MainWorldFlagKey; enabled: boolean } }
  | { type: 'bridge:set-flags'; payload: { flags: Partial<MainWorldFlags> } }
  | { type: 'bridge:request-stats'; payload: Record<string, never> }
  | { type: 'aispp:stale-lock'; payload: { chatId: string | null; locked: boolean } };

interface DirectStaleLockMessage {
  source: 'aispp-content';
  type: 'aispp:stale-lock';
  chatId: string | null;
  locked: boolean;
}

interface DirectStaleBlockedMessage {
  type: 'aispp:stale-net-blocked';
  chatId: string;
  endpoint: StaleBlockedEndpoint;
  ts: number;
}

interface WireEnvelope<TDir extends 'main->iso' | 'iso->main', TMsg> {
  __channel: typeof CHANNEL_TAG;
  dir: TDir;
  msg: TMsg;
}

function isValidBridgeEvent(event: MessageEvent): boolean {
  if (event.source !== window) return false;
  if (event.origin !== window.location.origin) return false;
  const data = event.data as Partial<WireEnvelope<'main->iso' | 'iso->main', unknown>> | null;
  return Boolean(data && typeof data === 'object' && data.__channel === CHANNEL_TAG);
}

/**
 * Host side running in MAIN world at document_start.
 * Buffers early events until ISOLATED sends `bridge:ready`.
 */
export class MainBridgeHost {
  private isoReady = false;
  private readonly earlyQueue: MainToIsoMessage[] = [];
  private flags: MainWorldFlags;
  private readonly onFlagsChange: (flags: MainWorldFlags) => void;
  private readonly onStatsRequest: () => HookStatsSnapshot;
  private readonly onStaleLock?: (chatId: string | null, locked: boolean) => void;

  constructor(opts: {
    initialFlags: MainWorldFlags;
    onFlagsChange: (flags: MainWorldFlags) => void;
    onStatsRequest: () => HookStatsSnapshot;
    onStaleLock?: (chatId: string | null, locked: boolean) => void;
  }) {
    this.flags = { ...opts.initialFlags };
    this.onFlagsChange = opts.onFlagsChange;
    this.onStatsRequest = opts.onStatsRequest;
    this.onStaleLock = opts.onStaleLock;

    window.addEventListener('message', (event) => {
      if (event.source !== window || event.origin !== window.location.origin) return;
      if (isValidBridgeEvent(event)) {
        const env = event.data as WireEnvelope<'iso->main', IsoToMainMessage>;
        if (env.dir !== 'iso->main' || !env.msg) return;
        this.handleIsoMessage(env.msg);
        return;
      }
      const raw = event.data as Partial<DirectStaleLockMessage> | null;
      if (
        raw &&
        typeof raw === 'object' &&
        raw.source === 'aispp-content' &&
        raw.type === 'aispp:stale-lock'
      ) {
        this.onStaleLock?.(typeof raw.chatId === 'string' ? raw.chatId : null, Boolean(raw.locked));
      }
    });
  }

  getFlags(): MainWorldFlags {
    return this.flags;
  }

  send(msg: MainToIsoMessage): void {
    if (!this.isoReady) {
      if (this.earlyQueue.length >= MAX_EARLY_QUEUE) {
        this.earlyQueue.shift();
      }
      this.earlyQueue.push(msg);
      return;
    }
    this.postRaw(msg);
  }

  private postRaw(msg: MainToIsoMessage): void {
    try {
      const envelope: WireEnvelope<'main->iso', MainToIsoMessage> = {
        __channel: CHANNEL_TAG,
        dir: 'main->iso',
        msg,
      };
      window.postMessage(envelope, window.location.origin);
    } catch {
      // Ignore postMessage errors during teardown
    }
  }

  private handleIsoMessage(msg: IsoToMainMessage): void {
    if (msg.type === 'bridge:ready') {
      this.flags = { ...this.flags, ...msg.payload.flags };
      this.onFlagsChange(this.flags);
      this.isoReady = true;
      while (this.earlyQueue.length > 0) {
        const queued = this.earlyQueue.shift();
        if (queued) this.postRaw(queued);
      }
      this.postRaw({ type: 'net:stats', payload: this.onStatsRequest() });
    } else if (msg.type === 'bridge:set-flag') {
      this.flags = { ...this.flags, [msg.payload.flag]: msg.payload.enabled };
      this.onFlagsChange(this.flags);
    } else if (msg.type === 'bridge:set-flags') {
      this.flags = { ...this.flags, ...msg.payload.flags };
      this.onFlagsChange(this.flags);
    } else if (msg.type === 'bridge:request-stats') {
      this.postRaw({ type: 'net:stats', payload: this.onStatsRequest() });
    } else if (msg.type === 'aispp:stale-lock') {
      this.onStaleLock?.(msg.payload.chatId, Boolean(msg.payload.locked));
    }
  }
}

/**
 * Client side running in ISOLATED world.
 * Forwards MAIN events onto the core EventBus and mirrors flags to localStorage synchronously.
 */
export class IsolatedBridgeClient implements MainBridgeClient {
  private readonly bus: TypedEventBus;
  private readonly listener: (event: MessageEvent) => void;

  constructor(bus: TypedEventBus) {
    this.bus = bus;
    this.listener = (event: MessageEvent) => {
      if (event.source !== window || event.origin !== window.location.origin) return;
      if (isValidBridgeEvent(event)) {
        const env = event.data as WireEnvelope<'main->iso', MainToIsoMessage>;
        if (env.dir !== 'main->iso' || !env.msg) return;
        this.dispatchToBus(env.msg);
        return;
      }
      const raw = event.data as Partial<DirectStaleBlockedMessage> | null;
      if (
        raw &&
        typeof raw === 'object' &&
        raw.type === 'aispp:stale-net-blocked' &&
        typeof raw.chatId === 'string' &&
        (raw.endpoint === 'GenerateContent' || raw.endpoint === 'UpdatePrompt')
      ) {
        this.bus.emit('aispp:stale-net-blocked', {
          chatId: raw.chatId,
          endpoint: raw.endpoint,
          ts: typeof raw.ts === 'number' ? raw.ts : Date.now(),
        });
      }
    };
    window.addEventListener('message', this.listener);
  }

  connect(initialFlags: MainWorldFlags): void {
    const synced = writeMainFlagsSync(initialFlags);
    this.post({ type: 'bridge:ready', payload: { flags: synced } });
  }

  setFlag(flag: MainWorldFlagKey, enabled: boolean): void {
    writeMainFlagsSync({ [flag]: enabled });
    this.post({ type: 'bridge:set-flag', payload: { flag, enabled } });
  }

  setFlags(partial: Partial<MainWorldFlags>): void {
    writeMainFlagsSync(partial);
    this.post({ type: 'bridge:set-flags', payload: { flags: partial } });
  }

  requestStats(): void {
    this.post({ type: 'bridge:request-stats', payload: {} });
  }

  setStaleLock(chatId: string | null, locked: boolean): void {
    this.post({ type: 'aispp:stale-lock', payload: { chatId, locked } });
  }

  dispose(): void {
    window.removeEventListener('message', this.listener);
  }

  private post(msg: IsoToMainMessage): void {
    try {
      const envelope: WireEnvelope<'iso->main', IsoToMainMessage> = {
        __channel: CHANNEL_TAG,
        dir: 'iso->main',
        msg,
      };
      window.postMessage(envelope, window.location.origin);
    } catch {
      // Ignore postMessage failures
    }
  }

  private dispatchToBus(msg: MainToIsoMessage): void {
    switch (msg.type) {
      case 'route:change':
        this.bus.emit('route:change', msg.payload);
        break;
      case 'net:rpc-complete':
        this.bus.emit('net:rpc-complete', msg.payload);
        break;
      case 'net:drive-save':
        this.bus.emit('net:drive-save', msg.payload);
        break;
      case 'net:hook-error':
        this.bus.emit('net:hook-error', msg.payload);
        break;
      case 'net:aborted':
        this.bus.emit('net:aborted', msg.payload);
        break;
      case 'net:stats':
        this.bus.emit('net:stats', msg.payload);
        break;
      case 'aispp:stale-net-blocked':
        this.bus.emit('aispp:stale-net-blocked', msg.payload);
        break;
    }
  }
}
