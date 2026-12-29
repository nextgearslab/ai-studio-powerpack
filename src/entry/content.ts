import {
  aistudioAdapter,
  collectSanitizedDomHints,
  getSanitizedRoutePattern,
  registerAiStudioHealthProbes,
  startSanitizedDomPicker,
} from '../adapters/aistudio';
import { getUrlModel, isNewChatPath } from '../adapters/aistudio/selectors';
import { IsolatedBridgeClient } from '../core/bridge';
import { BUILD_COMMIT, BUILD_TIME, resolveExtensionVersion } from '../core/build-info';
import { EventBus } from '../core/event-bus';
import { HealthMonitor } from '../core/health';
import { runMigrationIfNeeded } from '../core/migration';
import { PluginManager } from '../core/plugin-manager';
import { StorageManager } from '../core/storage';
import {
  LOCAL_MIRROR_KEYS,
  STORAGE_KEYS,
  type HealthSummary,
  type MainWorldFlags,
  type PowerpackPlugin,
} from '../core/types';
import { CommandPalette } from '../core/ui/command-palette';
import { HealthDiagnosticsModal } from '../core/ui/health-modal';
import { SettingsDrawer } from '../core/ui/settings-drawer';
import { ShadowHostManager } from '../core/ui/shadow-host';
import { redirectToSavedModel } from '../plugins/config-save';

// =========================================================================
// 1. Synchronous document_start instant model redirect (zero Angular flash)
// =========================================================================
(function immediateModelOverride() {
  if (!isNewChatPath(location.pathname)) return;

  let enabled = true;
  let model: string | null = null;

  try {
    const fastRaw = localStorage.getItem(LOCAL_MIRROR_KEYS.FAST_MODEL_REDIRECT);
    if (fastRaw) {
      const parsed = JSON.parse(fastRaw) as { enabled?: boolean; model?: string | null };
      enabled = parsed.enabled !== false;
      model = parsed.model || null;
    } else {
      // Fallback before one-time migration completes on very first load
      const legacyRaw = localStorage.getItem('aistudio_config_save_v1');
      if (legacyRaw) {
        const legacy = JSON.parse(legacyRaw) as { enabled?: boolean; model?: string | null };
        enabled = legacy.enabled !== false;
        model = legacy.model || null;
      }
    }
  } catch {
    return;
  }

  if (!enabled || !model) return;
  if (getUrlModel(location.href) !== model) {
    redirectToSavedModel(model);
  }
})();

// =========================================================================
// 2. Auto-discover drop-in plugins & boot Powerpack
// =========================================================================
interface PluginModule {
  plugin?: PowerpackPlugin<Record<string, unknown>>;
}

const discoveredModules = import.meta.glob<PluginModule>('../plugins/*/index.ts', {
  eager: true,
});

async function bootstrap(): Promise<void> {
  const win = window as Window & { __aisppIsoBooted?: boolean };
  if (win.__aisppIsoBooted) return;
  win.__aisppIsoBooted = true;

  const getExtensionVersion = (): string =>
    resolveExtensionVersion(() => chrome.runtime?.getManifest?.().version);

  const bus = new EventBus();
  const storage = new StorageManager();
  const bridge = new IsolatedBridgeClient(bus);
  const ui = new ShadowHostManager(storage);
  const health = new HealthMonitor({
    storage,
    getVersion: getExtensionVersion,
    getRoute: () => getSanitizedRoutePattern(location.pathname),
    collectDomSnapshot: () => collectSanitizedDomHints(document),
  });
  await health.loadHistory();

  // One-time non-destructive migration of legacy Tampermonkey localStorage data
  await runMigrationIfNeeded(storage);

  const manager = new PluginManager({
    bus,
    bridge,
    storage,
    ui,
    adapter: aistudioAdapter,
    health,
  });

  // Register core runtime checks (main-world bridge heartbeat & storage availability)
  health.registerCheck({
    id: 'core:main-world-bridge',
    name: 'Main-World Bridge & Hooks',
    category: 'core',
    run: async () => {
      const pong = await bridge.ping(450);
      if (!pong || !pong.ok) {
        return {
          status: 'error',
          details: 'Main-world bridge did not respond within 450ms',
          hint: 'Verify main-world.js injected cleanly at document_start',
        };
      }
      const missingHooks = (['fetch', 'xhr', 'history', 'matchMedia'] as const).filter(
        (key) => !pong.hooks[key]
      );
      if (missingHooks.length > 0) {
        return {
          status: 'warn',
          details: `Main-world bridge online, but missing hook(s): ${missingHooks.join(', ')}`,
        };
      }
      return {
        status: 'ok',
        details: 'Main-world bridge online (fetch, xhr, history, matchMedia active)',
      };
    },
  });

  health.registerCheck({
    id: 'core:storage-available',
    name: 'Extension Storage Availability',
    category: 'core',
    run: () =>
      storage.isAvailable()
        ? { status: 'ok', details: 'chrome.storage.local is accessible' }
        : {
            status: 'error',
            details: 'Extension context invalidated — refresh AI Studio tab to restore persistence',
          },
  });

  // Register AI Studio route-aware DOM contract probes
  registerAiStudioHealthProbes(health);

  for (const mod of Object.values(discoveredModules)) {
    if (mod && mod.plugin) {
      manager.register(mod.plugin);
    }
  }

  // Compute initial MAIN-world flags from authoritative chrome.storage.local
  const enabledMap = await manager.getEnabledMap();
  const noIdleSettings = await storage.get<{
    spoofReducedMotion?: boolean;
    keepAlive?: boolean;
  }>(STORAGE_KEYS.settingsKey('no-idle-fx'), {});
  const noIdleEnabled = enabledMap['no-idle-fx'] !== false;

  const initialMainFlags: MainWorldFlags = {
    noIdleMatchMedia: noIdleEnabled && noIdleSettings.spoofReducedMotion !== false,
    noIdleKeepAlive: noIdleEnabled && noIdleSettings.keepAlive !== false,
    usageMeterNet: enabledMap['usage-meter'] !== false,
  };

  // Connect MAIN <-> ISOLATED bridge (flushes queued early RPCs + syncs __aispp_main_flags)
  bridge.connect(initialMainFlags);

  // Mount Shadow DOM UI host, Diagnostics modal, & auto-generated Settings Drawer
  const healthModal = new HealthDiagnosticsModal({
    health,
    ui,
    getReportMeta: (includeDomSnapshot) => {
      return {
        version: getExtensionVersion(),
        buildCommit: BUILD_COMMIT,
        buildTime: BUILD_TIME,
        routePattern: getSanitizedRoutePattern(location.pathname),
        enabledPlugins: manager
          .getPlugins()
          .filter((p) => manager.isEnabled(p.id))
          .map((p) => p.id),
        domSnapshot: includeDomSnapshot ? collectSanitizedDomHints(document) : undefined,
      };
    },
    onPickElement: () => startSanitizedDomPicker(),
  });

  const syncHealthPillBadge = (summary: HealthSummary): void => {
    if (summary.activeIssueCount === 0) {
      ui.setPillBadge('health', null);
      return;
    }
    const dismissedSet = new Set(summary.dismissedIds);
    const issueLabels: string[] = [];
    for (const check of summary.checks) {
      if ((check.status === 'warn' || check.status === 'error') && !dismissedSet.has(check.id)) {
        issueLabels.push(check.name);
      }
    }
    for (const anomaly of summary.anomalies) {
      if (!dismissedSet.has(anomaly.id)) {
        issueLabels.push(anomaly.message);
      }
    }
    const preview = issueLabels.slice(0, 3).join('; ');
    const more = issueLabels.length > 3 ? ` (+${issueLabels.length - 3} more)` : '';
    const isErr = summary.overall === 'error';
    ui.setPillBadge('health', {
      text: `${isErr ? '🛑' : '⚠️'} ${summary.activeIssueCount}`,
      tone: isErr ? 'error' : 'warn',
      title: `Powerpack Health (${summary.activeIssueCount}): ${preview}${more}`,
      onClick: () => healthModal.open(),
    });
  };

  health.subscribe(syncHealthPillBadge);

  const drawer = new SettingsDrawer(manager, ui, {
    onOpenHealth: () => healthModal.open(),
  });
  const commandPalette = new CommandPalette({
    manager,
    ui,
    onOpenHealth: () => healthModal.open(),
    onOpenBackup: () => drawer.openBackupModal('export'),
    onOpenHistory: () => {
      aistudioAdapter.actions.navigateToLibrary();
    },
    onNewChat: () => {
      void aistudioAdapter.actions.navigateToNewChat({ waitForReadyMs: 0 });
    },
  });
  commandPalette.mount();
  await ui.mount();
  syncHealthPillBadge(health.getSummary());

  if (document.readyState === 'loading') {
    document.addEventListener(
      'DOMContentLoaded',
      () => {
        ui.ensureMounted();
      },
      { once: true }
    );
  }

  bus.on('ui:open-settings', ({ pluginId }) => {
    drawer.open(pluginId);
  });

  // Boot all enabled plugins (with per-plugin error isolation + registry sync for popup)
  await manager.boot();

  // Route-aware scheduled health checks (~3.5s after initial load & route changes, visible tabs only)
  const SCHEDULED_CHECK_DELAY_MS = 3500;
  let scheduledHealthTimer: number | null = null;
  let pendingCheckWhileHidden = false;

  const scheduleHealthCheck = (delayMs = SCHEDULED_CHECK_DELAY_MS): void => {
    if (scheduledHealthTimer !== null) {
      window.clearTimeout(scheduledHealthTimer);
    }
    scheduledHealthTimer = window.setTimeout(() => {
      scheduledHealthTimer = null;
      if (document.visibilityState !== 'visible') {
        pendingCheckWhileHidden = true;
        return;
      }
      pendingCheckWhileHidden = false;
      void health.runAllChecks();
    }, delayMs);
  };

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && pendingCheckWhileHidden) {
      pendingCheckWhileHidden = false;
      scheduleHealthCheck(800);
    }
  });

  bus.on('route:change', () => {
    scheduleHealthCheck(SCHEDULED_CHECK_DELAY_MS);
  });

  scheduleHealthCheck(SCHEDULED_CHECK_DELAY_MS);

  // Listen for toolbar popup open-drawer and live plugin toggle sync messages
  if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (!message || typeof message !== 'object') return false;
      if (message.type === 'aispp:open-drawer') {
        ui.ensureMounted();
        drawer.open(typeof message.pluginId === 'string' ? message.pluginId : undefined);
        sendResponse({ ok: true });
        return false;
      }
      if (message.type === 'aispp:sync-enabled') {
        const explicitMap =
          message.enabledMap && typeof message.enabledMap === 'object'
            ? (message.enabledMap as Record<string, boolean>)
            : undefined;
        void manager
          .syncEnabledFromStorage(explicitMap)
          .then(() => sendResponse({ ok: true }))
          .catch(() => sendResponse({ ok: false }));
        return true;
      }
      return false;
    });
  }
}

void bootstrap().catch((err) => {
  console.error('[AI Studio Powerpack] Fatal bootstrap error:', err);
});
