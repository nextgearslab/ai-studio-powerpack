import type { TranscriptTurn } from '../../adapters/aistudio/types';
import type { PluginContext, PowerpackPlugin } from '../../core/types';
import { isEditableEventTarget } from '../../core/ui/dom';
import {
  buildExportFilename,
  formatChatAsMarkdown,
  type ExportMovedCheckpoint,
  type ExportOptions,
} from './exporter';
import {
  ChatHydrationCache,
  computeIndexCoverage,
  formatMarkdownByteSize,
  mergeHydratedTurns,
  planIncrementalHydration,
  toLiveTurnSnapshot,
} from './hydration-cache';
import {
  TURN_NAVIGATOR_CSS,
  TurnNavigatorDialog,
  type CacheStatusSummary,
  type ExportActionResult,
  type ExportProgressInfo,
  type IndexActionResult,
  type IndexProgressInfo,
  type IndexStatusSummary,
  type MovedChatCheckpointInfo,
  type TurnExportRequestOptions,
} from './ui';

export interface TurnNavigatorSettings extends Record<string, unknown> {
  includeThoughts: boolean;
  includeTimestamps: boolean;
}

const DEFAULT_SETTINGS: TurnNavigatorSettings = {
  includeThoughts: false,
  includeTimestamps: true,
};

const DIALOG_ID = 'turn-navigator';
const STYLE_ID = 'turn-navigator';
const QA_NAVIGATOR_ID = 'open-turn-navigator';
const QA_EXPORT_ID = 'export-chat-markdown';
const HANDOFF_PLUGIN_ID = 'handoff-workflow';
const HANDOFF_EXTERNAL_LINKS_KEY = 'externalLinks';

/**
 * Defensively reads a `moved_out` turn checkpoint for `promptId` from
 * `aispp:data:handoff-workflow:externalLinks` without any hard dependency on `handoff-workflow`.
 */
export function extractMovedChatCheckpoint(
  rawExternalLinksStore: unknown,
  promptId: string | null | undefined
): MovedChatCheckpointInfo | null {
  if (!promptId || typeof promptId !== 'string') return null;
  const cleanId = promptId.trim();
  if (!cleanId) return null;
  if (
    !rawExternalLinksStore ||
    typeof rawExternalLinksStore !== 'object' ||
    Array.isArray(rawExternalLinksStore)
  ) {
    return null;
  }
  const links = (rawExternalLinksStore as { links?: unknown }).links;
  if (!links || typeof links !== 'object' || Array.isArray(links)) {
    return null;
  }
  if (!Object.prototype.hasOwnProperty.call(links, cleanId)) {
    return null;
  }
  const rec = (links as Record<string, unknown>)[cleanId];
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) {
    return null;
  }
  const entry = rec as {
    direction?: unknown;
    accountLabel?: unknown;
    movedAtTurnCount?: unknown;
  };
  if (entry.direction !== 'moved_out') return null;
  if (typeof entry.accountLabel !== 'string' || !entry.accountLabel.trim()) return null;
  if (typeof entry.movedAtTurnCount !== 'number' || !Number.isFinite(entry.movedAtTurnCount)) {
    return null;
  }
  const turnCount = Math.floor(entry.movedAtTurnCount);
  if (turnCount < 1) return null;
  return {
    accountLabel: entry.accountLabel.trim(),
    movedAtTurnCount: turnCount,
  };
}

export function isAltJEvent(e: KeyboardEvent): boolean {
  if (e.repeat) return false;
  if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return false;
  if (typeof e.getModifierState === 'function' && e.getModifierState('AltGraph')) return false;
  return e.key.toLowerCase() === 'j' || e.code === 'KeyJ';
}

interface ClipboardWriteResult {
  ok: boolean;
  unfocused: boolean;
}

async function copyTextToClipboard(text: string): Promise<ClipboardWriteResult> {
  const isFocused = typeof document.hasFocus === 'function' ? document.hasFocus() : true;
  let clipboardErrName = '';

  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return { ok: true, unfocused: false };
    } catch (err) {
      clipboardErrName = err instanceof Error ? err.name : '';
    }
  }

  // Only attempt execCommand fallback when the document is focused and wasn't explicitly rejected by NotAllowedError
  if (!isFocused || clipboardErrName === 'NotAllowedError') {
    return { ok: false, unfocused: true };
  }

  if (typeof document.execCommand === 'function') {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      ta.style.top = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      if (ok) return { ok: true, unfocused: false };
    } catch {
      // Fall through to failure result
    }
  }

  return { ok: false, unfocused: !isFocused };
}

function triggerMarkdownDownload(markdown: string, filename: string): void {
  const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function turnCountLabel(count: number): string {
  return `${count} ${count === 1 ? 'turn' : 'turns'}`;
}

function unhydratedWarningDetail(unhydratedCount: number): string {
  return `${unhydratedCount} off-screen ${unhydratedCount === 1 ? 'turn' : 'turns'} could not hydrate`;
}

const RECOVERY_COPY_BUTTON_LABEL = 'Hydrated! Click to Copy Markdown';

class TurnNavigatorController {
  private ctx: PluginContext<TurnNavigatorSettings> | null = null;
  private settings: TurnNavigatorSettings = { ...DEFAULT_SETTINGS };
  private dialog: TurnNavigatorDialog | null = null;
  private readonly hydrationCache = new ChatHydrationCache();
  private externalLinksRaw: unknown = null;

  async init(ctx: PluginContext<TurnNavigatorSettings>): Promise<void> {
    this.ctx = ctx;
    this.settings = await ctx.storage.getSettings();
    this.externalLinksRaw = await ctx.storage.readExternalData<unknown>(
      HANDOFF_PLUGIN_ID,
      HANDOFF_EXTERNAL_LINKS_KEY,
      null
    );

    ctx.storage.onExternalDataChange<unknown>(
      HANDOFF_PLUGIN_ID,
      HANDOFF_EXTERNAL_LINKS_KEY,
      (next) => {
        this.externalLinksRaw = next;
        if (this.dialog?.isOpen()) {
          this.dialog.refreshTurns();
        }
      }
    );

    ctx.ui.addStyleSheet(STYLE_ID, TURN_NAVIGATOR_CSS);

    this.dialog = new TurnNavigatorDialog({
      readTurns: () => this.readTurnsWithCacheOverlay(),
      getCacheStatus: () => this.getCurrentChatCacheStatus(),
      getIndexStatus: () => this.getCurrentIndexStatus(),
      getMovedCheckpoint: () => this.getCurrentMovedCheckpoint(),
      runIndex: async (onProgress, signal) => {
        return await this.executeIndex(onProgress, signal);
      },
      jumpToTurn: (index) => {
        const ok = ctx.adapter.actions.scrollToTurnIndex(index, document);
        if (!ok) {
          ctx.ui.toast(`Could not locate turn #${index + 1}`, { level: 'warn' });
        }
        return ok;
      },
      copyTurnText: async (turn) => {
        await this.copySingleTurn(turn);
      },
      runExport: async (mode, opts, onProgress, signal) => {
        return await this.executeExport(mode, opts, onProgress, signal);
      },
      getExportDefaults: () => ({
        includeThoughts: this.settings.includeThoughts,
        includeTimestamps: this.settings.includeTimestamps,
      }),
      onExportOptionChange: (partial) => {
        this.settings = { ...this.settings, ...partial };
        void ctx.storage.setSettings(partial);
      },
      isOwnNode: (node) => ctx.ui.isOwnNode(node),
    });

    ctx.ui.mountDialog(DIALOG_ID, this.dialog.getDialog());

    ctx.ui.registerQuickAction({
      id: QA_NAVIGATOR_ID,
      label: 'Turn Navigator',
      icon: '🧭',
      shortcut: 'Alt+J',
      group: 'navigation',
      onClick: () => this.openDialog(false),
    });

    ctx.ui.registerQuickAction({
      id: QA_EXPORT_ID,
      label: 'Export Chat as Markdown (.md)',
      icon: '📄',
      group: 'workflow',
      onClick: () => this.openDialog(true),
    });

    ctx.timers.addEventListener(
      window,
      'keydown',
      (e: KeyboardEvent) => {
        if (!isAltJEvent(e)) return;
        if (!this.dialog?.isOpen() && ctx.ui.isOwnNode(e.target) && isEditableEventTarget(e)) return;
        e.preventDefault();
        e.stopPropagation();
        this.toggleDialog();
      },
      true
    );

    ctx.bus.on('route:change', (ev) => {
      if (ctx.adapter.selectors.isNewChatPath(ev.pathname)) {
        this.hydrationCache.invalidate('new_chat');
      }
      this.dialog?.clearStatusBanner();
      if (this.dialog?.isOpen()) {
        this.dialog.close({ restoreFocus: false });
      }
    });
  }

  onSettingsChange(next: TurnNavigatorSettings): void {
    this.settings = { ...next };
  }

  openDialog(expandExport = false): void {
    this.dialog?.open({ expandExport });
  }

  toggleDialog(): void {
    if (!this.dialog) return;
    if (this.dialog.isOpen()) {
      this.dialog.close({ restoreFocus: true });
    } else {
      this.dialog.open({ expandExport: false });
    }
  }

  dispose(): void {
    this.hydrationCache.clear();
    this.externalLinksRaw = null;
    this.dialog?.dispose();
    this.dialog = null;
    if (this.ctx) {
      this.ctx.ui.unregisterQuickAction(QA_NAVIGATOR_ID);
      this.ctx.ui.unregisterQuickAction(QA_EXPORT_ID);
      this.ctx.ui.unmountDialog(DIALOG_ID);
      this.ctx.ui.removeStyleSheet(STYLE_ID);
    }
    this.ctx = null;
  }

  private getCurrentMovedCheckpoint(): MovedChatCheckpointInfo | null {
    const ctx = this.ctx;
    if (!ctx) return null;
    const promptId = ctx.adapter.selectors.getPromptIdFromLocation();
    return extractMovedChatCheckpoint(this.externalLinksRaw, promptId);
  }

  private getCurrentChatCacheKey(): string {
    const ctx = this.ctx;
    if (!ctx) return 'unknown';
    return (
      ctx.adapter.selectors.getPromptIdFromLocation() ??
      ctx.adapter.selectors.getCurrentChatId()
    );
  }

  private getCurrentChatCacheStatus(): CacheStatusSummary {
    const chatKey = this.getCurrentChatCacheKey();
    const entry = this.hydrationCache.peek(chatKey);
    if (!entry || !entry.hasExplicitHydration) {
      return { hasCache: false, cachedTurnCount: 0 };
    }
    const completeCount = entry.turns.filter((t) => t.complete).length;
    return {
      hasCache: completeCount > 0,
      cachedTurnCount: completeCount,
    };
  }

  private getCurrentIndexStatus(): IndexStatusSummary {
    const ctx = this.ctx;
    if (!ctx) {
      return {
        totalTurns: 0,
        indexedCount: 0,
        missingCount: 0,
        isUpdate: false,
        actionLabel: '',
      };
    }
    const liveTurns = ctx.adapter.actions.readRenderedTurns(document);
    if (liveTurns.length === 0) {
      return {
        totalTurns: 0,
        indexedCount: 0,
        missingCount: 0,
        isUpdate: false,
        actionLabel: '',
      };
    }
    const chatKey = this.getCurrentChatCacheKey();
    const cacheEntry = this.hydrationCache.peek(chatKey);
    const coverage = computeIndexCoverage(
      liveTurns.map(toLiveTurnSnapshot),
      cacheEntry,
      Date.now(),
      this.hydrationCache.getTtlMs()
    );
    return {
      totalTurns: coverage.totalTurns,
      indexedCount: coverage.indexedCount,
      missingCount: coverage.missingCount,
      isUpdate: coverage.isUpdate,
      actionLabel: coverage.actionLabel,
    };
  }

  /**
   * Reads live DOM turns and overlays any valid per-chat cached turn data so off-screen turns
   * immediately show real previews and become searchable without scrolling.
   * Also passively caches any newly rendered on-screen turns without auto-scrolling.
   */
  private readTurnsWithCacheOverlay(): TranscriptTurn[] {
    const ctx = this.ctx;
    if (!ctx) return [];
    const liveTurns = ctx.adapter.actions.readRenderedTurns(document);
    if (liveTurns.length === 0) return [];

    const chatKey = this.getCurrentChatCacheKey();
    const nowMs = Date.now();
    const cacheEntry = this.hydrationCache.peek(chatKey, nowMs);
    const plan = planIncrementalHydration(
      liveTurns.map(toLiveTurnSnapshot),
      cacheEntry,
      nowMs,
      this.hydrationCache.getTtlMs()
    );
    this.hydrationCache.observeRenderedTurns(chatKey, plan.mergedTurns, nowMs);
    return plan.mergedTurns;
  }

  /**
   * On-demand incremental search indexer sharing the exact same per-chat in-memory LRU cache
   * as Markdown export. Only scrolls/hydrates missing uncached turns, keeps partial progress
   * on AbortSignal cancellation, and restores the user's scroll position cleanly.
   */
  private async executeIndex(
    onProgress: (progress: IndexProgressInfo) => void,
    signal: AbortSignal
  ): Promise<IndexActionResult> {
    const ctx = this.ctx;
    if (!ctx) return { status: 'error', indexedCount: 0, totalTurns: 0 };

    const chatKey = this.getCurrentChatCacheKey();
    const liveTurns = ctx.adapter.actions.readRenderedTurns(document);
    if (liveTurns.length === 0) {
      return { status: 'empty', indexedCount: 0, totalTurns: 0 };
    }

    const nowMs = Date.now();
    const existingCache = this.hydrationCache.get(chatKey, nowMs);
    const coverage = computeIndexCoverage(
      liveTurns.map(toLiveTurnSnapshot),
      existingCache,
      nowMs,
      this.hydrationCache.getTtlMs()
    );

    if (coverage.missingCount === 0) {
      this.hydrationCache.setFromTurns(chatKey, coverage.plan.mergedTurns, Date.now(), {
        explicit: true,
      });
      return {
        status: 'success',
        indexedCount: liveTurns.length,
        totalTurns: liveTurns.length,
      };
    }

    const baseIndexed = coverage.indexedCount;
    onProgress({ indexed: baseIndexed, totalTurns: liveTurns.length });

    const hydratedSnapshot = await ctx.adapter.actions.hydrateAndReadAllTurns({
      doc: document,
      signal,
      targetIndices: coverage.missingIndices,
      onProgress: (loaded) => {
        onProgress({
          indexed: Math.min(liveTurns.length, baseIndexed + loaded),
          totalTurns: liveTurns.length,
        });
      },
    });

    const finalTurns = mergeHydratedTurns(coverage.plan.mergedTurns, hydratedSnapshot);
    if (finalTurns.some((t) => !t.virtualized)) {
      this.hydrationCache.setFromTurns(chatKey, finalTurns, Date.now(), { explicit: true });
    }

    const indexedCount = finalTurns.filter((t) => !t.virtualized).length;
    if (signal.aborted) {
      return {
        status: 'canceled',
        indexedCount,
        totalTurns: finalTurns.length,
      };
    }

    return {
      status: 'success',
      indexedCount,
      totalTurns: finalTurns.length,
    };
  }

  private async copySingleTurn(turn: TranscriptTurn): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;

    let text = turn.text;
    if (turn.virtualized && !text) {
      ctx.adapter.actions.scrollToTurnIndex(turn.index, document);
      await new Promise<void>((resolve) => ctx.timers.setTimeout(resolve, 140));
      const refreshed = ctx.adapter.actions.readRenderedTurns(document)[turn.index];
      if (refreshed?.text) {
        text = refreshed.text;
      }
    }

    if (!text.trim()) {
      ctx.ui.toast(`Turn #${turn.index + 1} has no text to copy`, { level: 'warn' });
      return;
    }

    const res = await copyTextToClipboard(text);
    ctx.ui.toast(
      res.ok ? `Copied turn #${turn.index + 1}` : 'Clipboard write failed',
      { level: res.ok ? 'info' : 'error', durationMs: 2200 }
    );
  }

  private buildMarkdownForTurns(
    turns: readonly TranscriptTurn[],
    opts: Pick<ExportOptions, 'includeThoughts' | 'includeTimestamps'> & {
      movedCheckpoint?: ExportMovedCheckpoint;
    }
  ): { markdown: string; title: string; exportedAt: Date; sizeStr: string } {
    const ctx = this.ctx!;
    const title = ctx.adapter.selectors.getCurrentChatTitle();
    const model = ctx.adapter.selectors.readModelForMeter('unknown');
    const exportedAt = new Date();
    const markdown = formatChatAsMarkdown(turns, {
      includeThoughts: opts.includeThoughts,
      includeTimestamps: opts.includeTimestamps,
      title,
      model: model !== 'unknown' ? model : undefined,
      exportedAt,
      ...(opts.movedCheckpoint ? { movedCheckpoint: opts.movedCheckpoint } : {}),
    });
    return {
      markdown,
      title,
      exportedAt,
      sizeStr: formatMarkdownByteSize(markdown),
    };
  }

  private async executeExport(
    mode: 'download' | 'copy' | 'rescan',
    opts: TurnExportRequestOptions,
    onProgress: (progress: ExportProgressInfo) => void,
    signal: AbortSignal
  ): Promise<ExportActionResult> {
    const ctx = this.ctx;
    if (!ctx) return { status: 'error', mode };

    const chatKey = this.getCurrentChatCacheKey();
    const forceRescan = mode === 'rescan';
    if (forceRescan) {
      this.hydrationCache.invalidate(chatKey);
    }

    const liveTurns = ctx.adapter.actions.readRenderedTurns(document);
    if (liveTurns.length === 0) {
      ctx.ui.toast('No turns found to export', { level: 'warn' });
      return {
        status: 'empty',
        mode,
        banner: { tone: 'warn', text: 'No turns found to export on this page.' },
      };
    }

    const checkpoint =
      !forceRescan && opts.onlyAfterMoved ? this.getCurrentMovedCheckpoint() : null;
    const sliceStartIndex =
      checkpoint &&
      checkpoint.movedAtTurnCount > 0 &&
      checkpoint.movedAtTurnCount < liveTurns.length
        ? checkpoint.movedAtTurnCount
        : 0;
    const isPartialExport = sliceStartIndex > 0 && checkpoint !== null;

    const nowMs = Date.now();
    const existingCache = forceRescan ? null : this.hydrationCache.get(chatKey, nowMs);
    const liveSnapshots = liveTurns.map(toLiveTurnSnapshot);
    const coverage = computeIndexCoverage(
      liveSnapshots,
      existingCache,
      nowMs,
      this.hydrationCache.getTtlMs()
    );
    const plan = coverage.plan;

    const missingIndices = isPartialExport
      ? coverage.missingIndices.filter((idx) => idx >= sliceStartIndex)
      : coverage.missingIndices;

    let reusedCountForExport = plan.reusedFromCacheCount;
    if (isPartialExport) {
      reusedCountForExport = 0;
      for (let i = sliceStartIndex; i < liveSnapshots.length; i++) {
        if (!plan.mergedTurns[i]?.virtualized && !liveSnapshots[i].isRenderedOnScreen) {
          reusedCountForExport++;
        }
      }
    }

    let finalTurns = plan.mergedTurns;
    let scannedCount = 0;

    if (missingIndices.length > 0) {
      const isIncremental = !forceRescan && reusedCountForExport > 0;
      const pendingTotal = missingIndices.length;

      onProgress({
        hydrated: 0,
        pendingTotal,
        cachedCount: reusedCountForExport,
        totalTurns: isPartialExport ? liveTurns.length - sliceStartIndex : liveTurns.length,
        isIncremental,
      });

      const hydratedSnapshot = await ctx.adapter.actions.hydrateAndReadAllTurns({
        doc: document,
        signal,
        targetIndices: missingIndices,
        onProgress: (loaded, total) => {
          onProgress({
            hydrated: loaded,
            pendingTotal: total > 0 ? total : pendingTotal,
            cachedCount: reusedCountForExport,
            totalTurns: isPartialExport ? liveTurns.length - sliceStartIndex : liveTurns.length,
            isIncremental,
          });
        },
      });

      finalTurns = mergeHydratedTurns(plan.mergedTurns, hydratedSnapshot);

      // Persist whatever complete turns were gathered so progress isn't lost even on cancel
      if (finalTurns.some((t) => !t.virtualized)) {
        this.hydrationCache.setFromTurns(chatKey, finalTurns, Date.now(), {
          explicit: !isPartialExport,
        });
      }

      if (signal.aborted) {
        ctx.ui.toast('Markdown export canceled', { level: 'info', durationMs: 2200 });
        return { status: 'canceled', mode };
      }

      scannedCount = pendingTotal;
    } else {
      // 0ms cache hit (plus any on-screen live DOM refreshes): refresh cache timestamp & live edits
      this.hydrationCache.setFromTurns(chatKey, finalTurns, Date.now(), {
        explicit: !isPartialExport,
      });
    }

    const turnsToExport = isPartialExport ? finalTurns.slice(sliceStartIndex) : finalTurns;
    const totalCount = turnsToExport.length;
    const unhydratedCount = turnsToExport.filter((t) => t.virtualized).length;
    const hydratedCount = Math.max(0, totalCount - unhydratedCount);
    const countText = turnCountLabel(totalCount);

    const partialRangeSuffix = isPartialExport
      ? totalCount === 1
        ? ` (#${sliceStartIndex + 1})`
        : ` (#${sliceStartIndex + 1}–#${sliceStartIndex + totalCount})`
      : '';
    const partialTurnWord = totalCount === 1 ? 'new turn' : 'new turns';

    if (mode === 'rescan') {
      if (unhydratedCount > 0) {
        const partialMsg = `Rescanned ${countText} (${unhydratedWarningDetail(unhydratedCount)})`;
        ctx.ui.toast(partialMsg, {
          level: 'warn',
          durationMs: 3600,
        });
        return {
          status: 'partial',
          mode: 'rescan',
          banner: {
            tone: 'warn',
            text: partialMsg,
          },
        };
      }
      ctx.ui.toast(`Rescanned ${countText} (cache refreshed)`, {
        level: 'info',
        durationMs: 2600,
      });
      return {
        status: 'success',
        mode: 'rescan',
        banner: {
          tone: 'success',
          text: `✓ Rescanned ${countText} · cache refreshed`,
        },
      };
    }

    const movedCheckpointOpt: ExportMovedCheckpoint | undefined =
      isPartialExport && checkpoint
        ? {
            movedAtTurnCount: checkpoint.movedAtTurnCount,
            accountLabel: checkpoint.accountLabel,
          }
        : undefined;

    const readyOpts = {
      includeThoughts: opts.includeThoughts,
      includeTimestamps: opts.includeTimestamps,
      ...(movedCheckpointOpt ? { movedCheckpoint: movedCheckpointOpt } : {}),
    };
    const builtInitial = this.buildMarkdownForTurns(turnsToExport, readyOpts);
    const { markdown, title, exportedAt, sizeStr } = builtInitial;

    if (mode === 'download') {
      const filename = buildExportFilename(title, exportedAt);
      triggerMarkdownDownload(markdown, filename);
      if (unhydratedCount > 0) {
        const partialMsg = isPartialExport
          ? `Downloaded ${totalCount} ${partialTurnWord}${partialRangeSuffix} (${unhydratedWarningDetail(unhydratedCount)})`
          : `Downloaded ${countText} (${unhydratedWarningDetail(unhydratedCount)})`;
        ctx.ui.toast(partialMsg, {
          level: 'warn',
          durationMs: 3800,
        });
        return {
          status: 'partial',
          mode: 'download',
          banner: {
            tone: 'warn',
            text: `${partialMsg} · ${filename} (${sizeStr})`,
          },
        };
      }
      const completeMsg = isPartialExport
        ? `Downloaded ${totalCount} ${partialTurnWord}${partialRangeSuffix} (.md) ✓`
        : `Downloaded ${countText} (.md) ✓`;
      ctx.ui.toast(completeMsg, {
        level: 'info',
        durationMs: 2800,
      });
      return {
        status: 'success',
        mode: 'download',
        banner: {
          tone: 'success',
          text: `${completeMsg} · ${filename} (${sizeStr})`,
        },
      };
    }

    const copyRes = await copyTextToClipboard(markdown);
    if (copyRes.ok) {
      let detailSuffix = '';
      if (scannedCount === 0 && reusedCountForExport > 0) {
        detailSuffix = ' · instant from cache';
      } else if (scannedCount > 0 && reusedCountForExport > 0) {
        detailSuffix = ` · ${scannedCount} new ${scannedCount === 1 ? 'turn' : 'turns'} scanned`;
      }

      if (unhydratedCount > 0) {
        const partialMsg = isPartialExport
          ? `Copied ${totalCount} ${partialTurnWord}${partialRangeSuffix} (${unhydratedWarningDetail(unhydratedCount)})`
          : `Copied ${countText} (${unhydratedWarningDetail(unhydratedCount)})`;
        ctx.ui.toast(partialMsg, {
          level: 'warn',
          durationMs: 3800,
        });
        return {
          status: 'partial',
          mode: 'copy',
          banner: {
            tone: 'warn',
            text: `${partialMsg} · ${sizeStr}${detailSuffix}`,
          },
        };
      }

      const completeMsg = isPartialExport
        ? `Copied ${totalCount} ${partialTurnWord}${partialRangeSuffix} ✓`
        : `Copied all ${countText} ✓`;
      ctx.ui.toast(completeMsg, {
        level: 'info',
        durationMs: 2800,
      });
      return {
        status: 'success',
        mode: 'copy',
        banner: {
          tone: 'success',
          text: `${completeMsg} (${sizeStr}${detailSuffix})`,
        },
      };
    }

    // Clipboard write failed (e.g. NotAllowedError because user activation expired or tab was unfocused
    // during async scroll-hydration). Keep ready Markdown & hydrated cache intact and expose a 1-click
    // synchronous recovery button so copying succeeds immediately with zero re-scrolling.
    const blockedBannerText =
      unhydratedCount > 0
        ? `Hydrated ${hydratedCount}/${totalCount} turns (${unhydratedWarningDetail(unhydratedCount)}) — browser blocked auto-copy`
        : isPartialExport
          ? `Hydrated ${totalCount} ${partialTurnWord}${partialRangeSuffix} — browser blocked auto-copy after scrolling`
          : `Hydrated all ${countText} — browser blocked auto-copy after scrolling`;

    ctx.ui.toast(`Hydration finished — click "${RECOVERY_COPY_BUTTON_LABEL}"`, {
      level: 'warn',
      durationMs: 5000,
    });

    const cachedTurnsSnapshot = turnsToExport;
    const readyMarkdown = markdown;
    const readySizeStr = sizeStr;
    return {
      status: 'clipboard-blocked',
      mode: 'copy',
      banner: {
        tone: 'warn',
        text: blockedBannerText,
        action: {
          label: RECOVERY_COPY_BUTTON_LABEL,
          onClick: async () => {
            const currentOpts = {
              includeThoughts: this.settings.includeThoughts,
              includeTimestamps: this.settings.includeTimestamps,
              ...(movedCheckpointOpt ? { movedCheckpoint: movedCheckpointOpt } : {}),
            };
            const optsUnchanged =
              currentOpts.includeThoughts === readyOpts.includeThoughts &&
              currentOpts.includeTimestamps === readyOpts.includeTimestamps;
            const built = optsUnchanged
              ? { markdown: readyMarkdown, sizeStr: readySizeStr }
              : this.buildMarkdownForTurns(cachedTurnsSnapshot, currentOpts);
            const retryRes = await copyTextToClipboard(built.markdown);
            if (retryRes.ok) {
              if (unhydratedCount > 0) {
                const partialMsg = isPartialExport
                  ? `Copied ${totalCount} ${partialTurnWord}${partialRangeSuffix} (${unhydratedWarningDetail(unhydratedCount)})`
                  : `Copied ${countText} (${unhydratedWarningDetail(unhydratedCount)})`;
                ctx.ui.toast(partialMsg, {
                  level: 'warn',
                  durationMs: 3800,
                });
                return {
                  status: 'partial',
                  mode: 'copy',
                  banner: {
                    tone: 'warn',
                    text: `${partialMsg} · ${built.sizeStr} · instant from cache`,
                  },
                };
              }
              const completeMsg = isPartialExport
                ? `Copied ${totalCount} ${partialTurnWord}${partialRangeSuffix} ✓`
                : `Copied all ${countText} ✓`;
              ctx.ui.toast(completeMsg, {
                level: 'info',
                durationMs: 2800,
              });
              return {
                status: 'success',
                mode: 'copy',
                banner: {
                  tone: 'success',
                  text: `${completeMsg} (${built.sizeStr} · instant from cache)`,
                },
              };
            }
            ctx.ui.toast('Could not copy Markdown to clipboard', {
              level: 'error',
              durationMs: 3000,
            });
            return {
              status: 'error',
              mode: 'copy',
              banner: {
                tone: 'error',
                text: 'Could not copy Markdown to clipboard. Try downloading .md instead.',
              },
            };
          },
        },
      },
    };
  }
}

const controller = new TurnNavigatorController();

export const plugin: PowerpackPlugin<TurnNavigatorSettings> = {
  id: 'turn-navigator',
  name: 'Turn Navigator & Export',
  description:
    'Search and jump across long chats (Alt+J) and export full conversations as clean Markdown (.md), including virtualized off-screen turns.',
  icon: '🧭',
  order: 42,
  dataPortability: 'portable',
  defaultEnabled: true,
  defaultSettings: { ...DEFAULT_SETTINGS },
  settingsSchema: [
    {
      type: 'boolean',
      key: 'includeThoughts',
      label: 'Include model thoughts in exports',
      description: 'Wraps model thinking blocks in collapsible <details> sections when exporting.',
    },
    {
      type: 'boolean',
      key: 'includeTimestamps',
      label: 'Include turn timestamps in exports',
      description: 'Appends turn timestamps to headings when available in the conversation.',
    },
    {
      type: 'action',
      key: 'openNavigator',
      label: 'Search and jump between turns (Alt+J)',
      buttonLabel: 'Open Turn Navigator',
      variant: 'primary',
      onClick: (ctx) => {
        ctx.ui.closeSettingsDrawer();
        controller.openDialog(false);
      },
    },
    {
      type: 'action',
      key: 'openExport',
      label: 'Download or copy full chat as Markdown (.md)',
      buttonLabel: 'Export .md',
      onClick: (ctx) => {
        ctx.ui.closeSettingsDrawer();
        controller.openDialog(true);
      },
    },
  ],
  init: (ctx) => controller.init(ctx),
  dispose: () => controller.dispose(),
  onSettingsChange: (next) => controller.onSettingsChange(next),
};
