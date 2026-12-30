import type { AiStudioAdapter } from '../adapters/aistudio/types';
import { PluginDisposables } from './disposables';
import { HealthMonitor, formatDiagnosticError } from './health';
import type { StorageManager } from './storage';
import {
  STORAGE_KEYS,
  type HealthMonitorApi,
  type MainBridgeClient,
  type PluginContext,
  type PluginLogger,
  type PluginRegistryEntry,
  type PluginRuntimeInfo,
  type PowerpackEvents,
  type PowerpackPlugin,
  type ScopedPluginStorage,
  type ShadowUiHost,
  type TypedEventBus,
} from './types';

interface ActivePluginRecord {
  disposables: PluginDisposables;
  ctx: PluginContext<Record<string, unknown>>;
}

export class PluginManager {
  private readonly plugins = new Map<string, PowerpackPlugin<Record<string, unknown>>>();
  private readonly orderedIds: string[] = [];
  private readonly active = new Map<string, ActivePluginRecord>();
  private readonly runtime = new Map<string, PluginRuntimeInfo>();
  private readonly bus: TypedEventBus;
  private readonly bridge: MainBridgeClient;
  private readonly storage: StorageManager;
  private readonly ui: ShadowUiHost;
  private readonly adapter: AiStudioAdapter;
  private readonly health: HealthMonitor;
  private readonly statusListeners = new Set<() => void>();
  private readonly pluginQueues = new Map<string, Promise<void>>();
  private unsubEnabledWatcher: (() => void) | null = null;

  constructor(deps: {
    bus: TypedEventBus;
    bridge: MainBridgeClient;
    storage: StorageManager;
    ui: ShadowUiHost;
    adapter: AiStudioAdapter;
    health?: HealthMonitor;
  }) {
    this.bus = deps.bus;
    this.bridge = deps.bridge;
    this.storage = deps.storage;
    this.ui = deps.ui;
    this.adapter = deps.adapter;
    this.health = deps.health ?? new HealthMonitor();
    this.storage.setHealthMonitor(this.health);
  }

  register<TSettings extends Record<string, unknown>>(plugin: PowerpackPlugin<TSettings>): void {
    if (this.plugins.has(plugin.id)) {
      console.warn(`[AI Studio Powerpack] Duplicate plugin id "${plugin.id}" ignored.`);
      return;
    }
    this.plugins.set(plugin.id, plugin as unknown as PowerpackPlugin<Record<string, unknown>>);
    this.runtime.set(plugin.id, { id: plugin.id, status: 'disabled' });
    this.rebuildOrder();
  }

  getPlugins(): PowerpackPlugin<Record<string, unknown>>[] {
    return this.orderedIds
      .map((id) => this.plugins.get(id))
      .filter((p): p is PowerpackPlugin<Record<string, unknown>> => Boolean(p));
  }

  getPlugin(id: string): PowerpackPlugin<Record<string, unknown>> | undefined {
    return this.plugins.get(id);
  }

  getStorage(): StorageManager {
    return this.storage;
  }

  getHealth(): HealthMonitor {
    return this.health;
  }

  resetFloatingPositions(): void {
    this.bus.emit('ui:reset-positions', {});
  }

  getRuntimeInfo(id: string): PluginRuntimeInfo {
    return this.runtime.get(id) ?? { id, status: 'disabled' };
  }

  isEnabled(id: string): boolean {
    return this.active.has(id);
  }

  onStatusChange(listener: () => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  async getEnabledMap(): Promise<Record<string, boolean>> {
    const stored = await this.storage.get<Record<string, boolean>>(STORAGE_KEYS.ENABLED_MAP, {});
    const resolved: Record<string, boolean> = {};
    for (const plugin of this.getPlugins()) {
      resolved[plugin.id] =
        typeof stored[plugin.id] === 'boolean' ? stored[plugin.id] : plugin.defaultEnabled;
    }
    return resolved;
  }

  async getPluginSettings<T extends Record<string, unknown> = Record<string, unknown>>(
    id: string
  ): Promise<T> {
    const plugin = this.plugins.get(id);
    if (!plugin) return {} as T;
    const scoped = this.storage.createScoped(id, plugin.defaultSettings);
    return (await scoped.getSettings()) as T;
  }

  async updatePluginSettings(
    id: string,
    partial: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    const plugin = this.plugins.get(id);
    if (!plugin) return {};
    const scoped = this.storage.createScoped(id, plugin.defaultSettings);
    const prev = await scoped.getSettings();
    const next = await scoped.setSettings(partial);

    if (this.active.has(id) && typeof plugin.onSettingsChange === 'function') {
      try {
        await plugin.onSettingsChange(next, prev);
      } catch (err) {
        this.recordError(id, err);
      }
    }

    this.bus.emit('plugin:settings-changed', { id, settings: next });
    this.notifyStatusListeners();
    return next;
  }

  async runPluginAction(
    id: string,
    actionHandler: (ctx: PluginContext<Record<string, unknown>>) => void | Promise<void>
  ): Promise<void> {
    const plugin = this.plugins.get(id);
    if (!plugin) return;

    const existing = this.active.get(id);
    let ephemeralDisposables: PluginDisposables | null = null;
    const ctx =
      existing?.ctx ??
      (() => {
        ephemeralDisposables = new PluginDisposables();
        return this.createContext(plugin, ephemeralDisposables);
      })();

    try {
      await actionHandler(ctx);
    } catch (err) {
      console.error(`[AI Studio Powerpack] Action error in "${id}":`, err);
      const formatted = formatDiagnosticError(err);
      this.health.reportAnomaly({
        id: `plugin:${id}:action-error`,
        source: id,
        category: 'plugin',
        severity: 'error',
        message: `Plugin "${id}" action error: ${formatted.message}`,
        details: formatted.details,
      });
      this.ui.toast(`Action failed in ${plugin.name}: ${formatErr(err)}`, { level: 'error' });
    } finally {
      ephemeralDisposables?.disposeAll();
    }
  }

  async getFieldInfo(
    id: string,
    getValue: (ctx: PluginContext<Record<string, unknown>>) => string | Promise<string>
  ): Promise<string> {
    const plugin = this.plugins.get(id);
    if (!plugin) return '';
    const existing = this.active.get(id);
    let ephemeralDisposables: PluginDisposables | null = null;
    const ctx =
      existing?.ctx ??
      (() => {
        ephemeralDisposables = new PluginDisposables();
        return this.createContext(plugin, ephemeralDisposables);
      })();
    try {
      return await getValue(ctx);
    } catch {
      return 'Unavailable';
    } finally {
      ephemeralDisposables?.disposeAll();
    }
  }

  async boot(): Promise<void> {
    // Persist auto-discovered plugin metadata for popup.ts & backup categorization
    const registry: PluginRegistryEntry[] = this.getPlugins().map((p, idx) => ({
      id: p.id,
      name: p.name,
      description: p.description,
      icon: p.icon,
      order: p.order ?? 100 + idx,
      defaultEnabled: p.defaultEnabled,
      ...(p.dataPortability ? { dataPortability: p.dataPortability } : {}),
      ...(p.dataKeyPortability ? { dataKeyPortability: p.dataKeyPortability } : {}),
    }));
    await this.storage.set(STORAGE_KEYS.REGISTRY, registry);

    // Populate any missing plugin defaults atomically without overwriting existing toggles
    const storedMap = await this.storage.get<Record<string, boolean>>(STORAGE_KEYS.ENABLED_MAP, {});
    const missingDefaults = this.getPlugins().some((p) => typeof storedMap[p.id] !== 'boolean');
    let enabledMap: Record<string, boolean>;
    if (missingDefaults) {
      enabledMap = await this.storage.mutate<Record<string, boolean>>(
        STORAGE_KEYS.ENABLED_MAP,
        {},
        (current) => {
          for (const plugin of this.getPlugins()) {
            if (typeof current[plugin.id] !== 'boolean') {
              current[plugin.id] = plugin.defaultEnabled;
            }
          }
        }
      );
    } else {
      enabledMap = await this.getEnabledMap();
    }

    // Attach storage watcher BEFORE starting plugins so toggles during boot are never lost
    this.unsubEnabledWatcher?.();
    this.unsubEnabledWatcher = this.storage.onKeyChange<Record<string, boolean>>(
      STORAGE_KEYS.ENABLED_MAP,
      (next) => {
        if (!next || typeof next !== 'object') return;
        void this.syncEnabledFromStorage(next);
      }
    );

    // Boot each enabled plugin with strict per-plugin error isolation
    for (const plugin of this.getPlugins()) {
      if (enabledMap[plugin.id]) {
        await this.enqueuePluginTransition(plugin.id, async () => {
          const latest = await this.getEnabledMap();
          if (latest[plugin.id] && !this.active.has(plugin.id)) {
            await this.startPlugin(plugin.id);
          }
        });
      }
    }
  }

  /**
   * Reconciles all registered plugins against the authoritative `aispp:enabled` map
   * (e.g. when toggled from the Chrome extension popup or another AI Studio tab).
   */
  async syncEnabledFromStorage(explicitMap?: Record<string, boolean>): Promise<void> {
    const stored =
      explicitMap && typeof explicitMap === 'object'
        ? explicitMap
        : await this.storage.get<Record<string, boolean>>(STORAGE_KEYS.ENABLED_MAP, {});

    const tasks: Promise<void>[] = [];
    for (const plugin of this.getPlugins()) {
      const shouldBeOn =
        typeof stored[plugin.id] === 'boolean' ? stored[plugin.id] : plugin.defaultEnabled;

      tasks.push(
        this.enqueuePluginTransition(plugin.id, async () => {
          const isOn = this.active.has(plugin.id);
          if (shouldBeOn && !isOn) {
            await this.startPlugin(plugin.id);
            if (this.active.has(plugin.id)) {
              this.bus.emit('plugin:toggled', { id: plugin.id, enabled: true });
            }
          } else if (!shouldBeOn && isOn) {
            await this.stopPlugin(plugin.id);
            this.bus.emit('plugin:toggled', { id: plugin.id, enabled: false });
          }
        })
      );
    }

    await Promise.all(tasks);
    this.notifyStatusListeners();
  }

  async setEnabled(id: string, enabled: boolean): Promise<void> {
    if (!this.plugins.has(id)) return;
    await this.storage.mutate<Record<string, boolean>>(STORAGE_KEYS.ENABLED_MAP, {}, (map) => {
      map[id] = enabled;
    });
    await this.enqueuePluginTransition(id, async () => {
      const isOn = this.active.has(id);
      if (enabled && !isOn) {
        await this.startPlugin(id);
        if (this.active.has(id)) {
          this.bus.emit('plugin:toggled', { id, enabled: true });
        }
      } else if (!enabled && isOn) {
        await this.stopPlugin(id);
        this.bus.emit('plugin:toggled', { id, enabled: false });
      }
    });
    this.notifyStatusListeners();
  }

  private enqueuePluginTransition(id: string, task: () => Promise<void>): Promise<void> {
    const prev = this.pluginQueues.get(id) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(task);
    const tracked = next.finally(() => {
      if (this.pluginQueues.get(id) === tracked) {
        this.pluginQueues.delete(id);
      }
    });
    this.pluginQueues.set(id, tracked);
    return next;
  }

  async disposeAll(): Promise<void> {
    this.unsubEnabledWatcher?.();
    this.unsubEnabledWatcher = null;
    for (const id of [...this.orderedIds].reverse()) {
      await this.stopPlugin(id);
    }
  }

  private async startPlugin(id: string): Promise<void> {
    const plugin = this.plugins.get(id);
    if (!plugin) return;
    if (this.active.has(id)) return;

    const disposables = new PluginDisposables();
    const ctx = this.createContext(plugin, disposables);
    this.active.set(id, { disposables, ctx });

    // Forward remote settings changes to active plugin
    const unsubSettings = ctx.storage.onSettingsChange((next, prev) => {
      if (!this.active.has(id) || typeof plugin.onSettingsChange !== 'function') return;
      Promise.resolve(plugin.onSettingsChange(next, prev)).catch((err) => {
        this.recordError(id, err);
      });
    });
    disposables.track(unsubSettings);

    try {
      await plugin.init(ctx);
      this.runtime.set(id, { id, status: 'active' });
      this.health.clearAnomaly(`plugin:${id}:lifecycle-error`);
    } catch (err) {
      // Clean up partial init artifacts so failed plugin leaks nothing
      this.active.delete(id);
      try {
        await plugin.dispose();
      } catch {}
      disposables.disposeAll();
      this.recordError(id, err);
    }

    this.notifyStatusListeners();
  }

  private async stopPlugin(id: string): Promise<void> {
    const plugin = this.plugins.get(id);
    const record = this.active.get(id);
    if (!plugin || !record) {
      this.runtime.set(id, { id, status: 'disabled' });
      this.notifyStatusListeners();
      return;
    }

    this.active.delete(id);
    try {
      await plugin.dispose();
    } catch (err) {
      console.error(`[AI Studio Powerpack] Error disposing plugin "${id}":`, err);
      const formatted = formatDiagnosticError(err);
      this.health.reportAnomaly({
        id: `plugin:${id}:dispose-error`,
        source: id,
        category: 'plugin',
        severity: 'error',
        message: `Plugin "${id}" dispose error: ${formatted.message}`,
        details: formatted.details,
      });
    } finally {
      // Belt-and-suspenders: force-dispose all tracked timers, observers, listeners, UI slots
      record.disposables.disposeAll();
    }

    this.runtime.set(id, { id, status: 'disabled' });
    this.notifyStatusListeners();
  }

  private createContext(
    plugin: PowerpackPlugin<Record<string, unknown>>,
    disposables: PluginDisposables
  ): PluginContext<Record<string, unknown>> {
    const scopedRaw = this.storage.createScoped(plugin.id, plugin.defaultSettings);

    const trackedBus: TypedEventBus = {
      on: <K extends keyof PowerpackEvents>(
        event: K,
        handler: (payload: PowerpackEvents[K]) => void
      ) => {
        const unsub = this.bus.on(event, handler);
        return disposables.track(unsub);
      },
      once: <K extends keyof PowerpackEvents>(
        event: K,
        handler: (payload: PowerpackEvents[K]) => void
      ) => {
        const unsub = this.bus.once(event, handler);
        return disposables.track(unsub);
      },
      off: (event, handler) => this.bus.off(event, handler),
      emit: (event, payload) => this.bus.emit(event, payload),
    };

    const trackedStorage: ScopedPluginStorage<Record<string, unknown>> = {
      ...scopedRaw,
      onDataChange: (key, listener) => {
        const unsub = scopedRaw.onDataChange(key, listener);
        return disposables.track(unsub);
      },
      onSettingsChange: (listener) => {
        const unsub = scopedRaw.onSettingsChange(listener);
        return disposables.track(unsub);
      },
      onExternalDataChange: (otherPluginId, key, listener) => {
        const unsub = scopedRaw.onExternalDataChange(otherPluginId, key, listener);
        return disposables.track(unsub);
      },
    };

    const registeredPillBadges = new Set<string>();

    const trackedUi: ShadowUiHost = {
      toast: (msg, opts) => this.ui.toast(msg, opts),
      mountFloatingPanel: (panelId, el) => {
        const namespaced = `${plugin.id}:${panelId}`;
        this.ui.mountFloatingPanel(namespaced, el);
        disposables.track(() => this.ui.unmountFloatingPanel(namespaced));
      },
      unmountFloatingPanel: (panelId) => {
        this.ui.unmountFloatingPanel(`${plugin.id}:${panelId}`);
      },
      registerToolbarButton: (def) => {
        const namespaced = `${plugin.id}:${def.id}`;
        this.ui.registerToolbarButton({ ...def, id: namespaced });
        disposables.track(() => this.ui.unregisterToolbarButton(namespaced));
      },
      unregisterToolbarButton: (btnId) => {
        this.ui.unregisterToolbarButton(`${plugin.id}:${btnId}`);
      },
      registerQuickAction: (def) => {
        const namespaced = `${plugin.id}:${def.id}`;
        this.ui.registerQuickAction({
          ...def,
          id: namespaced,
          pluginId: def.pluginId ?? plugin.id,
          pluginName: def.pluginName ?? plugin.name,
        });
        disposables.track(() => this.ui.unregisterQuickAction(namespaced));
      },
      unregisterQuickAction: (actionId) => {
        this.ui.unregisterQuickAction(`${plugin.id}:${actionId}`);
      },
      registerSearchProvider: (provider) => {
        const namespaced = `${plugin.id}:${provider.id}`;
        this.ui.registerSearchProvider?.({ ...provider, id: namespaced });
        disposables.track(() => this.ui.unregisterSearchProvider?.(namespaced));
      },
      unregisterSearchProvider: (providerId) => {
        this.ui.unregisterSearchProvider?.(`${plugin.id}:${providerId}`);
      },
      setPillBadge: (badgeId, badge) => {
        const namespaced = `${plugin.id}:${badgeId}`;
        if (!badge) {
          this.ui.setPillBadge(namespaced, null);
          registeredPillBadges.delete(namespaced);
          return;
        }
        this.ui.setPillBadge(namespaced, badge);
        if (!registeredPillBadges.has(namespaced)) {
          registeredPillBadges.add(namespaced);
          disposables.track(() => {
            registeredPillBadges.delete(namespaced);
            this.ui.setPillBadge(namespaced, null);
          });
        }
      },
      mountDialog: (dialogId, dialogEl) => {
        const namespaced = `${plugin.id}:${dialogId}`;
        this.ui.mountDialog(namespaced, dialogEl);
        disposables.track(() => this.ui.unmountDialog(namespaced));
      },
      unmountDialog: (dialogId) => {
        this.ui.unmountDialog(`${plugin.id}:${dialogId}`);
      },
      addStyleSheet: (sheetId, css) => {
        const namespaced = `${plugin.id}:${sheetId}`;
        this.ui.addStyleSheet(namespaced, css);
        disposables.track(() => this.ui.removeStyleSheet(namespaced));
      },
      removeStyleSheet: (sheetId) => {
        this.ui.removeStyleSheet(`${plugin.id}:${sheetId}`);
      },
      openSettingsDrawer: (pluginId) => this.ui.openSettingsDrawer(pluginId),
      closeSettingsDrawer: () => this.ui.closeSettingsDrawer(),
      resetLauncherPosition: () => this.ui.resetLauncherPosition(),
      isOwnNode: (node) => this.ui.isOwnNode(node),
    };

    const prefix = `[AISPP:${plugin.id}]`;
    const logger: PluginLogger = {
      debug: (...args) => console.debug(prefix, ...args),
      info: (...args) => console.info(prefix, ...args),
      warn: (...args) => console.warn(prefix, ...args),
      error: (...args) => console.error(prefix, ...args),
    };

    const trackedHealth: HealthMonitorApi = {
      registerCheck: (def) => {
        const unsub = this.health.registerCheck(def);
        return disposables.track(unsub);
      },
      reportAnomaly: (input) => this.health.reportAnomaly(input),
      reportError: (sourceId, err, opts) => this.health.reportError(sourceId, err, opts),
      clearAnomaly: (id) => this.health.clearAnomaly(id),
      clearAllAnomalies: () => this.health.clearAllAnomalies(),
      dismissIssue: (id) => this.health.dismissIssue(id),
      undismissAll: () => this.health.undismissAll(),
      runAllChecks: () => this.health.runAllChecks(),
      getSummary: () => this.health.getSummary(),
      subscribe: (listener) => {
        const unsub = this.health.subscribe(listener);
        return disposables.track(unsub);
      },
      buildDiagnosticReport: (meta) => this.health.buildDiagnosticReport(meta),
      getHistory: () => this.health.getHistory(),
      clearHistory: () => this.health.clearHistory(),
      buildIncidentReport: (eventId) => this.health.buildIncidentReport(eventId),
      buildHistoryReport: () => this.health.buildHistoryReport(),
    };

    return {
      pluginId: plugin.id,
      bus: trackedBus,
      bridge: this.bridge,
      storage: trackedStorage,
      ui: trackedUi,
      adapter: this.adapter,
      timers: disposables,
      logger,
      health: trackedHealth,
    };
  }

  private recordError(id: string, err: unknown): void {
    const msg = formatErr(err);
    const formatted = formatDiagnosticError(err);
    console.error(`[AI Studio Powerpack] Plugin "${id}" failed:`, err);
    this.runtime.set(id, { id, status: 'error', errorMessage: msg });
    this.health.reportAnomaly({
      id: `plugin:${id}:lifecycle-error`,
      source: id,
      category: 'plugin',
      severity: 'error',
      message: `Plugin "${id}" failed: ${formatted.message}`,
      details: formatted.details,
    });
    this.notifyStatusListeners();
  }

  private notifyStatusListeners(): void {
    for (const fn of Array.from(this.statusListeners)) {
      try {
        fn();
      } catch (err) {
        console.error('[AI Studio Powerpack] Status listener error:', err);
      }
    }
  }

  private rebuildOrder(): void {
    this.orderedIds.length = 0;
    const sorted = Array.from(this.plugins.values()).sort((a, b) => {
      const oa = a.order ?? 100;
      const ob = b.order ?? 100;
      if (oa !== ob) return oa - ob;
      return a.name.localeCompare(b.name);
    });
    for (const p of sorted) {
      this.orderedIds.push(p.id);
    }
  }
}

function formatErr(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err ?? 'Unknown error');
}
