import {
  LOCAL_MIRROR_KEYS,
  type BridgePongPayload,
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
const WIRE_PREFIX = `${CHANNEL_TAG}:`;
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
  | { type: 'aispp:stale-net-blocked'; payload: NetStaleBlockedEvent }
  | { type: 'aispp:pong'; payload: BridgePongPayload };

export type IsoToMainMessage =
  | { type: 'bridge:ready'; payload: { flags: MainWorldFlags } }
  | { type: 'bridge:set-flag'; payload: { flag: MainWorldFlagKey; enabled: boolean } }
  | { type: 'bridge:set-flags'; payload: { flags: Partial<MainWorldFlags> } }
  | { type: 'bridge:request-stats'; payload: Record<string, never> }
  | { type: 'aispp:stale-lock'; payload: { chatId: string | null; locked: boolean } }
  | { type: 'aispp:ping'; payload: { nonce: string; ts: number } };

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

/**
 * Serializes a cross-world bridge envelope to a primitive JSON string so
 * `window.postMessage` never leaks cross-compartment object references or
 * triggers Firefox Xray wrapper property-access errors.
 */
export function serializeBridgeEnvelope<
  TDir extends 'main->iso' | 'iso->main',
  TMsg,
>(dir: TDir, msg: TMsg): string {
  const envelope: WireEnvelope<TDir, TMsg> = {
    __channel: CHANNEL_TAG,
    dir,
    msg,
  };
  return `${WIRE_PREFIX}${JSON.stringify(envelope)}`;
}

/**
 * Parses an incoming bridge message into a fresh local-compartment envelope.
 * Accepts both the primitive string wire format and legacy plain-object envelopes.
 */
export function deserializeBridgeEnvelope(
  data: unknown
): WireEnvelope<'main->iso' | 'iso->main', unknown> | null {
  let candidate: unknown = null;

  if (typeof data === 'string') {
    if (!data.startsWith(WIRE_PREFIX)) return null;
    try {
      candidate = JSON.parse(data.slice(WIRE_PREFIX.length));
    } catch {
      return null;
    }
  } else if (data && typeof data === 'object') {
    const rec = data as Partial<WireEnvelope<'main->iso' | 'iso->main', unknown>>;
    if (rec.__channel !== CHANNEL_TAG) return null;
    try {
      candidate = JSON.parse(JSON.stringify(rec));
    } catch {
      return null;
    }
  } else {
    return null;
  }

  if (!candidate || typeof candidate !== 'object') return null;
  const env = candidate as Partial<WireEnvelope<'main->iso' | 'iso->main', unknown>>;
  if (env.__channel !== CHANNEL_TAG) return null;
  if (env.dir !== 'main->iso' && env.dir !== 'iso->main') return null;
  if (!env.msg || typeof env.msg !== 'object') return null;

  return {
    __channel: CHANNEL_TAG,
    dir: env.dir,
    msg: env.msg,
  };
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
  private readonly onPing?: () => BridgePongPayload;

  constructor(opts: {
    initialFlags: MainWorldFlags;
    onFlagsChange: (flags: MainWorldFlags) => void;
    onStatsRequest: () => HookStatsSnapshot;
    onStaleLock?: (chatId: string | null, locked: boolean) => void;
    onPing?: () => BridgePongPayload;
  }) {
    this.flags = { ...opts.initialFlags };
    this.onFlagsChange = opts.onFlagsChange;
    this.onStatsRequest = opts.onStatsRequest;
    this.onStaleLock = opts.onStaleLock;
    this.onPing = opts.onPing;

    window.addEventListener('message', (event) => {
      if (event.source !== window || event.origin !== window.location.origin) return;
      const env = deserializeBridgeEnvelope(event.data);
      if (env) {
        if (env.dir !== 'iso->main') return;
        this.handleIsoMessage(env.msg as IsoToMainMessage);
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
      window.postMessage(
        serializeBridgeEnvelope('main->iso', msg),
        window.location.origin
      );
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
    } else if (msg.type === 'aispp:ping') {
      const pong = this.onPing
        ? this.onPing()
        : {
            ok: true,
            hooks: { fetch: false, xhr: false, history: false, matchMedia: false },
            ts: Date.now(),
          };
      this.postRaw({
        type: 'aispp:pong',
        payload: { ...pong, nonce: msg.payload.nonce },
      });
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
  private readonly pendingPings = new Map<
    string,
    { resolve: (pong: BridgePongPayload | null) => void; timerId: number }
  >();
  private pingSeq = 0;

  constructor(bus: TypedEventBus) {
    this.bus = bus;
    this.listener = (event: MessageEvent) => {
      if (event.source !== window || event.origin !== window.location.origin) return;
      const env = deserializeBridgeEnvelope(event.data);
      if (env) {
        if (env.dir !== 'main->iso') return;
        this.dispatchToBus(env.msg as MainToIsoMessage);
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

  ping(timeoutMs = 500): Promise<BridgePongPayload | null> {
    const nonce = `p_${Date.now()}_${++this.pingSeq}`;
    return new Promise((resolve) => {
      const timerId = window.setTimeout(() => {
        if (this.pendingPings.delete(nonce)) {
          resolve(null);
        }
      }, Math.max(50, timeoutMs));

      this.pendingPings.set(nonce, { resolve, timerId });
      this.post({ type: 'aispp:ping', payload: { nonce, ts: Date.now() } });
    });
  }

  dispose(): void {
    window.removeEventListener('message', this.listener);
    for (const pending of this.pendingPings.values()) {
      window.clearTimeout(pending.timerId);
      pending.resolve(null);
    }
    this.pendingPings.clear();
  }

  private post(msg: IsoToMainMessage): void {
    try {
      window.postMessage(
        serializeBridgeEnvelope('iso->main', msg),
        window.location.origin
      );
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
      case 'aispp:pong':
        this.resolvePong(msg.payload);
        break;
    }
  }

  private resolvePong(payload: BridgePongPayload): void {
    if (payload.nonce) {
      const pending = this.pendingPings.get(payload.nonce);
      if (pending) {
        window.clearTimeout(pending.timerId);
        this.pendingPings.delete(payload.nonce);
        pending.resolve(payload);
        return;
      }
    }
    for (const [key, pending] of Array.from(this.pendingPings.entries())) {
      window.clearTimeout(pending.timerId);
      this.pendingPings.delete(key);
      pending.resolve(payload);
    }
  }
}
