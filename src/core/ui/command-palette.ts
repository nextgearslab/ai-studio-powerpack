import type { PluginManager } from '../plugin-manager';
import type {
  CommandPaletteDynamicItem,
  CommandPaletteSearchProvider,
  CommandPaletteSnippetPart,
} from '../types';
import { clearChildren, h, isEditableEventTarget } from './dom';
import { normalizeQuickActionLabel } from './quick-menu-logic';
import type { ShadowHostManager } from './shadow-host';

const PALETTE_DIALOG_ID = '__core:command-palette';
const LIST_ID = 'aispp-cmd-palette-list';
const MAX_DYNAMIC_RESULTS = 12;

export type CommandCategory = 'action' | 'core' | 'plugin' | 'search';

export type {
  CommandPaletteDynamicItem,
  CommandPaletteSearchProvider,
  CommandPaletteSnippetPart,
};

export interface CommandPaletteItem {
  id: string;
  label: string;
  category: CommandCategory;
  pluginName?: string;
  subtitle?: string;
  description?: string;
  keywords?: string[];
  icon?: string;
  shortcut?: string;
  badge?: {
    text: string;
    tone: 'on' | 'off';
  };
  badges?: string[];
  snippetParts?: CommandPaletteSnippetPart[];
  rankScore?: number;
  source?: string;
  sectionLabel?: string;
  replacesCommandIds?: string[];
  execute: () => void | Promise<void>;
}

export interface CommandPaletteOptions {
  manager: PluginManager;
  ui: ShadowHostManager;
  onOpenHealth?: () => void;
  onOpenBackup?: () => void;
  onOpenHistory?: () => void | Promise<void>;
  onNewChat?: () => void | Promise<void>;
}

const CATEGORY_ORDER: Record<CommandCategory, number> = {
  action: 0,
  core: 1,
  plugin: 2,
  search: 3,
};

const CATEGORY_LABELS: Record<CommandCategory, string> = {
  action: 'Quick Actions',
  core: 'Powerpack',
  plugin: 'Plugins',
  search: 'Search Results',
};

function isWordBoundary(text: string, index: number): boolean {
  if (index <= 0) return true;
  const prev = text.charCodeAt(index - 1);
  // Space, hyphen, underscore, slash, dot, colon, parens
  return (
    prev === 32 ||
    prev === 45 ||
    prev === 95 ||
    prev === 47 ||
    prev === 46 ||
    prev === 58 ||
    prev === 40 ||
    prev === 41
  );
}

/**
 * Scores how well a single normalized query string matches a normalized target string.
 * Returns 0 when there is no match.
 */
function scoreSingleTarget(target: string, query: string, allowSubsequence = true): number {
  if (!target || !query) return 0;

  if (target === query) {
    return 1000;
  }

  const coverage = Math.min(1, query.length / target.length);

  if (target.startsWith(query)) {
    return 860 + Math.round(coverage * 80);
  }

  // Word-prefix match (e.g. "lin" -> "chat lineage map", "zen" -> "toggle zen mode")
  let searchFrom = 0;
  while (searchFrom <= target.length - query.length) {
    const idx = target.indexOf(query, searchFrom);
    if (idx === -1) break;
    if (isWordBoundary(target, idx)) {
      const posPenalty = Math.min(60, idx * 2);
      return 740 - posPenalty + Math.round(coverage * 60);
    }
    searchFrom = idx + 1;
  }

  // Contiguous substring match
  const subIdx = target.indexOf(query);
  if (subIdx !== -1) {
    const posPenalty = Math.min(80, subIdx * 2);
    return 580 - posPenalty + Math.round(coverage * 50);
  }

  if (!allowSubsequence) {
    return 0;
  }

  // Subsequence fuzzy match (all query characters appear in order)
  let qi = 0;
  let consecutive = 0;
  let maxConsecutive = 0;
  let boundaryHits = 0;
  let gaps = 0;
  let lastMatchIdx = -1;

  for (let ti = 0; ti < target.length && qi < query.length; ti++) {
    if (target.charCodeAt(ti) === query.charCodeAt(qi)) {
      if (lastMatchIdx !== -1 && ti === lastMatchIdx + 1) {
        consecutive++;
        if (consecutive > maxConsecutive) maxConsecutive = consecutive;
      } else {
        if (lastMatchIdx !== -1) {
          gaps += ti - lastMatchIdx - 1;
        }
        consecutive = 1;
        if (maxConsecutive === 0) maxConsecutive = 1;
      }
      if (isWordBoundary(target, ti)) {
        boundaryHits++;
      }
      lastMatchIdx = ti;
      qi++;
    }
  }

  if (qi < query.length) {
    return 0;
  }

  const score =
    260 +
    maxConsecutive * 24 +
    boundaryHits * 28 +
    Math.round(coverage * 40) -
    Math.min(140, gaps * 4);

  return Math.max(40, score);
}

function scoreCommand(item: CommandPaletteItem, normalizedQuery: string): number {
  const labelNorm = item.label.toLowerCase();
  const pluginNorm = (item.pluginName ?? '').toLowerCase();
  const descNorm = (item.description ?? '').toLowerCase();
  const shortcutNorm = (item.shortcut ?? '').toLowerCase();
  const keywordsNorm = (item.keywords ?? []).join(' ').toLowerCase();
  const combinedNorm = [labelNorm, pluginNorm, shortcutNorm, keywordsNorm, descNorm]
    .filter(Boolean)
    .join(' ');

  let best = scoreSingleTarget(labelNorm, normalizedQuery);

  if (pluginNorm) {
    best = Math.max(best, Math.round(scoreSingleTarget(pluginNorm, normalizedQuery) * 0.72));
    best = Math.max(
      best,
      Math.round(scoreSingleTarget(`${pluginNorm} ${labelNorm}`, normalizedQuery) * 0.8)
    );
  }
  if (shortcutNorm) {
    best = Math.max(best, Math.round(scoreSingleTarget(shortcutNorm, normalizedQuery) * 0.65));
  }
  if (keywordsNorm) {
    best = Math.max(best, Math.round(scoreSingleTarget(keywordsNorm, normalizedQuery) * 0.6));
  }
  if (descNorm) {
    best = Math.max(best, Math.round(scoreSingleTarget(descNorm, normalizedQuery, false) * 0.45));
  }

  // Multi-word token matching (e.g. "disable voice", "open settings", "wide chat")
  if (normalizedQuery.includes(' ')) {
    const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
    if (tokens.length > 1) {
      let tokenSum = 0;
      let allMatched = true;
      for (const tok of tokens) {
        const labelTok = scoreSingleTarget(labelNorm, tok, true);
        const comboTok = Math.round(scoreSingleTarget(combinedNorm, tok, false) * 0.7);
        const tokScore = Math.max(labelTok, comboTok);
        if (tokScore <= 0) {
          allMatched = false;
          break;
        }
        tokenSum += tokScore;
      }
      if (allMatched) {
        const avgTokenScore = Math.round(tokenSum / tokens.length);
        best = Math.max(best, avgTokenScore);
      }
    }
  }

  return best;
}

/**
 * Pure fuzzy search and ranking helper for Command Palette items.
 * Supports case-insensitive exact, prefix, word-prefix, substring, multi-token, and
 * subsequence fuzzy matching. With an empty query, preserves category priority
 * (`action` -> `core` -> `plugin`) and original relative order.
 */
export function filterAndRankCommands<T extends CommandPaletteItem>(
  commands: readonly T[],
  query: string
): T[] {
  const normalized = query.trim().toLowerCase();

  if (!normalized) {
    return commands
      .map((item, idx) => ({ item, idx }))
      .sort((a, b) => {
        const catDiff = CATEGORY_ORDER[a.item.category] - CATEGORY_ORDER[b.item.category];
        return catDiff !== 0 ? catDiff : a.idx - b.idx;
      })
      .map((entry) => entry.item);
  }

  const scored: Array<{ item: T; score: number; idx: number }> = [];
  for (let i = 0; i < commands.length; i++) {
    const item = commands[i];
    const score = scoreCommand(item, normalized);
    if (score > 0) {
      scored.push({ item, score, idx: i });
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const catDiff = CATEGORY_ORDER[a.item.category] - CATEGORY_ORDER[b.item.category];
    if (catDiff !== 0) return catDiff;
    return a.idx - b.idx;
  });

  return scored.map((entry) => entry.item);
}

export function isAltKEvent(e: KeyboardEvent): boolean {
  if (e.repeat) return false;
  if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return false;
  if (typeof e.getModifierState === 'function' && e.getModifierState('AltGraph')) return false;
  return e.key.toLowerCase() === 'k' || e.code === 'KeyK';
}

export class CommandPalette {
  private readonly manager: PluginManager;
  private readonly ui: ShadowHostManager;
  private readonly onOpenHealth?: () => void;
  private readonly onOpenBackup?: () => void;
  private readonly onOpenHistory?: () => void | Promise<void>;
  private readonly onNewChat?: () => void | Promise<void>;

  private dialogEl: HTMLDialogElement | null = null;
  private inputEl: HTMLInputElement | null = null;
  private listEl: HTMLDivElement | null = null;
  private countEl: HTMLSpanElement | null = null;

  private allCommands: CommandPaletteItem[] = [];
  private filteredCommands: CommandPaletteItem[] = [];
  private readonly localSearchProviders = new Map<string, CommandPaletteSearchProvider>();
  private activeIndex = 0;
  private previousFocusEl: HTMLElement | null = null;
  private mounted = false;

  private readonly handleGlobalKeydown = (e: KeyboardEvent): void => {
    if (!isAltKEvent(e)) return;
    if (!this.isOpen() && this.ui.isOwnNode(e.target) && isEditableEventTarget(e)) return;
    e.preventDefault();
    e.stopPropagation();
    this.toggle();
  };

  constructor(opts: CommandPaletteOptions) {
    this.manager = opts.manager;
    this.ui = opts.ui;
    this.onOpenHealth = opts.onOpenHealth;
    this.onOpenBackup = opts.onOpenBackup;
    this.onOpenHistory = opts.onOpenHistory;
    this.onNewChat = opts.onNewChat;
  }

  mount(): void {
    if (this.mounted) return;
    this.mounted = true;
    window.addEventListener('keydown', this.handleGlobalKeydown, true);
    this.ui.setCommandPaletteHandler(() => this.toggle());
  }

  isOpen(): boolean {
    return Boolean(this.dialogEl?.open);
  }

  toggle(): void {
    if (this.isOpen()) {
      this.close({ restoreFocus: true });
    } else {
      this.open();
    }
  }

  registerSearchProvider(provider: CommandPaletteSearchProvider): () => void {
    this.localSearchProviders.set(provider.id, provider);
    return () => {
      if (this.localSearchProviders.get(provider.id) === provider) {
        this.localSearchProviders.delete(provider.id);
      }
    };
  }

  open(): void {
    this.ensureDialog();
    if (!this.dialogEl || !this.inputEl) return;

    const active = document.activeElement;
    this.previousFocusEl =
      active instanceof HTMLElement && !this.ui.isOwnNode(active) ? active : null;

    this.inputEl.placeholder =
      this.getActiveSearchProviders().length > 0
        ? 'Type a command or search…'
        : 'Type a command or search plugins…';

    this.allCommands = this.buildCommands();
    this.inputEl.value = '';
    this.activeIndex = 0;
    this.applyFilter('');

    if (!this.dialogEl.open) {
      if (typeof this.dialogEl.showModal === 'function') {
        this.dialogEl.showModal();
      } else {
        this.dialogEl.setAttribute('open', '');
      }
    }

    this.focusInput();
  }

  close(opts: { restoreFocus?: boolean } = {}): void {
    const restoreFocus = opts.restoreFocus ?? true;
    const prevEl = this.previousFocusEl;
    this.previousFocusEl = null;

    if (this.dialogEl?.open) {
      if (typeof this.dialogEl.close === 'function') {
        this.dialogEl.close();
      } else {
        this.dialogEl.removeAttribute('open');
      }
    }

    if (restoreFocus && prevEl && prevEl.isConnected) {
      try {
        prevEl.focus();
      } catch {
        // Ignore non-focusable restore targets
      }
    }
  }

  dispose(): void {
    if (this.mounted) {
      window.removeEventListener('keydown', this.handleGlobalKeydown, true);
      this.ui.setCommandPaletteHandler(null);
      this.mounted = false;
    }
    this.close({ restoreFocus: false });
    this.ui.unmountDialog(PALETTE_DIALOG_ID);
    this.dialogEl = null;
    this.inputEl = null;
    this.listEl = null;
    this.countEl = null;
    this.allCommands = [];
    this.filteredCommands = [];
    this.localSearchProviders.clear();
  }

  private getActiveSearchProviders(): CommandPaletteSearchProvider[] {
    const merged = new Map<string, CommandPaletteSearchProvider>();
    for (const provider of this.ui.getSearchProviders()) {
      merged.set(provider.id, provider);
    }
    for (const provider of this.localSearchProviders.values()) {
      merged.set(provider.id, provider);
    }
    return Array.from(merged.values());
  }

  private queryDynamicProviders(query: string): CommandPaletteItem[] {
    const trimmed = query.trim();
    if (!trimmed) return [];

    const providers = this.getActiveSearchProviders();
    if (providers.length === 0) return [];

    const collected: Array<{ item: CommandPaletteItem; order: number }> = [];
    const seenIds = new Set<string>();
    let order = 0;

    for (const provider of providers) {
      let rawResults: CommandPaletteDynamicItem[] = [];
      try {
        rawResults = provider.search(query) ?? [];
      } catch (err) {
        console.error(
          `[AI Studio Powerpack] Command Palette search provider "${provider.id}" failed:`,
          err
        );
        continue;
      }

      if (!Array.isArray(rawResults) || rawResults.length === 0) continue;
      const cap =
        typeof provider.maxResults === 'number' && provider.maxResults > 0
          ? Math.min(MAX_DYNAMIC_RESULTS, Math.floor(provider.maxResults))
          : MAX_DYNAMIC_RESULTS;

      let addedFromProvider = 0;
      for (const hit of rawResults) {
        if (addedFromProvider >= cap) break;
        if (!hit || !hit.id || !hit.label) continue;
        const itemId = `dyn:${provider.id}:${hit.id}`;
        if (seenIds.has(itemId)) continue;
        seenIds.add(itemId);

        collected.push({
          order: order++,
          item: {
            id: itemId,
            label: hit.label,
            category: 'search',
            subtitle: hit.subtitle,
            description: hit.description,
            icon: hit.icon ?? '🔎',
            shortcut: hit.shortcut,
            badges: hit.badges,
            snippetParts: hit.snippetParts,
            rankScore: hit.rankScore,
            source: hit.source ?? provider.id,
            sectionLabel: provider.sectionLabel ?? CATEGORY_LABELS.search,
            replacesCommandIds: hit.replacesCommandIds,
            execute: hit.execute,
          },
        });
        addedFromProvider++;
      }
    }

    collected.sort((a, b) => {
      const scoreDiff = (b.item.rankScore ?? 0) - (a.item.rankScore ?? 0);
      return scoreDiff !== 0 ? scoreDiff : a.order - b.order;
    });

    return collected.slice(0, MAX_DYNAMIC_RESULTS).map((entry) => entry.item);
  }

  private focusInput(): void {
    if (!this.inputEl) return;
    try {
      this.inputEl.focus();
      this.inputEl.select();
    } catch {
      // Ignore focus failures in restricted environments
    }
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => {
        if (this.isOpen() && this.inputEl) {
          try {
            this.inputEl.focus();
          } catch {}
        }
      });
    }
  }

  private buildCommands(): CommandPaletteItem[] {
    const items: CommandPaletteItem[] = [];

    // 1. Registered plugin Quick Actions
    for (const qa of this.ui.getQuickActions()) {
      const prefixId = qa.pluginId ?? (qa.id.includes(':') ? qa.id.split(':')[0] : undefined);
      const pluginName =
        qa.pluginName ?? (prefixId ? this.manager.getPlugin(prefixId)?.name : undefined);
      const displayLabel = normalizeQuickActionLabel(qa.label, qa.shortcut);
      items.push({
        id: `qa:${qa.id}`,
        label: displayLabel,
        category: 'action',
        pluginName,
        icon: qa.icon ?? '▸',
        shortcut: qa.shortcut,
        keywords: qa.label !== displayLabel ? [qa.label] : undefined,
        execute: () => qa.onClick(),
      });
    }

    // 1b. Quick navigation actions (if not already registered by a plugin)
    if (
      this.onNewChat &&
      !items.some((item) => item.label.trim().toLowerCase() === 'new chat')
    ) {
      const openNewChat = this.onNewChat;
      items.push({
        id: 'nav:new-chat',
        label: 'New Chat',
        category: 'action',
        pluginName: 'Navigation',
        icon: '➕',
        keywords: ['new', 'chat', 'prompt', 'playground', 'start', 'create'],
        execute: () => openNewChat(),
      });
    }

    if (
      this.onOpenHistory &&
      !items.some((item) => {
        const lower = item.label.trim().toLowerCase();
        return lower === 'open history' || lower === 'open history (/library)';
      })
    ) {
      const openHistory = this.onOpenHistory;
      items.push({
        id: 'nav:open-history',
        label: 'Open History (/library)',
        category: 'action',
        pluginName: 'Navigation',
        icon: '🕘',
        keywords: ['history', 'library', 'chats', 'prompts', 'home', 'all chats'],
        execute: () => openHistory(),
      });
    }

    // 2. Core Powerpack actions
    items.push({
      id: 'core:open-settings',
      label: 'Open Powerpack Settings',
      category: 'core',
      pluginName: 'Core',
      icon: '⚙️',
      keywords: ['preferences', 'drawer', 'config', 'options'],
      execute: () => {
        this.ui.openSettingsDrawer();
      },
    });

    if (this.onOpenHealth) {
      const openHealth = this.onOpenHealth;
      items.push({
        id: 'core:open-health',
        label: 'Open Diagnostics / Health',
        category: 'core',
        pluginName: 'Core',
        icon: '🩺',
        keywords: ['diagnostics', 'health', 'status', 'probes', 'report'],
        execute: () => {
          openHealth();
        },
      });
    }

    if (this.onOpenBackup) {
      const openBackup = this.onOpenBackup;
      items.push({
        id: 'core:open-backup',
        label: 'Open Backup / Port',
        category: 'core',
        pluginName: 'Core',
        icon: '💾',
        keywords: ['export', 'import', 'backup', 'port', 'migrate', 'json'],
        execute: () => {
          openBackup();
        },
      });
    }

    items.push({
      id: 'core:reset-positions',
      label: 'Reset Floating Positions',
      category: 'core',
      pluginName: 'Core',
      icon: '📍',
      keywords: ['reset', 'launcher', 'hud', 'widget', 'position'],
      execute: async () => {
        await this.ui.resetLauncherPosition();
        this.manager.resetFloatingPositions();
        this.ui.toast('Floating widget positions reset', { level: 'info', durationMs: 2000 });
      },
    });

    // 3. Live toggles for every auto-discovered plugin
    for (const plugin of this.manager.getPlugins()) {
      const currentlyEnabled = this.manager.isEnabled(plugin.id);
      const verb = currentlyEnabled ? 'Disable' : 'Enable';
      items.push({
        id: `plugin-toggle:${plugin.id}`,
        label: `${verb} ${plugin.name}`,
        category: 'plugin',
        pluginName: plugin.name,
        description: plugin.description,
        icon: plugin.icon ?? '🧩',
        keywords: ['toggle', 'plugin', plugin.id, currentlyEnabled ? 'off' : 'on'],
        badge: {
          text: currentlyEnabled ? 'ON' : 'OFF',
          tone: currentlyEnabled ? 'on' : 'off',
        },
        execute: async () => {
          const nextState = !currentlyEnabled;
          await this.manager.setEnabled(plugin.id, nextState);
          this.ui.toast(`${plugin.name} ${nextState ? 'enabled' : 'disabled'}`, {
            level: 'info',
            durationMs: 2000,
          });
        },
      });
    }

    return items;
  }

  private ensureDialog(): void {
    if (this.dialogEl) return;

    this.inputEl = h('input', {
      type: 'text',
      className: 'aispp-cmd-input',
      role: 'combobox',
      'aria-label': 'Search Powerpack commands',
      'aria-autocomplete': 'list',
      'aria-expanded': 'true',
      'aria-controls': LIST_ID,
      placeholder: 'Type a command or search plugins…',
      autocomplete: 'off',
      spellcheck: 'false',
      onInput: () => {
        this.applyFilter(this.inputEl?.value ?? '');
      },
      onKeydown: (e: KeyboardEvent) => {
        this.handleInputKeydown(e);
      },
    });

    const searchWrap = h(
      'div',
      { className: 'aispp-cmd-search-wrap' },
      h('span', { className: 'aispp-cmd-search-icon', 'aria-hidden': 'true' }, '⌘'),
      this.inputEl,
      h('kbd', { className: 'aispp-cmd-kbd', 'aria-hidden': 'true' }, 'Esc')
    );

    this.listEl = h('div', {
      id: LIST_ID,
      className: 'aispp-cmd-list',
      role: 'listbox',
      'aria-label': 'Powerpack commands',
    });

    this.countEl = h('span', {}, '0 commands');

    const footer = h(
      'div',
      { className: 'aispp-cmd-foot' },
      h(
        'div',
        { className: 'aispp-cmd-foot-hints' },
        h('span', {}, '↑↓ Navigate'),
        h('span', {}, '↵ Run'),
        h('span', {}, 'Esc Close'),
        h('span', {}, 'Alt+K Toggle')
      ),
      this.countEl
    );

    const dialog = h(
      'dialog',
      {
        className: 'aispp-dialog aispp-cmd-dialog',
        'aria-label': 'Powerpack Command Palette',
        closedby: 'any',
      },
      searchWrap,
      this.listEl,
      footer
    );

    dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      this.close({ restoreFocus: true });
    });

    // Light-dismiss fallback for Chrome < 134 without closedby support
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      let pressedOutside = false;
      const isOutside = (e: PointerEvent) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      dialog.addEventListener('pointerdown', (e) => {
        pressedOutside = isOutside(e);
      });
      dialog.addEventListener('pointerup', (e) => {
        if (pressedOutside && isOutside(e)) {
          this.close({ restoreFocus: true });
        }
      });
    } else {
      dialog.addEventListener('close', () => {
        const prevEl = this.previousFocusEl;
        this.previousFocusEl = null;
        if (prevEl && prevEl.isConnected) {
          try {
            prevEl.focus();
          } catch {}
        }
      });
    }

    this.dialogEl = dialog;
    this.ui.mountDialog(PALETTE_DIALOG_ID, dialog);
  }

  private applyFilter(query: string): void {
    const trimmed = query.trim();
    const staticResults = filterAndRankCommands(this.allCommands, query);
    const dynamicResults =
      trimmed.length > 0 && this.isOpen() ? this.queryDynamicProviders(query) : [];

    let dedupedStatic = staticResults;
    if (dynamicResults.length > 0) {
      const suppressedIds = new Set<string>();
      for (const dyn of dynamicResults) {
        if (!dyn.replacesCommandIds) continue;
        for (const id of dyn.replacesCommandIds) {
          if (!id) continue;
          suppressedIds.add(id);
          if (!id.startsWith('qa:')) {
            suppressedIds.add(`qa:${id}`);
          }
        }
      }
      if (suppressedIds.size > 0) {
        dedupedStatic = staticResults.filter((item) => !suppressedIds.has(item.id));
      }
    }

    this.filteredCommands = [...dedupedStatic, ...dynamicResults];
    this.activeIndex = 0;
    this.renderList(trimmed.length > 0);
  }

  private renderList(hasQuery: boolean): void {
    if (!this.listEl) return;
    clearChildren(this.listEl);

    const hasDynamicHits = this.filteredCommands.some((item) => item.category === 'search');

    if (this.countEl) {
      const n = this.filteredCommands.length;
      const noun = hasDynamicHits
        ? n === 1
          ? 'result'
          : 'results'
        : n === 1
          ? 'command'
          : 'commands';
      this.countEl.textContent = `${n} ${noun}`;
    }

    if (this.filteredCommands.length === 0) {
      this.inputEl?.removeAttribute('aria-activedescendant');
      const emptyLabel =
        hasQuery && this.getActiveSearchProviders().length > 0
          ? 'No matching commands or results'
          : 'No matching commands';
      this.listEl.appendChild(h('div', { className: 'aispp-cmd-empty' }, emptyLabel));
      return;
    }

    let lastCategory: CommandCategory | null = null;
    let lastDynamicSection: string | null = null;

    this.filteredCommands.forEach((item, index) => {
      if (!hasQuery && item.category !== lastCategory) {
        lastCategory = item.category;
        this.listEl?.appendChild(
          h(
            'div',
            { className: 'aispp-cmd-group-label', role: 'presentation' },
            CATEGORY_LABELS[item.category]
          )
        );
      } else if (hasQuery && item.category === 'search') {
        const sectionTitle = item.sectionLabel ?? CATEGORY_LABELS.search;
        if (sectionTitle !== lastDynamicSection) {
          lastDynamicSection = sectionTitle;
          this.listEl?.appendChild(
            h('div', { className: 'aispp-cmd-group-label', role: 'presentation' }, sectionTitle)
          );
        }
      }

      const optId = `aispp-cmd-opt-${index}`;
      const isActive = index === this.activeIndex;
      const hasSnippet = Boolean(item.snippetParts && item.snippetParts.length > 0);
      const subtitle =
        item.subtitle ??
        (item.category === 'action' && item.pluginName
          ? item.pluginName
          : item.category === 'plugin'
            ? item.description
            : undefined);

      const metaNodes: Array<HTMLElement | null> = [];
      if (item.badges && item.badges.length > 0) {
        for (const badgeText of item.badges) {
          if (!badgeText) continue;
          metaNodes.push(h('span', { className: 'aispp-cmd-badge' }, badgeText));
        }
      }
      if (item.badge) {
        metaNodes.push(
          h(
            'span',
            {
              className: `aispp-cmd-pill ${item.badge.tone === 'on' ? 'aispp-cmd-pill--on' : 'aispp-cmd-pill--off'}`,
            },
            item.badge.text
          )
        );
      }
      if (item.shortcut) {
        metaNodes.push(h('kbd', { className: 'aispp-cmd-kbd' }, item.shortcut));
      }

      const snippetNode = hasSnippet
        ? h(
            'span',
            { className: 'aispp-cmd-item-snippet' },
            item.snippetParts!.map((part) =>
              part.match ? h('mark', { className: 'aispp-cmd-mark' }, part.text) : part.text
            )
          )
        : null;

      const row = h(
        'button',
        {
          type: 'button',
          id: optId,
          role: 'option',
          'aria-selected': String(isActive),
          className: `aispp-cmd-item${isActive ? ' is-active' : ''}${hasSnippet ? ' has-snippet' : ''}`,
          tabIndex: -1,
          dataset: { cmdIndex: String(index) },
          onPointerenter: () => {
            if (this.activeIndex !== index) {
              this.setActiveIndex(index, false);
            }
          },
          onClick: () => {
            this.executeAt(index);
          },
        },
        h('span', { className: 'aispp-cmd-item-icon', 'aria-hidden': 'true' }, item.icon ?? '▸'),
        h(
          'span',
          { className: 'aispp-cmd-item-main' },
          h(
            'span',
            { className: 'aispp-cmd-item-head' },
            h('span', { className: 'aispp-cmd-item-label' }, item.label),
            metaNodes.length > 0 ? h('span', { className: 'aispp-cmd-item-meta' }, metaNodes) : null
          ),
          snippetNode ?? (subtitle ? h('span', { className: 'aispp-cmd-item-sub' }, subtitle) : null)
        )
      );

      this.listEl?.appendChild(row);
    });

    this.inputEl?.setAttribute('aria-activedescendant', `aispp-cmd-opt-${this.activeIndex}`);
  }

  private setActiveIndex(nextIndex: number, scrollIntoView: boolean): void {
    const count = this.filteredCommands.length;
    if (count === 0 || !this.listEl) return;

    const wrapped = ((nextIndex % count) + count) % count;
    this.activeIndex = wrapped;

    const options = this.listEl.querySelectorAll<HTMLButtonElement>('[role="option"]');
    options.forEach((opt) => {
      const idx = Number(opt.dataset.cmdIndex);
      const active = idx === wrapped;
      opt.classList.toggle('is-active', active);
      opt.setAttribute('aria-selected', String(active));
      if (active) {
        this.inputEl?.setAttribute('aria-activedescendant', opt.id);
        if (scrollIntoView && typeof opt.scrollIntoView === 'function') {
          opt.scrollIntoView({ block: 'nearest' });
        }
      }
    });
  }

  private handleInputKeydown(e: KeyboardEvent): void {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      this.setActiveIndex(this.activeIndex + 1, true);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      this.setActiveIndex(this.activeIndex - 1, true);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      this.executeAt(this.activeIndex);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.close({ restoreFocus: true });
    }
  }

  private executeAt(index: number): void {
    const item = this.filteredCommands[index];
    if (!item) return;
    this.close({ restoreFocus: false });
    Promise.resolve(item.execute()).catch((err) => {
      console.error(`[AI Studio Powerpack] Command "${item.id}" failed:`, err);
      this.ui.toast(`Command failed: ${item.label}`, { level: 'error' });
    });
  }
}
