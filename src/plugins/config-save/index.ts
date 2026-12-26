import {
  LOCAL_MIRROR_KEYS,
  type PluginContext,
  type PowerpackPlugin,
} from '../../core/types';
import {
  DEFAULT_PRESET_STORE,
  PRESETS_DATA_KEY,
  deletePreset,
  getDefaultPreset,
  normalizePresetStore,
  resolvePresetToApply,
  setAutoApplyDefaultPreset,
  setDefaultPreset,
  upsertPreset,
  type SystemInstructionPreset,
  type SystemInstructionPresetStore,
  type UpsertPresetInput,
  type UpsertPresetResult,
} from './presets';
import { SYSTEM_PRESETS_CSS, SystemPresetsDialog } from './presets-ui';

export interface SavedRunConfig {
  model: string | null;
  thinkingLevel: string | null;
  tools: Record<string, boolean>;
}

export interface ConfigSaveSettings extends Record<string, unknown> {
  showToasts: boolean;
}

const DEFAULT_SAVED_CONFIG: SavedRunConfig = {
  model: null,
  thinkingLevel: null,
  tools: {},
};

const REDIRECT_GUARD_KEY = 'aistudio_config_save_redirect_guard';
const DATA_KEY = 'savedConfig';
const PRESETS_STYLE_ID = 'presets';
const PRESETS_DIALOG_ID = 'system-presets';
const PRESETS_BADGE_ID = 'sys-presets';
const QA_PRESETS_ID = 'system-instruction-presets';
const QA_PRESET_APPLY_PREFIX = 'sys-preset:';
const AUTO_APPLY_PRESET_DELAY_MS = 600;

export function canRedirectForModel(targetModel: string): boolean {
  try {
    const raw = sessionStorage.getItem(REDIRECT_GUARD_KEY);
    if (raw) {
      const guard = JSON.parse(raw) as { model?: string; ts?: number };
      if (guard.model === targetModel && guard.ts && Date.now() - guard.ts < 5000) {
        return false;
      }
    }
    sessionStorage.setItem(
      REDIRECT_GUARD_KEY,
      JSON.stringify({ model: targetModel, ts: Date.now() })
    );
    return true;
  } catch {
    return true;
  }
}

export function redirectToSavedModel(targetModel: string | null): boolean {
  if (!targetModel || !canRedirectForModel(targetModel)) return false;
  const url = new URL(location.href);
  url.pathname = '/prompts/new_chat';
  url.searchParams.set('model', targetModel);
  location.replace(url.toString());
  return true;
}

export function writeFastModelRedirectMirror(enabled: boolean, model: string | null): void {
  try {
    localStorage.setItem(
      LOCAL_MIRROR_KEYS.FAST_MODEL_REDIRECT,
      JSON.stringify({ enabled, model })
    );
  } catch {
    // Ignore storage errors
  }
}

class ConfigSaveController {
  private ctx: PluginContext<ConfigSaveSettings> | null = null;
  private settings: ConfigSaveSettings = { showToasts: true };
  private presetStore: SystemInstructionPresetStore = { ...DEFAULT_PRESET_STORE, presets: [] };
  private presetsDialog: SystemPresetsDialog | null = null;
  private registeredPresetActionIds = new Set<string>();
  private autoApplyTimerId = -1;
  private autoAppliedPresetForVisit = false;
  private isApplyingConfig = false;
  private lastUserSettingsInteraction = 0;
  private lastNewChatClick = 0;
  private restoredConfigForVisit = false;
  private saveDebounceId = -1;
  private lastPathname = location.pathname;
  private activeAbort: AbortController | null = null;

  async init(ctx: PluginContext<ConfigSaveSettings>): Promise<void> {
    this.ctx = ctx;
    this.settings = await ctx.storage.getSettings();
    this.lastPathname = location.pathname;
    this.restoredConfigForVisit = false;
    this.autoAppliedPresetForVisit = false;
    this.isApplyingConfig = false;
    this.activeAbort = ctx.timers.createAbortController();

    const saved = await this.loadSavedConfig();
    writeFastModelRedirectMirror(true, saved.model);

    this.presetStore = normalizePresetStore(
      await ctx.storage.getData<unknown>(PRESETS_DATA_KEY, DEFAULT_PRESET_STORE)
    );

    ctx.ui.addStyleSheet(PRESETS_STYLE_ID, SYSTEM_PRESETS_CSS);

    this.presetsDialog = new SystemPresetsDialog({
      getStore: () => this.presetStore,
      onApplyPreset: (preset) => this.applyPreset(preset),
      onSavePreset: (input) => this.savePreset(input),
      onDeletePreset: (id) => this.removePreset(id),
      onSetDefaultPreset: (id) => this.updateDefaultPreset(id),
      onToggleAutoApply: (enabled) => this.updateAutoApplyDefault(enabled),
      onGrabCurrentChat: () => this.grabSystemInstructionsFromCurrentChat(),
    });
    ctx.ui.mountDialog(PRESETS_DIALOG_ID, this.presetsDialog.getDialog());

    ctx.ui.registerQuickAction({
      id: QA_PRESETS_ID,
      label: 'System Instruction Presets',
      icon: '📝',
      group: 'writing',
      onClick: () => this.openPresetsModal(),
    });

    this.syncPresetSurfaces();

    // React to cross-tab savedConfig updates
    ctx.storage.onDataChange<SavedRunConfig>(DATA_KEY, (next) => {
      if (!next) return;
      writeFastModelRedirectMirror(true, next.model ?? null);
      ctx.bus.emit('config:model-changed', { model: next.model ?? null });
    });

    // React to cross-tab system instruction preset updates
    ctx.storage.onDataChange<unknown>(PRESETS_DATA_KEY, (next) => {
      this.presetStore = normalizePresetStore(next);
      this.syncPresetSurfaces();
      if (this.presetsDialog?.isOpen()) {
        this.presetsDialog.render();
      }
    });

    // Listen to shared SPA route changes
    ctx.bus.on('route:change', (ev) => {
      void this.handleRouteChange(ev.url, ev.pathname);
    });

    // Detect deliberate user interactions with Run Settings or New Chat buttons
    ctx.timers.addEventListener(
      document,
      'click',
      (e) => {
        if (this.isApplyingConfig) return;
        const { selectors } = ctx.adapter;

        if (selectors.isNewChatTriggerClick(e.target)) {
          this.lastNewChatClick = Date.now();
          return;
        }

        if (selectors.isRunSettingsInteraction(e.target)) {
          this.lastUserSettingsInteraction = Date.now();
          this.scheduleSave();
          ctx.timers.setTimeout(() => {
            if (!this.isApplyingConfig && Date.now() - this.lastUserSettingsInteraction < 5000) {
              void this.captureAndSave(false);
            }
          }, 1600);
        }
      },
      true
    );

    ctx.timers.addEventListener(
      document,
      'change',
      (e) => {
        if (this.isApplyingConfig) return;
        const panel = ctx.adapter.selectors.findRunSettingsPanel();
        if (panel && e.target instanceof Node && panel.contains(e.target)) {
          this.lastUserSettingsInteraction = Date.now();
          this.scheduleSave();
        }
      },
      true
    );

    // Boot restore once DOM is ready
    const onDomReady = () => {
      void this.restoreSettingsForNewChat();
      this.scheduleAutoApplyDefaultPreset();
    };
    if (document.readyState === 'loading') {
      ctx.timers.addEventListener(document, 'DOMContentLoaded', onDomReady, { once: true });
    } else {
      onDomReady();
    }
  }

  onSettingsChange(next: ConfigSaveSettings): void {
    this.settings = next;
  }

  async dispose(): Promise<void> {
    this.activeAbort?.abort();
    this.activeAbort = null;
    if (this.ctx) {
      if (this.saveDebounceId !== -1) {
        this.ctx.timers.clearTimeout(this.saveDebounceId);
        this.saveDebounceId = -1;
      }
      if (this.autoApplyTimerId !== -1) {
        this.ctx.timers.clearTimeout(this.autoApplyTimerId);
        this.autoApplyTimerId = -1;
      }
      this.ctx.ui.unregisterQuickAction(QA_PRESETS_ID);
      for (const actionId of this.registeredPresetActionIds) {
        this.ctx.ui.unregisterQuickAction(actionId);
      }
      this.registeredPresetActionIds.clear();
      this.ctx.ui.setPillBadge(PRESETS_BADGE_ID, null);
      this.ctx.ui.unmountDialog(PRESETS_DIALOG_ID);
      this.ctx.ui.removeStyleSheet(PRESETS_STYLE_ID);
    }
    this.presetsDialog = null;
    const saved = await this.loadSavedConfig();
    writeFastModelRedirectMirror(false, saved.model);
    this.ctx = null;
  }

  async loadSavedConfig(ctxOverride?: PluginContext<ConfigSaveSettings>): Promise<SavedRunConfig> {
    const ctx = ctxOverride ?? this.ctx;
    if (!ctx) return { ...DEFAULT_SAVED_CONFIG };
    const raw = await ctx.storage.getData<Partial<SavedRunConfig>>(DATA_KEY, DEFAULT_SAVED_CONFIG);
    return {
      model: raw?.model || null,
      thinkingLevel: raw?.thinkingLevel || null,
      tools: raw?.tools && typeof raw.tools === 'object' ? raw.tools : {},
    };
  }

  async loadPresetStore(
    ctxOverride?: PluginContext<ConfigSaveSettings>
  ): Promise<SystemInstructionPresetStore> {
    const ctx = ctxOverride ?? this.ctx;
    if (!ctx) return this.presetStore;
    const raw = await ctx.storage.getData<unknown>(PRESETS_DATA_KEY, DEFAULT_PRESET_STORE);
    return normalizePresetStore(raw);
  }

  openPresetsModal(): void {
    this.presetsDialog?.open();
  }

  async captureAndSave(
    showNotification: boolean,
    ctxOverride?: PluginContext<ConfigSaveSettings>
  ): Promise<void> {
    const ctx = ctxOverride ?? this.ctx;
    if (!ctx || this.isApplyingConfig) return;

    const cfg = await this.loadSavedConfig(ctx);
    const current = ctx.adapter.selectors.readCurrentRunSettings();
    let changed = false;
    let modelChanged = false;

    if (current.model && current.model !== cfg.model) {
      cfg.model = current.model;
      changed = true;
      modelChanged = true;
    }

    if (current.thinkingLevel && current.thinkingLevel !== cfg.thinkingLevel) {
      cfg.thinkingLevel = current.thinkingLevel;
      changed = true;
    }

    if (Object.keys(current.tools).length > 0) {
      for (const [label, val] of Object.entries(current.tools)) {
        if (cfg.tools[label] !== val) {
          cfg.tools[label] = val;
          changed = true;
        }
      }
    }

    if (changed || showNotification) {
      await ctx.storage.setData(DATA_KEY, cfg);
      writeFastModelRedirectMirror(true, cfg.model);
      if (modelChanged) {
        ctx.bus.emit('config:model-changed', { model: cfg.model });
      }
      if (showNotification || this.settings.showToasts) {
        ctx.ui.toast(`Config saved (${cfg.model || 'settings updated'})`, {
          level: 'info',
          durationMs: 2200,
        });
      }
    }
  }

  async resetSavedConfig(ctxOverride?: PluginContext<ConfigSaveSettings>): Promise<void> {
    const ctx = ctxOverride ?? this.ctx;
    if (!ctx) return;
    await ctx.storage.setData(DATA_KEY, { ...DEFAULT_SAVED_CONFIG });
    writeFastModelRedirectMirror(true, null);
    ctx.bus.emit('config:model-changed', { model: null });
    ctx.ui.toast('Saved AI Studio config cleared', { level: 'info', durationMs: 2200 });
  }

  private async savePreset(input: UpsertPresetInput): Promise<UpsertPresetResult> {
    const ctx = this.ctx;
    if (!ctx) return { ok: false, error: 'Plugin is not active.' };

    const outcome: { value: UpsertPresetResult } = {
      value: { ok: false, error: 'Failed to save preset.' },
    };
    const updatedStore = await ctx.storage.mutateData<SystemInstructionPresetStore>(
      PRESETS_DATA_KEY,
      { ...DEFAULT_PRESET_STORE, presets: [] },
      (cur) => {
        const normalized = normalizePresetStore(cur);
        const res = upsertPreset(normalized, input);
        outcome.value = res;
        return res.ok ? res.store : normalized;
      }
    );

    this.presetStore = normalizePresetStore(updatedStore);
    this.syncPresetSurfaces();
    if (outcome.value.ok) {
      ctx.ui.toast(`Saved system prompt preset "${outcome.value.preset.name}"`, {
        level: 'info',
        durationMs: 2200,
      });
    }
    return outcome.value;
  }

  private async removePreset(id: string): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;
    const updated = await ctx.storage.mutateData<SystemInstructionPresetStore>(
      PRESETS_DATA_KEY,
      { ...DEFAULT_PRESET_STORE, presets: [] },
      (cur) => deletePreset(normalizePresetStore(cur), id)
    );
    this.presetStore = normalizePresetStore(updated);
    this.syncPresetSurfaces();
    this.presetsDialog?.render();
  }

  private async updateDefaultPreset(id: string | null): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;
    const updated = await ctx.storage.mutateData<SystemInstructionPresetStore>(
      PRESETS_DATA_KEY,
      { ...DEFAULT_PRESET_STORE, presets: [] },
      (cur) => setDefaultPreset(normalizePresetStore(cur), id)
    );
    this.presetStore = normalizePresetStore(updated);
    this.syncPresetSurfaces();
    this.presetsDialog?.render();
  }

  private async updateAutoApplyDefault(enabled: boolean): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;
    const updated = await ctx.storage.mutateData<SystemInstructionPresetStore>(
      PRESETS_DATA_KEY,
      { ...DEFAULT_PRESET_STORE, presets: [] },
      (cur) => setAutoApplyDefaultPreset(normalizePresetStore(cur), enabled)
    );
    this.presetStore = normalizePresetStore(updated);
    this.syncPresetSurfaces();
    this.presetsDialog?.render();
  }

  private async grabSystemInstructionsFromCurrentChat(): Promise<string | null> {
    const ctx = this.ctx;
    if (!ctx) return null;

    let current = ctx.adapter.actions.readSystemInstructionsValue(document);
    if (current === null) {
      // User explicitly clicked "Grab from Current Chat", so expand the collapsed panel once to read it
      const toggle = ctx.adapter.selectors.findSystemInstructionsToggle(document);
      if (toggle) {
        toggle.click();
        await new Promise<void>((resolve) => ctx.timers.setTimeout(resolve, 220));
        current = ctx.adapter.actions.readSystemInstructionsValue(document);
      }
    }

    if (current === null || current.trim().length === 0) {
      return null;
    }
    return current;
  }

  private async applyPreset(preset: SystemInstructionPreset): Promise<boolean> {
    const ctx = this.ctx;
    if (!ctx) return false;
    const ok = await ctx.adapter.actions.setSystemInstructionsValue(preset.content, document, {
      signal: this.activeAbort?.signal,
    });
    if (ok) {
      ctx.ui.toast(`Applied System Prompt: ${preset.name}`, {
        level: 'info',
        durationMs: 2200,
      });
    } else {
      ctx.ui.toast('Could not locate System Instructions field on this page.', {
        level: 'warn',
        durationMs: 2600,
      });
    }
    return ok;
  }

  private syncPresetSurfaces(): void {
    const ctx = this.ctx;
    if (!ctx) return;

    // 1. Dynamic Alt+K Command Palette items for each saved preset
    const nextIds = new Set<string>();
    for (const preset of this.presetStore.presets) {
      const actionId = `${QA_PRESET_APPLY_PREFIX}${preset.id}`;
      nextIds.add(actionId);
      ctx.ui.registerQuickAction({
        id: actionId,
        label: `System Prompt: ${preset.name}`,
        icon: '📝',
        group: 'writing',
        paletteOnly: true,
        onClick: async () => {
          await this.applyPreset(preset);
        },
      });
    }

    for (const oldId of this.registeredPresetActionIds) {
      if (!nextIds.has(oldId)) {
        ctx.ui.unregisterQuickAction(oldId);
      }
    }
    this.registeredPresetActionIds = nextIds;

    // 2. Subtle quick-picker chip on the Powerpack pill bar (only shown once >= 1 preset exists)
    if (this.presetStore.presets.length > 0) {
      const def = getDefaultPreset(this.presetStore);
      const tooltip = def
        ? `System Instruction Presets (Default: ${def.name})`
        : 'System Instruction Presets';
      ctx.ui.setPillBadge(PRESETS_BADGE_ID, {
        text: '📝 Presets',
        title: tooltip,
        tone: 'neutral',
        onClick: () => this.openPresetsModal(),
      });
    } else {
      ctx.ui.setPillBadge(PRESETS_BADGE_ID, null);
    }
  }

  private scheduleAutoApplyDefaultPreset(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    if (this.autoApplyTimerId !== -1) {
      ctx.timers.clearTimeout(this.autoApplyTimerId);
      this.autoApplyTimerId = -1;
    }

    if (!ctx.adapter.selectors.isNewChatPath() || this.autoAppliedPresetForVisit) {
      return;
    }
    if (!this.presetStore.autoApplyDefaultPreset || !this.presetStore.defaultPresetId) {
      return;
    }

    this.autoApplyTimerId = ctx.timers.setTimeout(() => {
      this.autoApplyTimerId = -1;
      void this.tryAutoApplyDefaultPreset();
    }, AUTO_APPLY_PRESET_DELAY_MS);
  }

  private async tryAutoApplyDefaultPreset(): Promise<void> {
    const ctx = this.ctx;
    if (!ctx || this.autoAppliedPresetForVisit) return;
    const isNewChat = ctx.adapter.selectors.isNewChatPath();
    const currentValue = ctx.adapter.actions.readSystemInstructionsValue(document);
    const preset = resolvePresetToApply(this.presetStore, {
      forAutoApply: true,
      isNewChat,
      currentValue,
    });
    if (!preset) return;

    this.autoAppliedPresetForVisit = true;
    const applied = await ctx.adapter.actions.setSystemInstructionsValue(preset.content, document, {
      onlyIfEmpty: true,
      signal: this.activeAbort?.signal,
    });
    if (applied && this.settings.showToasts) {
      ctx.ui.toast(`Auto-applied System Prompt: ${preset.name}`, {
        level: 'info',
        durationMs: 2200,
      });
    }
  }

  private scheduleSave(): void {
    if (!this.ctx || this.isApplyingConfig) return;
    if (this.saveDebounceId !== -1) {
      this.ctx.timers.clearTimeout(this.saveDebounceId);
    }
    this.saveDebounceId = this.ctx.timers.setTimeout(() => {
      this.saveDebounceId = -1;
      void this.captureAndSave(false);
    }, 550);
  }

  private async handleRouteChange(newUrlStr: string, nextPath: string): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;
    const { selectors } = ctx.adapter;

    const enteredNewChat =
      selectors.isNewChatPath(nextPath) &&
      (!selectors.isNewChatPath(this.lastPathname) || Date.now() - this.lastNewChatClick < 2500);

    this.lastPathname = nextPath;

    if (enteredNewChat) {
      this.restoredConfigForVisit = false;
      this.autoAppliedPresetForVisit = false;
      const cfg = await this.loadSavedConfig();
      const targetUrlModel = selectors.getUrlModel(newUrlStr);

      if (cfg.model && targetUrlModel !== cfg.model) {
        if (Date.now() - this.lastUserSettingsInteraction > 2000) {
          if (redirectToSavedModel(cfg.model)) return;
        }
      }

      this.scheduleAutoApplyDefaultPreset();
      await this.restoreSettingsForNewChat();
    } else if (selectors.isNewChatPath(nextPath)) {
      if (!this.isApplyingConfig && Date.now() - this.lastUserSettingsInteraction < 10_000) {
        this.scheduleSave();
      }
    }
  }

  private async restoreSettingsForNewChat(): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;
    const { selectors, actions } = ctx.adapter;

    if (!selectors.isNewChatPath() || this.restoredConfigForVisit) return;
    const cfg = await this.loadSavedConfig();

    const signal = this.activeAbort?.signal;
    const panel = await actions.waitForRunSettings(12_000, signal);
    if (!panel || signal?.aborted || !selectors.isNewChatPath()) return;

    await new Promise<void>((r) => ctx.timers.setTimeout(r, 450));
    if (signal?.aborted || !selectors.isNewChatPath()) return;

    if (!cfg.model && !cfg.thinkingLevel && Object.keys(cfg.tools).length === 0) {
      this.restoredConfigForVisit = true;
      return;
    }

    const activeModel = selectors.detectModelFromDom(panel);
    if (cfg.model && activeModel && activeModel !== cfg.model) {
      if (Date.now() - this.lastUserSettingsInteraction > 4000) {
        if (redirectToSavedModel(cfg.model)) return;
      }
    }

    this.isApplyingConfig = true;
    this.restoredConfigForVisit = true;

    try {
      if (cfg.thinkingLevel) {
        await actions.setThinkingLevel(panel, cfg.thinkingLevel);
      }

      const savedTools = cfg.tools || {};
      if (Object.keys(savedTools).length > 0) {
        await actions.ensureToolsExpanded(panel);
        const toggleMap = selectors.findToolToggleMap(panel);
        for (const [label, desiredState] of Object.entries(savedTools)) {
          const toggle = toggleMap[label];
          if (!toggle || typeof desiredState !== 'boolean') continue;
          await actions.setToolToggle(toggle, desiredState);
        }
      }

      if (this.settings.showToasts) {
        ctx.ui.toast(`Restored config (${cfg.model || 'saved settings'})`, {
          level: 'info',
          durationMs: 2200,
        });
      }
    } catch (err) {
      ctx.logger.warn('Error restoring config:', err);
    } finally {
      ctx.timers.setTimeout(() => {
        this.isApplyingConfig = false;
      }, 400);
    }
  }
}

const controller = new ConfigSaveController();

export const plugin: PowerpackPlugin<ConfigSaveSettings> = {
  id: 'config-save',
  name: 'Config Save',
  description:
    'Auto-saves and restores your model, thinking level, tool toggles, and reusable System Instruction presets.',
  icon: '💾',
  order: 10,
  dataPortability: 'portable',
  defaultEnabled: true,
  defaultSettings: {
    showToasts: true,
  },
  settingsSchema: [
    {
      type: 'info',
      key: 'savedModelInfo',
      label: 'Saved model',
      getValue: async (ctx) => {
        const cfg = await controller.loadSavedConfig(ctx);
        return cfg.model ?? 'None yet';
      },
    },
    {
      type: 'info',
      key: 'savedThinkingInfo',
      label: 'Thinking level',
      getValue: async (ctx) => {
        const cfg = await controller.loadSavedConfig(ctx);
        return cfg.thinkingLevel ?? 'Default';
      },
    },
    {
      type: 'info',
      key: 'savedToolsInfo',
      label: 'Saved tools',
      getValue: async (ctx) => {
        const cfg = await controller.loadSavedConfig(ctx);
        const enabled = Object.entries(cfg.tools)
          .filter(([, v]) => v)
          .map(([k]) => k);
        return enabled.length ? enabled.join(', ') : 'None enabled';
      },
    },
    {
      type: 'info',
      key: 'savedPresetsInfo',
      label: 'System instruction presets',
      getValue: async (ctx) => {
        const store = await controller.loadPresetStore(ctx);
        const def = getDefaultPreset(store);
        const countStr = `${store.presets.length} saved`;
        return def ? `${countStr} (default: ${def.name})` : countStr;
      },
    },
    {
      type: 'action',
      key: 'manageSystemPresets',
      label: 'Manage reusable System Instruction presets',
      buttonLabel: 'Manage Presets',
      variant: 'primary',
      onClick: () => {
        controller.openPresetsModal();
      },
    },
    {
      type: 'boolean',
      key: 'showToasts',
      label: 'Show save/restore toasts',
      description: 'Display brief notifications when settings are saved or restored.',
    },
    {
      type: 'action',
      key: 'saveNow',
      label: 'Snapshot current Run settings',
      buttonLabel: 'Save Now',
      variant: 'primary',
      onClick: async (ctx) => {
        await controller.captureAndSave(true, ctx);
      },
    },
    {
      type: 'action',
      key: 'resetConfig',
      label: 'Clear saved model & tool config',
      buttonLabel: 'Reset Config',
      variant: 'danger',
      onClick: async (ctx) => {
        await controller.resetSavedConfig(ctx);
      },
    },
  ],
  init: (ctx) => controller.init(ctx),
  dispose: () => controller.dispose(),
  onSettingsChange: (next) => controller.onSettingsChange(next),
};
