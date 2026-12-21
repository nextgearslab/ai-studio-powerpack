import type { PluginContext, PowerpackPlugin } from '../../core/types';
import { clearChildren, h } from '../../core/ui/dom';
import {
  DEFAULT_HANDOFF_SETTINGS,
  DRAFT_GUARD_SETTLE_MS,
  PENDING_HANDOFF_KEY,
  appendHandoffHistory,
  consumePendingHandoff,
  isPendingHandoffValid,
  loadHandoffHistory,
  validateHandoffBrief,
  type HandoffHistoryEntry,
  type HandoffWorkflowSettings,
  type PendingHandoff,
} from './state';
import { HANDOFF_WORKFLOW_CSS } from './styles';
import { buildHandoffPrompt, type HandoffTemplateId } from './templates';

const DIALOG_ID = 'modal';
const PROGRESS_PANEL_ID = 'progress';
const STYLE_ID = 'styles';
const QUICK_ACTION_ID = 'continue-new-chat';

const STEP_LABELS: Record<number, string> = {
  1: 'Sending handoff prompt…',
  2: 'Waiting for AI Studio response…',
  3: 'Extracting & saving brief…',
  4: 'Navigating to new chat…',
  5: 'Injecting handoff into new chat…',
};

const TEMPLATE_OPTIONS: Array<{ id: HandoffTemplateId; label: string }> = [
  { id: 'universal', label: 'Universal' },
  { id: 'coding', label: 'Coding / Repo' },
  { id: 'custom', label: 'Custom' },
];

async function copyTextBestEffort(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  return false;
}

function formatHistoryTime(ts: number): string {
  const ageSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (ageSec < 60) return `${ageSec}s ago`;
  const ageMin = Math.round(ageSec / 60);
  if (ageMin < 60) return `${ageMin}m ago`;
  const ageHr = Math.round(ageMin / 60);
  if (ageHr < 24) return `${ageHr}h ago`;
  return new Date(ts).toLocaleDateString();
}

function abortableDelay(
  ctx: PluginContext<HandoffWorkflowSettings>,
  ms: number,
  signal: AbortSignal
): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const onAbort = () => {
      ctx.timers.clearTimeout(timerId);
      resolve(false);
    };
    const timerId = ctx.timers.setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(!signal.aborted);
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

class HandoffWorkflowController {
  private ctx: PluginContext<HandoffWorkflowSettings> | null = null;
  private settings: HandoffWorkflowSettings = { ...DEFAULT_HANDOFF_SETTINGS };
  private dialogEl: HTMLDialogElement | null = null;
  private historyListEl: HTMLDivElement | null = null;
  private customHintEl: HTMLDivElement | null = null;
  private noteEl: HTMLTextAreaElement | null = null;
  private autoSendEl: HTMLInputElement | null = null;
  private segButtons = new Map<HandoffTemplateId, HTMLButtonElement>();
  private selectedTemplate: HandoffTemplateId = 'universal';

  private activeAbort: AbortController | null = null;
  private consumeAbort: AbortController | null = null;
  private progressTimerId = -1;
  private progressStartMs = 0;
  private progressTitleEl: HTMLSpanElement | null = null;
  private progressStepEl: HTMLDivElement | null = null;
  private progressElapsedEl: HTMLSpanElement | null = null;
  private progressCopyBtn: HTMLButtonElement | null = null;
  private progressCancelBtn: HTMLButtonElement | null = null;
  private progressBars: HTMLDivElement[] = [];
  private lastExtractedBrief = '';

  private rpcCaptureActive = false;
  private rpcCapturedRawText = '';
  private isConsumingPending = false;

  async init(ctx: PluginContext<HandoffWorkflowSettings>): Promise<void> {
    this.ctx = ctx;
    this.settings = await ctx.storage.getSettings();
    this.selectedTemplate = this.settings.defaultTemplate;
    this.rpcCaptureActive = false;
    this.rpcCapturedRawText = '';
    this.isConsumingPending = false;
    this.consumeAbort = ctx.timers.createAbortController();

    ctx.ui.addStyleSheet(STYLE_ID, HANDOFF_WORKFLOW_CSS);
    ctx.ui.registerQuickAction({
      id: QUICK_ACTION_ID,
      label: 'Continue in New Chat',
      icon: '↪',
      onClick: () => {
        void this.openDialog();
      },
    });

    // Capture raw response payload whenever the network hook emits a completed generation
    ctx.bus.on('net:rpc-complete', (ev) => {
      if (!this.rpcCaptureActive || ev.kind !== 'generate') return;
      if (ev.resText && ev.resText.length > 0) {
        const extracted = ctx.adapter.selectors.extractMarkdownFromRpcPayload(ev.resText);
        if (extracted) {
          this.rpcCapturedRawText = extracted;
        }
      }
    });

    // Step 5 trigger on SPA route changes (handles /prompts/new_chat and ?model= updates)
    ctx.bus.on('route:change', (ev) => {
      if (ctx.adapter.selectors.isNewChatPath(ev.pathname)) {
        void this.tryConsumePendingHandoff();
      }
    });

    // Keep history list fresh if open across tabs
    ctx.storage.onDataChange<HandoffHistoryEntry[]>('history', () => {
      if (this.dialogEl?.open) {
        void this.renderHistoryList();
      }
    });

    // Step 5 trigger on initial load / hard redirect (e.g. config-save ?model= redirect)
    if (ctx.adapter.selectors.isNewChatPath()) {
      void this.tryConsumePendingHandoff();
    }
  }

  onSettingsChange(next: HandoffWorkflowSettings): void {
    this.settings = next;
    if (this.customHintEl && this.selectedTemplate === 'custom') {
      this.syncTemplateHint();
    }
  }

  dispose(): void {
    this.cancelWorkflow(false);
    this.consumeAbort?.abort();
    this.consumeAbort = null;
    this.stopProgressTimer();

    if (this.ctx) {
      this.ctx.ui.unmountFloatingPanel(PROGRESS_PANEL_ID);
      this.ctx.ui.unmountDialog(DIALOG_ID);
      this.ctx.ui.unregisterQuickAction(QUICK_ACTION_ID);
      this.ctx.ui.removeStyleSheet(STYLE_ID);
    }

    this.dialogEl = null;
    this.historyListEl = null;
    this.customHintEl = null;
    this.noteEl = null;
    this.autoSendEl = null;
    this.segButtons.clear();
    this.progressTitleEl = null;
    this.progressStepEl = null;
    this.progressElapsedEl = null;
    this.progressCopyBtn = null;
    this.progressCancelBtn = null;
    this.progressBars = [];
    this.rpcCaptureActive = false;
    this.rpcCapturedRawText = '';
    this.isConsumingPending = false;
    this.ctx = null;
  }

  async openDialog(): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;

    this.settings = await ctx.storage.getSettings();
    this.ensureDialog();
    if (!this.dialogEl) return;

    this.setSelectedTemplate(this.settings.defaultTemplate);
    if (this.noteEl) this.noteEl.value = '';
    if (this.autoSendEl) {
      this.autoSendEl.checked = Boolean(this.settings.autoSend);
      this.autoSendEl.setAttribute('aria-checked', String(Boolean(this.settings.autoSend)));
    }
    await this.renderHistoryList();

    if (!this.dialogEl.open) {
      this.dialogEl.showModal();
    }
  }

  closeDialog(): void {
    if (this.dialogEl?.open) {
      this.dialogEl.close();
    }
  }

  private ensureDialog(): void {
    const ctx = this.ctx;
    if (!ctx || this.dialogEl) return;

    const titleId = 'aispp-handoff-dialog-title';
    const closeBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-icon-btn',
        'aria-label': 'Close handoff dialog',
        onClick: () => this.closeDialog(),
      },
      '✕'
    );

    const header = h(
      'div',
      { className: 'aispp-handoff-head' },
      h(
        'h2',
        { id: titleId, className: 'aispp-handoff-title' },
        h('span', { 'aria-hidden': 'true' }, '↪'),
        h('span', {}, 'Continue in New Chat')
      ),
      closeBtn
    );

    this.segButtons.clear();
    const segGroup = h(
      'div',
      { className: 'aispp-handoff-seg', role: 'radiogroup', 'aria-label': 'Handoff template' },
      TEMPLATE_OPTIONS.map((opt) => {
        const btn = h(
          'button',
          {
            type: 'button',
            role: 'radio',
            className: 'aispp-handoff-seg-btn',
            'aria-checked': String(opt.id === this.selectedTemplate),
            onClick: () => this.setSelectedTemplate(opt.id),
          },
          opt.label
        );
        this.segButtons.set(opt.id, btn);
        return btn;
      })
    );

    this.customHintEl = h('div', { className: 'aispp-handoff-hint' });

    const noteId = 'aispp-handoff-custom-note';
    this.noteEl = h('textarea', {
      id: noteId,
      className: 'aispp-handoff-note',
      rows: 3,
      placeholder: 'Optional: extra focus, constraints, or details to emphasize…',
    });

    const autoSendId = 'aispp-handoff-auto-send';
    this.autoSendEl = h('input', {
      id: autoSendId,
      type: 'checkbox',
      role: 'switch',
      className: 'aispp-switch',
      checked: Boolean(this.settings.autoSend),
      'aria-checked': String(Boolean(this.settings.autoSend)),
      onChange: (e: Event) => {
        const checked = (e.target as HTMLInputElement).checked;
        this.autoSendEl?.setAttribute('aria-checked', String(checked));
      },
    });

    this.historyListEl = h('div', { className: 'aispp-handoff-history-list' });

    const body = h(
      'div',
      { className: 'aispp-handoff-body' },
      h(
        'div',
        {},
        h('span', { className: 'aispp-handoff-label' }, 'Template'),
        segGroup,
        this.customHintEl
      ),
      h(
        'div',
        {},
        h('label', { className: 'aispp-handoff-label', for: noteId }, 'Custom Note (optional)'),
        this.noteEl,
        h(
          'div',
          { className: 'aispp-handoff-hint' },
          'Leave empty to send the template as-is, or add an Additional Focus / Instructions section.'
        )
      ),
      h(
        'div',
        { className: 'aispp-handoff-toggle-row' },
        h(
          'div',
          { className: 'aispp-handoff-toggle-copy' },
          h('label', { className: 'aispp-handoff-toggle-title', for: autoSendId }, 'Auto-send in new chat'),
          h(
            'div',
            { className: 'aispp-handoff-hint' },
            'Off by default (paste only so you can review before sending).'
          )
        ),
        this.autoSendEl
      ),
      h(
        'div',
        { className: 'aispp-handoff-history' },
        h(
          'div',
          { className: 'aispp-handoff-history-head' },
          h('span', {}, 'Recent Handoffs (Last 5)'),
          h(
            'button',
            {
              type: 'button',
              className: 'aispp-btn aispp-btn-sm',
              onClick: () => {
                this.closeDialog();
                ctx.ui.openSettingsDrawer(ctx.pluginId);
              },
            },
            'Settings'
          )
        ),
        this.historyListEl
      )
    );

    const cancelBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-btn',
        onClick: () => this.closeDialog(),
      },
      'Cancel'
    );

    const submitBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-btn aispp-btn-primary',
        autofocus: true,
        onClick: () => {
          const templateId = this.selectedTemplate;
          const customNote = this.noteEl?.value ?? '';
          const autoSend = Boolean(this.autoSendEl?.checked);
          this.closeDialog();
          void this.runWorkflow({ templateId, customNote, autoSend });
        },
      },
      'Continue in New Chat'
    );

    const footer = h('div', { className: 'aispp-handoff-foot' }, cancelBtn, submitBtn);

    const dialog = h(
      'dialog',
      {
        className: 'aispp-dialog aispp-handoff-dialog',
        'aria-labelledby': titleId,
        closedby: 'any',
      },
      header,
      body,
      footer
    );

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
        if (pressedOutside && isOutside(e)) dialog.close();
      });
    }

    this.dialogEl = dialog;
    ctx.ui.mountDialog(DIALOG_ID, dialog);
  }

  private setSelectedTemplate(id: HandoffTemplateId): void {
    this.selectedTemplate = id;
    for (const [optId, btn] of this.segButtons.entries()) {
      const active = optId === id;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-checked', String(active));
    }
    this.syncTemplateHint();
  }

  private syncTemplateHint(): void {
    if (!this.customHintEl) return;
    if (this.selectedTemplate === 'universal') {
      this.customHintEl.textContent =
        'Dense 7-section brief inside a single fenced markdown block.';
    } else if (this.selectedTemplate === 'coding') {
      this.customHintEl.textContent =
        'Emphasizes repo paths, architecture invariants, commands, tests, and git status.';
    } else {
      const hasCustom = this.settings.customTemplate.trim().length > 0;
      this.customHintEl.textContent = hasCustom
        ? 'Uses your Custom Template from Settings.'
        : 'No custom template set yet — falls back to Universal until edited in Settings.';
    }
  }

  private async renderHistoryList(): Promise<void> {
    if (!this.ctx || !this.historyListEl) return;
    const history = await loadHandoffHistory(this.ctx.storage);
    clearChildren(this.historyListEl);

    if (history.length === 0) {
      this.historyListEl.appendChild(
        h('div', { className: 'aispp-handoff-empty' }, 'No saved handoffs yet.')
      );
      return;
    }

    for (const entry of history) {
      const item = h(
        'div',
        { className: 'aispp-handoff-history-item' },
        h(
          'div',
          { className: 'aispp-handoff-history-meta' },
          h('div', { className: 'aispp-handoff-history-title', title: entry.sourceTitle }, entry.sourceTitle),
          h(
            'div',
            { className: 'aispp-handoff-history-sub' },
            `${entry.templateId} • ${entry.text.length} chars • ${formatHistoryTime(entry.createdAt)}`
          )
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'aispp-btn aispp-btn-sm',
            onClick: async () => {
              const ok = await copyTextBestEffort(entry.text);
              this.ctx?.ui.toast(
                ok ? 'Copied handoff brief to clipboard' : 'Clipboard copy unavailable',
                { level: ok ? 'info' : 'warn', durationMs: 2200 }
              );
            },
          },
          'Copy'
        )
      );
      this.historyListEl.appendChild(item);
    }
  }

  private showProgressPanel(step: number, message?: string): void {
    const ctx = this.ctx;
    if (!ctx) return;

    if (!this.progressStepEl) {
      this.progressStartMs = Date.now();
      this.progressTitleEl = h('span', {}, '↪ Handoff in progress');
      this.progressElapsedEl = h('span', { className: 'aispp-handoff-progress-elapsed' }, '0s');
      this.progressBars = [1, 2, 3, 4, 5].map(() =>
        h('div', { className: 'aispp-handoff-step-bar' })
      );
      this.progressStepEl = h('div', { className: 'aispp-handoff-progress-msg' });
      this.progressCopyBtn = h(
        'button',
        {
          type: 'button',
          className: 'aispp-btn aispp-btn-sm',
          hidden: true,
          onClick: async () => {
            const ok = await copyTextBestEffort(this.lastExtractedBrief);
            ctx.ui.toast(
              ok ? 'Copied handoff brief' : 'Clipboard copy unavailable',
              { level: ok ? 'info' : 'warn', durationMs: 2200 }
            );
          },
        },
        'Copy Brief'
      );

      this.progressCancelBtn = h(
        'button',
        {
          type: 'button',
          className: 'aispp-btn aispp-btn-sm aispp-btn-danger',
          onClick: () => this.cancelWorkflow(true),
        },
        'Cancel'
      );

      const panel = h(
        'div',
        { className: 'aispp-handoff-progress', role: 'status', 'aria-live': 'polite' },
        h(
          'div',
          { className: 'aispp-handoff-progress-head' },
          this.progressTitleEl,
          this.progressElapsedEl
        ),
        h('div', { className: 'aispp-handoff-steps' }, this.progressBars),
        this.progressStepEl,
        h(
          'div',
          { className: 'aispp-handoff-progress-actions' },
          this.progressCopyBtn,
          this.progressCancelBtn
        )
      );

      ctx.ui.mountFloatingPanel(PROGRESS_PANEL_ID, panel);
      this.stopProgressTimer();
      this.progressTimerId = ctx.timers.setInterval(() => {
        if (this.progressElapsedEl) {
          const sec = Math.max(0, Math.floor((Date.now() - this.progressStartMs) / 1000));
          this.progressElapsedEl.textContent = `${sec}s`;
        }
      }, 1000);
    }

    if (this.progressTitleEl) {
      this.progressTitleEl.textContent = '↪ Handoff in progress';
    }
    if (this.progressCancelBtn) {
      this.progressCancelBtn.textContent = 'Cancel';
      this.progressCancelBtn.className = 'aispp-btn aispp-btn-sm aispp-btn-danger';
    }
    this.progressBars.forEach((bar, idx) => {
      const n = idx + 1;
      bar.classList.toggle('is-done', n < step);
      bar.classList.toggle('is-active', n === step);
    });
    if (this.progressStepEl) {
      this.progressStepEl.textContent = `${step}/5 • ${message ?? STEP_LABELS[step] ?? ''}`;
    }
    if (this.progressCopyBtn) {
      this.progressCopyBtn.hidden = !this.lastExtractedBrief;
    }
  }

  private showProgressError(message: string): void {
    this.showProgressPanel(3, message);
    this.stopProgressTimer();
    if (this.progressTitleEl) {
      this.progressTitleEl.textContent = '⚠ Extraction failed';
    }
    if (this.progressStepEl) {
      this.progressStepEl.textContent = message;
    }
    if (this.progressCancelBtn) {
      this.progressCancelBtn.textContent = 'Dismiss';
      this.progressCancelBtn.className = 'aispp-btn aispp-btn-sm';
    }
  }

  private hideProgressPanel(): void {
    this.stopProgressTimer();
    this.ctx?.ui.unmountFloatingPanel(PROGRESS_PANEL_ID);
    this.progressTitleEl = null;
    this.progressStepEl = null;
    this.progressElapsedEl = null;
    this.progressCopyBtn = null;
    this.progressCancelBtn = null;
    this.progressBars = [];
  }

  private stopProgressTimer(): void {
    if (this.ctx && this.progressTimerId !== -1) {
      this.ctx.timers.clearInterval(this.progressTimerId);
      this.progressTimerId = -1;
    }
  }

  private cancelWorkflow(showToast: boolean): void {
    const hadActive = Boolean(this.activeAbort && !this.activeAbort.signal.aborted);
    this.activeAbort?.abort();
    this.activeAbort = null;
    this.rpcCaptureActive = false;
    this.hideProgressPanel();
    if (showToast && hadActive && this.ctx) {
      this.ctx.ui.toast('Handoff cancelled', { level: 'info', durationMs: 2400 });
    }
  }

  private async runWorkflow(opts: {
    templateId: HandoffTemplateId;
    customNote: string;
    autoSend: boolean;
  }): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;

    this.cancelWorkflow(false);
    const ac = ctx.timers.createAbortController();
    this.activeAbort = ac;
    const signal = ac.signal;
    this.lastExtractedBrief = '';
    let keepErrorPanelVisible = false;

    const sourceTitle = ctx.adapter.selectors.getCurrentChatTitle();
    const timeoutMs = Math.max(15, Number(this.settings.timeoutSeconds) || 180) * 1000;
    const promptText = buildHandoffPrompt({
      templateId: opts.templateId,
      customTemplate: this.settings.customTemplate,
      customNote: opts.customNote,
    });

    try {
      // Step 1: Send handoff prompt
      this.showProgressPanel(1);
      this.rpcCapturedRawText = '';
      this.rpcCaptureActive = true;

      const wrote = await ctx.adapter.actions.setPromptText(promptText);
      if (signal.aborted) return;
      if (!wrote) {
        ctx.ui.toast('Could not locate prompt input box for handoff.', { level: 'error' });
        return;
      }

      const submitted = await ctx.adapter.actions.submitPrompt({ signal });
      if (signal.aborted) return;
      if (!submitted) {
        ctx.ui.toast('Could not submit handoff prompt.', { level: 'error' });
        return;
      }

      // Step 2: Wait for stream completion
      this.showProgressPanel(2);
      const streamRes = await ctx.adapter.actions.waitForStreamComplete({
        timeoutMs,
        signal,
      });
      if (signal.aborted) return;
      if (!streamRes.completed) {
        ctx.ui.toast(
          'Handoff generation timed out before completing. Stayed in this chat.',
          { level: 'warn', durationMs: 4500 }
        );
        return;
      }

      // Step 3: Extract clean handoff brief, sanity-check, best-effort copy, save to last-5 history
      this.showProgressPanel(3);
      // Give an in-flight net:rpc-complete event a brief window to arrive after DOM settles
      const rpcWaitStart = Date.now();
      while (!this.rpcCapturedRawText && Date.now() - rpcWaitStart < 600) {
        const okDelay = await abortableDelay(ctx, 100, signal);
        if (!okDelay || signal.aborted) return;
      }

      const brief = ctx.adapter.actions.getLastResponseMarkdown({
        preferredRawMarkdown: this.rpcCapturedRawText,
      });
      this.rpcCaptureActive = false;

      const check = validateHandoffBrief(brief);
      if (!check.ok) {
        const turns = ctx.adapter.actions.getModelTurns();
        const lastTurn = turns.length > 0 ? turns[turns.length - 1] : null;
        const hasNativeCopy = ctx.adapter.selectors.hasCodeBlockCopyButton(lastTurn);
        ctx.logger.warn('Handoff extraction failed sanity guard:', {
          reason: check.reason,
          length: brief.trim().length,
          hasNativeCopy,
          usedRpc: Boolean(this.rpcCapturedRawText),
        });
        keepErrorPanelVisible = true;
        this.showProgressError(
          hasNativeCopy
            ? 'Could not extract handoff brief — please click Copy on the Markdown block and paste it manually.'
            : 'Could not extract handoff brief — please copy it manually.'
        );
        ctx.ui.toast('Could not extract handoff brief — please copy it manually', {
          level: 'error',
          durationMs: 6000,
        });
        return;
      }

      this.lastExtractedBrief = brief;
      const copied = await copyTextBestEffort(brief);
      const historyEntry: HandoffHistoryEntry = {
        id: `hf_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        text: brief,
        createdAt: Date.now(),
        sourceTitle,
        templateId: opts.templateId,
      };
      await appendHandoffHistory(ctx.storage, historyEntry);
      if (signal.aborted) return;

      this.showProgressPanel(
        4,
        copied
          ? 'Brief copied & saved — opening new chat…'
          : 'Brief saved — opening new chat…'
      );

      // Step 4: Persist pendingHandoff with 2-minute TTL, then navigate to new chat
      const pending: PendingHandoff = {
        text: brief,
        autoSend: opts.autoSend,
        createdAt: Date.now(),
        sourceTitle,
      };
      await ctx.storage.setData(PENDING_HANDOFF_KEY, pending);
      if (signal.aborted) return;

      const navOk = await ctx.adapter.actions.navigateToNewChat({ signal });
      if (signal.aborted) return;
      if (!navOk) {
        ctx.ui.toast(
          'Brief saved to Recent Handoffs, but navigation to new chat timed out.',
          { level: 'warn', durationMs: 4500 }
        );
        return;
      }

      // Step 5: If navigation stayed in SPA, inject directly (consume-once prevents races)
      this.showProgressPanel(5);
      await this.tryConsumePendingHandoff();
    } catch (err) {
      if (!signal.aborted) {
        ctx.logger.error('Handoff workflow error:', err);
        ctx.ui.toast(
          `Handoff failed: ${err instanceof Error ? err.message : String(err)}`,
          { level: 'error', durationMs: 4500 }
        );
      }
    } finally {
      this.rpcCaptureActive = false;
      if (this.activeAbort === ac) {
        this.activeAbort = null;
        if (!keepErrorPanelVisible) {
          this.hideProgressPanel();
        }
      }
    }
  }

  private async tryConsumePendingHandoff(): Promise<void> {
    const ctx = this.ctx;
    if (!ctx || this.isConsumingPending) return;
    if (!ctx.adapter.selectors.isNewChatPath()) return;

    const signal = this.consumeAbort?.signal;
    if (!signal || signal.aborted) return;

    const peek = await ctx.storage.getData<PendingHandoff | null>(PENDING_HANDOFF_KEY, null);
    if (!peek) return;
    if (!isPendingHandoffValid(peek)) {
      await ctx.storage.setData(PENDING_HANDOFF_KEY, null);
      return;
    }

    this.isConsumingPending = true;
    try {
      const ta = await ctx.adapter.actions.waitForPromptTextarea(10_000, signal);
      if (!ta || signal.aborted || !ctx.adapter.selectors.isNewChatPath()) return;

      // Wait past config-save redirect & draft-guard's initial restore/re-verify window
      // BEFORE consuming pendingHandoff so a redirect cannot drop the handoff.
      const settled = await abortableDelay(ctx, DRAFT_GUARD_SETTLE_MS, signal);
      if (!settled || signal.aborted || !ctx.adapter.selectors.isNewChatPath()) return;

      const pending = await consumePendingHandoff(ctx.storage);
      if (!pending || signal.aborted) return;

      const freshTa =
        ctx.adapter.selectors.findPromptTextarea() ??
        (await ctx.adapter.actions.waitForPromptTextarea(3000, signal));
      if (!freshTa || signal.aborted) return;

      const injected = await ctx.adapter.actions.setPromptText(pending.text, {
        el: freshTa,
        focus: true,
      });
      if (!injected) {
        ctx.ui.toast('Could not inject handoff brief — copy it from Recent Handoffs.', {
          level: 'warn',
          durationMs: 4500,
        });
        return;
      }

      if (pending.autoSend) {
        const sent = await ctx.adapter.actions.submitPrompt({ signal });
        ctx.ui.toast(
          sent
            ? 'Handoff brief pasted & sent in new chat'
            : 'Handoff brief pasted — press Run to send',
          { level: sent ? 'info' : 'warn', durationMs: 3200 }
        );
      } else {
        ctx.ui.toast('Handoff brief pasted into new chat (ready to review & send)', {
          level: 'info',
          durationMs: 3500,
        });
      }
    } finally {
      this.isConsumingPending = false;
    }
  }
}

const controller = new HandoffWorkflowController();

export const plugin: PowerpackPlugin<HandoffWorkflowSettings> = {
  id: 'handoff-workflow',
  name: 'Handoff Workflow',
  description:
    'Generates a dense continuation brief and transfers it into a new chat via the Powerpack quick-actions menu.',
  icon: '↪',
  order: 45,
  defaultEnabled: true,
  defaultSettings: { ...DEFAULT_HANDOFF_SETTINGS },
  settingsSchema: [
    {
      type: 'select',
      key: 'defaultTemplate',
      label: 'Default handoff template',
      description: 'Pre-selected template when opening Continue in New Chat.',
      options: [
        { value: 'universal', label: 'Universal' },
        { value: 'coding', label: 'Coding / Repo' },
        { value: 'custom', label: 'Custom' },
      ],
    },
    {
      type: 'boolean',
      key: 'autoSend',
      label: 'Auto-send in new chat',
      description: 'Default state of Auto-send toggle (off = paste only).',
    },
    {
      type: 'number',
      key: 'timeoutSeconds',
      label: 'Stream timeout (seconds)',
      description: 'Max wait time for the handoff brief generation.',
      min: 30,
      max: 600,
      step: 15,
    },
    {
      type: 'string',
      key: 'customTemplate',
      label: 'Custom template',
      description: 'Used when selecting Custom in the handoff dialog (empty falls back to Universal).',
      placeholder: 'Enter your custom handoff prompt template…',
      multiline: true,
      rows: 6,
    },
    {
      type: 'info',
      key: 'historyCount',
      label: 'Saved handoffs',
      getValue: async (ctx) => {
        const list = await loadHandoffHistory(ctx.storage);
        return `${list.length} saved (max 5)`;
      },
    },
    {
      type: 'action',
      key: 'copyLatestHandoff',
      label: 'Re-copy most recent handoff brief',
      buttonLabel: 'Copy Last Brief',
      variant: 'default',
      onClick: async (ctx) => {
        const list = await loadHandoffHistory(ctx.storage);
        if (list.length === 0) {
          ctx.ui.toast('No saved handoffs yet', { level: 'warn', durationMs: 2200 });
          return;
        }
        const ok = await copyTextBestEffort(list[0].text);
        ctx.ui.toast(
          ok ? `Copied latest brief (${list[0].sourceTitle})` : 'Clipboard copy unavailable',
          { level: ok ? 'info' : 'warn', durationMs: 2500 }
        );
      },
    },
    {
      type: 'action',
      key: 'openHandoffDialog',
      label: 'Open handoff dialog now',
      buttonLabel: 'Open Dialog',
      variant: 'primary',
      onClick: async () => {
        await controller.openDialog();
      },
    },
  ],
  init: (ctx) => controller.init(ctx),
  dispose: () => controller.dispose(),
  onSettingsChange: (next) => controller.onSettingsChange(next),
};
