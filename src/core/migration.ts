import { LOCAL_MIRROR_KEYS, STORAGE_KEYS } from './types';
import type { StorageManager } from './storage';

const LEGACY_KEYS = {
  CONFIG_SAVE: 'aistudio_config_save_v1',
  DRAFTS: 'aistudio_config_save_drafts_v1',
  REAL_LINKS: 'aistudio_real_links_routes_v1',
  VOICE_CHAT: 'aistudio_voice_loop_settings_v1',
  USAGE_METER: 'aistudio_usage_meter_state_v1',
} as const;

function safeReadLocalJson<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export interface MigrationReport {
  ran: boolean;
  migratedSources: string[];
}

/**
 * One-time, non-destructive migration of legacy Tampermonkey localStorage keys
 * into chrome.storage.local. Guarded by `aispp:migrated_v1`.
 */
export async function runMigrationIfNeeded(storage: StorageManager): Promise<MigrationReport> {
  const alreadyMigrated = await storage.get<boolean>(STORAGE_KEYS.MIGRATED_V1, false);
  if (alreadyMigrated) {
    return { ran: false, migratedSources: [] };
  }

  const migratedSources: string[] = [];
  const batch: Record<string, unknown> = {};
  const enabledOverrides: Record<string, boolean> = await storage.get<Record<string, boolean>>(
    STORAGE_KEYS.ENABLED_MAP,
    {}
  );

  // 1. Legacy AI Studio Config Save (splits into `config-save` + `draft-guard`)
  const legacyConfig = safeReadLocalJson<{
    enabled?: boolean;
    draftsEnabled?: boolean;
    globalDrafts?: boolean;
    model?: string | null;
    thinkingLevel?: string | null;
    tools?: Record<string, boolean>;
  }>(LEGACY_KEYS.CONFIG_SAVE);

  if (legacyConfig && typeof legacyConfig === 'object') {
    migratedSources.push(LEGACY_KEYS.CONFIG_SAVE);

    if (typeof legacyConfig.enabled === 'boolean') {
      enabledOverrides['config-save'] = legacyConfig.enabled;
    }
    if (typeof legacyConfig.draftsEnabled === 'boolean') {
      enabledOverrides['draft-guard'] = legacyConfig.draftsEnabled;
    }

    const savedConfig = {
      model: legacyConfig.model || null,
      thinkingLevel: legacyConfig.thinkingLevel || null,
      tools: legacyConfig.tools && typeof legacyConfig.tools === 'object' ? legacyConfig.tools : {},
    };
    batch[STORAGE_KEYS.dataKey('config-save', 'savedConfig')] = savedConfig;

    if (typeof legacyConfig.globalDrafts === 'boolean') {
      batch[STORAGE_KEYS.settingsKey('draft-guard')] = {
        globalDrafts: legacyConfig.globalDrafts,
      };
    }

    // Mirror fast-redirect hint synchronously for document_start
    try {
      localStorage.setItem(
        LOCAL_MIRROR_KEYS.FAST_MODEL_REDIRECT,
        JSON.stringify({
          enabled: legacyConfig.enabled !== false,
          model: savedConfig.model,
        })
      );
    } catch {
      // ignore
    }
  }

  // 2. Legacy Drafts store -> draft-guard
  const legacyDrafts = safeReadLocalJson<{
    byChat?: Record<string, { text: string; ts: number; from: string }>;
    lastActive?: { text: string; ts: number; from: string } | null;
  }>(LEGACY_KEYS.DRAFTS);

  if (legacyDrafts && typeof legacyDrafts === 'object') {
    migratedSources.push(LEGACY_KEYS.DRAFTS);
    batch[STORAGE_KEYS.dataKey('draft-guard', 'store')] = {
      byChat: legacyDrafts.byChat && typeof legacyDrafts.byChat === 'object' ? legacyDrafts.byChat : {},
      lastActive: legacyDrafts.lastActive || null,
    };
  }

  // 3. Legacy Real Sidebar Links learned routes -> real-links
  const legacyRoutes = safeReadLocalJson<Record<string, string>>(LEGACY_KEYS.REAL_LINKS);
  if (legacyRoutes && typeof legacyRoutes === 'object' && !Array.isArray(legacyRoutes)) {
    migratedSources.push(LEGACY_KEYS.REAL_LINKS);
    batch[STORAGE_KEYS.dataKey('real-links', 'routes')] = legacyRoutes;
  }

  // 4. Legacy Voice Chat settings -> voice-chat
  const legacyVoice = safeReadLocalJson<Record<string, unknown>>(LEGACY_KEYS.VOICE_CHAT);
  if (legacyVoice && typeof legacyVoice === 'object' && !Array.isArray(legacyVoice)) {
    migratedSources.push(LEGACY_KEYS.VOICE_CHAT);
    batch[STORAGE_KEYS.settingsKey('voice-chat')] = legacyVoice;
  }

  // 5. Optional Usage Meter state if previously stored in localStorage
  const legacyMeter = safeReadLocalJson<Record<string, unknown>>(LEGACY_KEYS.USAGE_METER);
  if (legacyMeter && typeof legacyMeter === 'object' && !Array.isArray(legacyMeter)) {
    migratedSources.push(LEGACY_KEYS.USAGE_METER);
    batch[STORAGE_KEYS.dataKey('usage-meter', 'state')] = legacyMeter;
  }

  if (Object.keys(enabledOverrides).length > 0) {
    batch[STORAGE_KEYS.ENABLED_MAP] = enabledOverrides;
  }
  batch[STORAGE_KEYS.MIGRATED_V1] = true;

  await storage.setMany(batch);
  return { ran: true, migratedSources };
}
