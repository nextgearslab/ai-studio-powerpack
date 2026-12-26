import type { TranscriptTurn } from '../../adapters/aistudio/types';
import type { PluginContext, PowerpackPlugin } from '../../core/types';
import { buildExportFilename, formatChatAsMarkdown, type ExportOptions } from './exporter';
import { TURN_NAVIGATOR_CSS, TurnNavigatorDialog } from './ui';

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

function isAltJEvent(e: KeyboardEvent): boolean {
  if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return false;
  return e.key.toLowerCase() === 'j' || e.code === 'KeyJ';
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall back to execCommand copy below
    }
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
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

class TurnNavigatorController {
  private ctx: PluginContext<TurnNavigatorSettings> | null = null;
  private settings: TurnNavigatorSettings = { ...DEFAULT_SETTINGS };
  private dialog: TurnNavigatorDialog | null = null;

  async init(ctx: PluginContext<TurnNavigatorSettings>): Promise<void> {
    this.ctx = ctx;
    this.settings = await ctx.storage.getSettings();

    ctx.ui.addStyleSheet(STYLE_ID, TURN_NAVIGATOR_CSS);

    this.dialog = new TurnNavigatorDialog({
      readTurns: () => ctx.adapter.actions.readRenderedTurns(document),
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
        await this.executeExport(mode, opts, onProgress, signal);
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
        e.preventDefault();
        e.stopPropagation();
        this.toggleDialog();
      },
      true
    );

    ctx.bus.on('route:change', () => {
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

    const copied = await copyTextToClipboard(text);
    ctx.ui.toast(
      copied ? `Copied turn #${turn.index + 1}` : 'Clipboard write failed',
      { level: copied ? 'info' : 'error', durationMs: 2200 }
    );
  }

  private async executeExport(
    mode: 'download' | 'copy',
    opts: Pick<ExportOptions, 'includeThoughts' | 'includeTimestamps'>,
    onProgress: (loaded: number, total: number) => void,
    signal: AbortSignal
  ): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;

    const turns = await ctx.adapter.actions.hydrateAndReadAllTurns({
      onProgress,
      signal,
      doc: document,
    });

    if (signal.aborted) {
      ctx.ui.toast('Markdown export canceled', { level: 'info', durationMs: 2200 });
      return;
    }

    if (turns.length === 0) {
      ctx.ui.toast('No turns found to export', { level: 'warn' });
      return;
    }

    const title = ctx.adapter.selectors.getCurrentChatTitle();
    const model = ctx.adapter.selectors.readModelForMeter('unknown');
    const now = new Date();
    const markdown = formatChatAsMarkdown(turns, {
      includeThoughts: opts.includeThoughts,
      includeTimestamps: opts.includeTimestamps,
      title,
      model: model !== 'unknown' ? model : undefined,
      exportedAt: now,
    });

    if (mode === 'download') {
      const filename = buildExportFilename(title, now);
      triggerMarkdownDownload(markdown, filename);
      ctx.ui.toast(`Downloaded ${filename} (${turns.length} turns)`, {
        level: 'info',
        durationMs: 2800,
      });
      return;
    }

    const copied = await copyTextToClipboard(markdown);
    ctx.ui.toast(
      copied
        ? `Copied Markdown (${turns.length} ${turns.length === 1 ? 'turn' : 'turns'})`
        : 'Could not copy Markdown to clipboard',
      { level: copied ? 'info' : 'error', durationMs: 2600 }
    );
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
