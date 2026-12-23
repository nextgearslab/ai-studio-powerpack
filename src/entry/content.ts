import { aistudioAdapter } from '../adapters/aistudio';
import { getUrlModel, isNewChatPath } from '../adapters/aistudio/selectors';
import { IsolatedBridgeClient } from '../core/bridge';
import { EventBus } from '../core/event-bus';
import { runMigrationIfNeeded } from '../core/migration';
import { PluginManager } from '../core/plugin-manager';
import { StorageManager } from '../core/storage';
import {
  LOCAL_MIRROR_KEYS,
  STORAGE_KEYS,
  type MainWorldFlags,
  type PowerpackPlugin,
} from '../core/types';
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

  const bus = new EventBus();
  const storage = new StorageManager();
  const bridge = new IsolatedBridgeClient(bus);
  const ui = new ShadowHostManager(storage);

  // One-time non-destructive migration of legacy Tampermonkey localStorage data
  await runMigrationIfNeeded(storage);

  const manager = new PluginManager({
    bus,
    bridge,
    storage,
    ui,
    adapter: aistudioAdapter,
  });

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

  // Mount Shadow DOM UI host & auto-generated Settings Drawer
  const drawer = new SettingsDrawer(manager, ui);
  await ui.mount();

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
