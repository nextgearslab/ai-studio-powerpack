import type { AiStudioAdapter } from '../adapters/aistudio/types';

export interface RouteChangeEvent {
  url: string;
  pathname: string;
  search: string;
  prevUrl: string;
  prevPathname: string;
  source: 'pushState' | 'replaceState' | 'popstate' | 'init';
}

export interface NetRpcCompleteEvent {
  kind: 'generate' | 'count_tokens' | 'update_prompt';
  url: string;
  reqBodyText: string;
  status: number;
  resText: string;
  preDomTokens: number | null;
  preModel: string | null;
  chatId: string;
  chatTitle: string;
  transport: string;
}

export interface NetDriveSaveEvent {
  url: string;
  reqBodyText: string;
}

/** Emitted from MAIN world when an intercepted generation request is aborted (fetch/XHR AbortError). */
export interface NetAbortedEvent {
  url: string;
  ts: number;
  chatId: string;
  transport: string;
}

export interface NetHookErrorEvent {
  transport: string;
  url: string;
  message: string;
}

export type StaleBlockedEndpoint = 'GenerateContent' | 'UpdatePrompt';

/** Emitted from MAIN world when the stale-tab firewall blocks an outbound write/generation RPC. */
export interface NetStaleBlockedEvent {
  chatId: string;
  endpoint: StaleBlockedEndpoint;
  ts: number;
}

export interface HookStatsSnapshot {
  fetchCalls: number;
  xhrCalls: number;
  responseStreams: number;
  responseMethods: number;
  matchedGen: number;
  matchedCount: number;
  matchedUpdate: number;
  errors: number;
}

export type QuotaLimitKind = 'daily' | 'rate' | 'unknown';

export interface QuotaLimitHitEvent {
  modelId: string;
  kind: QuotaLimitKind;
  message: string;
  resetText?: string;
  source: 'network' | 'dom';
  chatId?: string;
  ts: number;
}

export interface GenerationAttemptEvent {
  chatId?: string;
  modelId?: string;
  source: 'user' | 'programmatic' | 'rerun';
}

export interface UsageTurnRecordedEvent {
  promptId: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  totalTokens: number;
  status: string;
  timestamp: number;
  estimatedCostUsd: number;
  turnId?: string;
}

export interface MainWorldHooksStatus {
  fetch: boolean;
  xhr: boolean;
  history: boolean;
  matchMedia: boolean;
}

export interface BridgePongPayload {
  ok: boolean;
  hooks: MainWorldHooksStatus;
  ts: number;
  nonce?: string;
}

export type HealthSeverity = 'ok' | 'warn' | 'error';
export type HealthCheckStatus = HealthSeverity | 'skipped';
export type HealthCategory = 'core' | 'dom' | 'network' | 'plugin';

export interface HealthCheckResult {
  status: HealthSeverity;
  details?: string;
  hint?: string;
  /** Compact, strictly PII-free structural trace captured at failure/warning time (<= 600 chars). */
  trace?: string;
}

export interface HealthCheckDefinition {
  id: string;
  name: string;
  category: HealthCategory;
  /** Optional predicate so route-specific probes skip cleanly when not applicable */
  applies?: () => boolean;
  /** Runs the probe and returns ok/warn/error with concise details + optional sanitized hint */
  run: () => Promise<HealthCheckResult> | HealthCheckResult;
}

export interface HealthCheckSnapshot {
  id: string;
  name: string;
  category: HealthCategory;
  status: HealthCheckStatus;
  details?: string;
  hint?: string;
  trace?: string;
  ts: number;
  retried?: boolean;
}

export interface HealthAnomaly {
  id: string;
  source: string;
  category: HealthCategory;
  severity: 'warn' | 'error';
  message: string;
  details?: string;
  hint?: string;
  ts: number;
  count: number;
}

export type HealthAnomalyInput = Omit<HealthAnomaly, 'ts' | 'count'>;

export interface HealthSummary {
  overall: HealthSeverity;
  activeIssueCount: number;
  checks: HealthCheckSnapshot[];
  anomalies: HealthAnomaly[];
  dismissedIds: string[];
  lastRunAt: number | null;
  running: boolean;
}

export interface DiagnosticReportMeta {
  version: string;
  routePattern: string;
  enabledPlugins: string[];
  domSnapshot?: string;
  now?: Date;
  buildCommit?: string;
  buildTime?: string;
}

export type PersistedHealthEventKind = 'check-warn' | 'check-fail' | 'anomaly' | 'error';

export interface PersistedHealthEvent {
  id: string;
  fingerprint: string;
  kind: PersistedHealthEventKind;
  sourceId: string;
  label: string;
  category?: string;
  severity: 'warn' | 'fail';
  message: string;
  details?: string;
  trace?: string;
  route: string;
  version: string;
  buildCommit?: string;
  buildTime?: string;
  firstSeenAt: number;
  lastSeenAt: number;
  count: number;
  domSnapshot?: string;
}

export interface DomPickerResult {
  canceled: boolean;
  levels?: number;
  payloadJson?: string;
}

export interface HealthMonitorApi {
  registerCheck(def: HealthCheckDefinition): () => void;
  reportAnomaly(input: HealthAnomalyInput): HealthAnomaly;
  reportError(
    sourceId: string,
    err: unknown,
    opts?: { label?: string; category?: HealthCategory }
  ): HealthAnomaly;
  clearAnomaly(id: string): void;
  clearAllAnomalies(): void;
  dismissIssue(id: string): void;
  undismissAll(): void;
  runAllChecks(): Promise<HealthSummary>;
  getSummary(): HealthSummary;
  subscribe(listener: (summary: HealthSummary) => void): () => void;
  buildDiagnosticReport(meta: DiagnosticReportMeta): string;
  getHistory(): PersistedHealthEvent[];
  clearHistory(): Promise<void>;
  buildIncidentReport(eventId: string): string;
  buildHistoryReport(): string;
}

export interface AnchorRectLike {
  top: number;
  left: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface LineageTogglePopoverEvent {
  promptId: string;
  anchorRect: AnchorRectLike;
  preferredSide?: 'right' | 'bottom';
  onStateChange?: (open: boolean) => void;
}

export interface PinsToggleEvent {
  id: string;
  title?: string;
  followLineage?: boolean;
  onHandled?: (result: { pinned: boolean; count: number }) => void;
}

export interface PinsAvailabilityEvent {
  available: boolean;
}

export interface PinsQueryAvailabilityEvent {
  onRespond: (available: boolean) => void;
}

export interface PowerpackEvents {
  'route:change': RouteChangeEvent;
  'config:model-changed': { model: string | null };
  'plugin:toggled': { id: string; enabled: boolean };
  'plugin:settings-changed': { id: string; settings: Record<string, unknown> };
  'net:rpc-complete': NetRpcCompleteEvent;
  'net:drive-save': NetDriveSaveEvent;
  'net:hook-error': NetHookErrorEvent;
  'net:aborted': NetAbortedEvent;
  'net:stats': HookStatsSnapshot;
  'aispp:stale-net-blocked': NetStaleBlockedEvent;
  'quota:limit-hit': QuotaLimitHitEvent;
  'usage:turn-recorded': UsageTurnRecordedEvent;
  'lineage:open-map': { promptId?: string; rootId?: string };
  'lineage:toggle-popover': LineageTogglePopoverEvent;
  'pins:toggle': PinsToggleEvent;
  'pins:availability': PinsAvailabilityEvent;
  'pins:query-availability': PinsQueryAvailabilityEvent;
  'aistudio:generation-attempt': GenerationAttemptEvent;
  'ui:open-settings': { pluginId?: string };
  'ui:reset-positions': Record<string, never>;
  [customEvent: `custom:${string}`]: unknown;
}

export interface MainWorldFlags {
  noIdleMatchMedia: boolean;
  noIdleKeepAlive: boolean;
  usageMeterNet: boolean;
}

export type MainWorldFlagKey = keyof MainWorldFlags;

export interface ToastAction {
  label: string;
  onClick: () => void | Promise<void>;
}

export interface ToastOptions {
  level?: 'info' | 'warn' | 'error';
  actions?: ToastAction[];
  durationMs?: number;
}

export interface ToolbarButtonDef {
  id: string;
  label: string;
  title?: string;
  icon?: string;
  onClick: () => void | Promise<void>;
}

export type QuickActionGroup = 'navigation' | 'workflow' | 'writing' | 'view' | 'other';

export interface QuickActionDef {
  id: string;
  label: string;
  icon?: string;
  shortcut?: string;
  group?: QuickActionGroup;
  /** When true, surfaces in the Alt+K Command Palette without cluttering the compact ⋮ quick menu. */
  paletteOnly?: boolean;
  pluginId?: string;
  pluginName?: string;
  onClick: () => void | Promise<void>;
}

export interface CommandPaletteSnippetPart {
  text: string;
  match: boolean;
}

export interface CommandPaletteDynamicItem {
  id: string;
  label: string;
  subtitle?: string;
  description?: string;
  icon?: string;
  shortcut?: string;
  badges?: string[];
  snippetParts?: CommandPaletteSnippetPart[];
  /** Higher values rank earlier among dynamic hits. */
  rankScore?: number;
  /** Optional provider/source tag. */
  source?: string;
  /** Optional static command IDs (e.g. 'qa:<plugin>:<action>') to suppress while this dynamic hit is shown. */
  replacesCommandIds?: string[];
  execute: () => void | Promise<void>;
}

export interface CommandPaletteSearchProvider {
  id: string;
  /** Optional group label shown above results from this provider. */
  sectionLabel?: string;
  /** Optional cap on items returned from this provider (further capped by the palette). */
  maxResults?: number;
  search: (query: string) => CommandPaletteDynamicItem[];
}

export interface QuickMenuPrefs {
  pinnedIds: string[];
  hiddenIds: string[];
  customOrder: string[];
}

export interface PillBadgeOptions {
  text: string;
  title?: string;
  tone?: 'neutral' | 'accent' | 'warn' | 'error';
  onClick: (anchorEl: HTMLElement) => void | Promise<void>;
}

export interface SelectOption {
  value: string;
  label: string;
}

export type SettingFieldSchema<TSettings extends Record<string, unknown> = Record<string, unknown>> =
  | {
      type: 'boolean';
      key: keyof TSettings & string;
      label: string;
      description?: string;
    }
  | {
      type: 'number';
      key: keyof TSettings & string;
      label: string;
      description?: string;
      min?: number;
      max?: number;
      step?: number;
      unit?: string;
      control?: 'input' | 'range';
    }
  | {
      type: 'string';
      key: keyof TSettings & string;
      label: string;
      description?: string;
      placeholder?: string;
      inputType?: 'text' | 'date';
      multiline?: boolean;
      rows?: number;
    }
  | {
      type: 'select';
      key: keyof TSettings & string;
      label: string;
      description?: string;
      options: SelectOption[] | (() => SelectOption[]);
    }
  | {
      type: 'action';
      key: string;
      label: string;
      description?: string;
      buttonLabel: string;
      variant?: 'default' | 'primary' | 'danger';
      onClick: (ctx: PluginContext<TSettings>) => void | Promise<void>;
    }
  | {
      type: 'info';
      key: string;
      label: string;
      getValue: (ctx: PluginContext<TSettings>) => string | Promise<string>;
    };

export interface DisposableTracker {
  setTimeout(fn: () => void, ms: number): number;
  clearTimeout(id: number): void;
  setInterval(fn: () => void, ms: number): number;
  clearInterval(id: number): void;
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
  observeMutations(
    target: Node,
    options: MutationObserverInit,
    callback: MutationCallback
  ): MutationObserver;
  createAbortController(): AbortController;
  track(cleanup: () => void): () => void;
  disposeAll(): void;
}

export interface TypedEventBus {
  on<K extends keyof PowerpackEvents>(
    event: K,
    handler: (payload: PowerpackEvents[K]) => void
  ): () => void;
  once<K extends keyof PowerpackEvents>(
    event: K,
    handler: (payload: PowerpackEvents[K]) => void
  ): () => void;
  off<K extends keyof PowerpackEvents>(
    event: K,
    handler: (payload: PowerpackEvents[K]) => void
  ): void;
  emit<K extends keyof PowerpackEvents>(event: K, payload: PowerpackEvents[K]): void;
}

export interface MainBridgeClient {
  setFlag(flag: MainWorldFlagKey, enabled: boolean): void;
  setFlags(partial: Partial<MainWorldFlags>): void;
  requestStats(): void;
  setStaleLock?(chatId: string | null, locked: boolean): void;
  ping?(timeoutMs?: number): Promise<BridgePongPayload | null>;
}

export type StorageReadResult<T> =
  | { status: 'ok'; found: true; value: T }
  | { status: 'ok'; found: false }
  | { status: 'invalidated' }
  | { status: 'error'; error: unknown };

export interface ScopedPluginStorage<TSettings extends Record<string, unknown>> {
  getSettings(): Promise<TSettings>;
  setSettings(partial: Partial<TSettings>): Promise<TSettings>;
  getData<T>(key: string, fallback: T): Promise<T>;
  getDataWithStatus<T>(key: string): Promise<StorageReadResult<T>>;
  setData<T>(key: string, value: T): Promise<void>;
  mutateData<T>(key: string, fallback: T, mutator: (current: T) => T | void): Promise<T>;
  removeData(key: string): Promise<void>;
  onDataChange<T>(key: string, listener: (next: T | undefined, prev: T | undefined) => void): () => void;
  onSettingsChange(listener: (next: TSettings, prev: TSettings) => void): () => void;
  /** Read another plugin's public data key (read-only cross-plugin lookup). */
  readExternalData<T>(otherPluginId: string, key: string, fallback: T): Promise<T>;
  /** Subscribe to changes on another plugin's public data key (read-only). */
  onExternalDataChange<T>(
    otherPluginId: string,
    key: string,
    listener: (next: T | undefined, prev: T | undefined) => void
  ): () => void;
  /** Returns false once the extension context has been invalidated (e.g. after extension reload). */
  isAvailable(): boolean;
}

export interface ShadowUiHost {
  toast(message: string, opts?: ToastOptions): void;
  mountFloatingPanel(id: string, element: HTMLElement): void;
  unmountFloatingPanel(id: string): void;
  registerToolbarButton(def: ToolbarButtonDef): void;
  unregisterToolbarButton(id: string): void;
  registerQuickAction(def: QuickActionDef): void;
  unregisterQuickAction(id: string): void;
  registerSearchProvider?(provider: CommandPaletteSearchProvider): void;
  unregisterSearchProvider?(id: string): void;
  setPillBadge(id: string, badge: PillBadgeOptions | null): void;
  mountDialog(id: string, dialogEl: HTMLDialogElement): void;
  unmountDialog(id: string): void;
  addStyleSheet(id: string, css: string): void;
  removeStyleSheet(id: string): void;
  openSettingsDrawer(pluginId?: string): void;
  closeSettingsDrawer(): void;
  resetLauncherPosition(): Promise<void>;
  isOwnNode(node: EventTarget | null): boolean;
}

export interface PluginLogger {
  debug(...args: unknown[]): void;
  info(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
}

export interface PluginContext<TSettings extends Record<string, unknown> = Record<string, unknown>> {
  readonly pluginId: string;
  readonly bus: TypedEventBus;
  readonly bridge: MainBridgeClient;
  readonly storage: ScopedPluginStorage<TSettings>;
  readonly ui: ShadowUiHost;
  readonly adapter: AiStudioAdapter;
  readonly timers: DisposableTracker;
  readonly logger: PluginLogger;
  readonly health: HealthMonitorApi;
}

export type DataPortability = 'portable' | 'account';

export interface PowerpackPlugin<TSettings extends Record<string, unknown> = Record<string, unknown>> {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly icon?: string;
  readonly order?: number;
  readonly dataPortability?: DataPortability;
  readonly dataKeyPortability?: Record<string, DataPortability>;
  readonly defaultEnabled: boolean;
  readonly defaultSettings: TSettings;
  readonly settingsSchema: SettingFieldSchema<TSettings>[];
  init(ctx: PluginContext<TSettings>): void | Promise<void>;
  dispose(): void | Promise<void>;
  onSettingsChange?(next: TSettings, prev: TSettings): void | Promise<void>;
}

export type PluginDefinition<TSettings extends Record<string, unknown> = Record<string, unknown>> =
  PowerpackPlugin<TSettings>;

export interface PluginRegistryEntry {
  id: string;
  name: string;
  description: string;
  icon?: string;
  order: number;
  defaultEnabled: boolean;
  dataPortability?: DataPortability;
  dataKeyPortability?: Record<string, DataPortability>;
}

export interface PluginRuntimeInfo {
  id: string;
  status: 'active' | 'disabled' | 'error';
  errorMessage?: string;
}

export const STORAGE_KEYS = {
  ENABLED_MAP: 'aispp:enabled',
  REGISTRY: 'aispp:registry',
  MIGRATED_V1: 'aispp:migrated_v1',
  LAUNCHER_POS: 'aispp:ui:launcher_pos',
  QUICK_MENU_PREFS: 'aispp:ui:quickMenuPrefs',
  HEALTH_HISTORY: 'aispp:data:core:healthHistory',
  settingsKey: (pluginId: string) => `aispp:settings:${pluginId}`,
  dataKey: (pluginId: string, key: string) => `aispp:data:${pluginId}:${key}`,
} as const;

export const LOCAL_MIRROR_KEYS = {
  FAST_MODEL_REDIRECT: '__aispp_fast_model_redirect',
  MAIN_FLAGS: '__aispp_main_flags',
} as const;
