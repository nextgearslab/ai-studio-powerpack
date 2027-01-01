import {
  formatPrefixedChatTitle,
  normalizeModelId,
} from '../../adapters/aistudio/selectors';
import type {
  CommandPaletteDynamicItem,
  PluginContext,
  PowerpackPlugin,
  QuotaLimitHitEvent,
  QuotaLimitKind,
} from '../../core/types';
import { clearChildren, h } from '../../core/ui/dom';
import { normalizePinnedChats, type PinnedChat } from '../real-links/pins';
import { UnifiedChainPopover } from './chain-popover';
import {
  CHAT_STATS_DATA_KEY,
  backfillStatsFromUsageHistory,
  mergeChatTelemetryStats,
  normalizeChatStatsMap,
  pruneChatStatsMap,
  recordActiveHeartbeat,
  recordChatVisit,
  recordTurnTelemetry,
  stampTransferredStats,
  type ChatStatsMap,
  type UsageHistoryTurnLike,
} from './chat-stats';
import {
  LINEAGE_DATA_KEY,
  PENDING_LINEAGE_KEY,
  PENDING_LINEAGE_TTL_MS,
  addLineageLink,
  computePromptFingerprint,
  createEmptyLineageStore,
  extractPromptIdFromUrl,
  getChatLineagePosition,
  getLineageChains,
  normalizeLineageStore,
  removeEdge,
  removeNode,
  setChainName,
  setNodeNote,
  stampNodeStats,
  stripTransferPrefix,
  syncNodeTitle,
  type LineageStore,
  type PendingLineageLink,
} from './lineage';
import {
  buildLocalChatSearchIndex,
  searchLocalChats,
  type LocalSearchEntry,
} from './global-search';
import { LineageMapModal, LineageQuickJumpPopover } from './lineage-ui';
import { HistoryPageOrganizer } from './history-organizer';
import {
  MODAL_DRAFT_DEBOUNCE_MS,
  NEW_CHAT_DRAFT_KEY,
  clearModalDraftForChat,
  getModalDraft,
  hasDraftContent,
  loadModalDrafts,
  resolveModalDraftChatKey,
  saveModalDraftForChat,
  type HandoffModalDraftInput,
} from './modal-draft';
import {
  DEFAULT_HANDOFF_SETTINGS,
  DEFAULT_RENAME_PREFIX,
  DRAFT_GUARD_SETTLE_MS,
  PENDING_HANDOFF_KEY,
  POST_EXTRACT_VERIFY_MS,
  RENAME_SAVE_WAIT_TIMEOUT_MS,
  SAVE_SETTLE_MS,
  SAVE_WAIT_TIMEOUT_MS,
  STREAM_FOOTER_FALLBACK_MS,
  STREAM_SETTLE_MS,
  appendHandoffHistory,
  consumePendingHandoff,
  isPendingHandoffValid,
  loadHandoffHistory,
  resetTemplateOverride,
  resolveEffectiveRenamePrefix,
  saveTemplateOverride,
  validateHandoffBrief,
  type HandoffHistoryEntry,
  type HandoffWorkflowSettings,
  type PendingHandoff,
} from './state';
import { HANDOFF_WORKFLOW_CSS } from './styles';
import {
  TAGS_DATA_KEY,
  assignTagToChats,
  createEmptyTagsStore,
  createTag,
  deleteTag,
  inheritTags,
  normalizeTagsStore,
  renameTag,
  setTagColor,
  toggleTagOnChats,
  type ChatTagsStore,
  type TagColorId,
} from './tags';
import {
  EXTERNAL_LINKS_DATA_KEY,
  createEmptyExternalLinksStore,
  getExternalLink,
  normalizeExternalLinksStore,
  removeCustomLabel,
  removeExternalLink,
  saveCustomLabel,
  setExternalLink,
  updateExternalLinkCheckpoint,
  type ExternalDirection,
  type ExternalLinksStore,
} from './external-links';
import {
  ExternalLinkComposerShield,
  ExternalLinkInChatBanner,
  ExternalLinkModal,
  ExternalLinkTurnDivider,
} from './external-links-ui';
import { CurrentChatTagDialog } from './tag-ui';
import {
  buildHandoffPrompt,
  getBaseTemplate,
  getFactoryTemplate,
  hasTemplateOverride,
  type HandoffTemplateId,
} from './templates';

interface UsageMeterPublicSnapshot {
  turns?: Array<UsageHistoryTurnLike & { model?: string; ts?: number }>;
  lockouts?: Array<{ model?: string; pstDay?: string; ignored?: boolean }>;
  learnedCaps?: Record<string, unknown>;
  customCaps?: Record<string, unknown>;
}

interface FallbackModelChoice {
  id: string;
  label: string;
  lockedToday: boolean;
}

interface ActiveHandoffRun {
  templateId: HandoffTemplateId;
  customNote: string;
  overrideText?: string;
  promptText: string;
  sourceId: string | null;
  sourceTitle: string;
  sourceCleanTitle: string;
  autoSend: boolean;
  timeoutMs: number;
  initialTurnCount: number;
  initialLastTurnEl: Element | null;
  modelId: string;
  limitHit: QuotaLimitHitEvent | null;
  lastFailedTurnEl: Element | null;
  inLimitRecovery: boolean;
}

function normalizeModelSlug(modelId: string | null | undefined): string {
  return normalizeModelId(modelId);
}

function normalizeAlertSignature(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/resets?\s+in\s+[^).]+/gi, 'resets in <t>');
}

function getTodayPacificStr(now: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Los_Angeles',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

const DIALOG_ID = 'modal';
const PROGRESS_PANEL_ID = 'progress';
const STYLE_ID = 'styles';
const QUICK_ACTION_ID = 'continue-new-chat';
const LINEAGE_QUICK_ACTION_ID = 'chat-lineage-map';
const TAG_CHAT_QUICK_ACTION_ID = 'tag-current-chat';
const EXTERNAL_LINK_QUICK_ACTION_ID = 'mark-external-chat';
const LINEAGE_BADGE_ID = 'lineage';
const GLOBAL_SEARCH_PROVIDER_ID = 'local-chat-search';

const TOTAL_STEPS = 6;

const STEP_LABELS: Record<number, string> = {
  1: 'Sending handoff prompt…',
  2: 'Waiting for AI Studio response…',
  3: 'Extracting & saving brief…',
  4: 'Waiting for chat to save…',
  5: 'Navigating to new chat…',
  6: 'Injecting handoff into new chat…',
};

const TEMPLATE_OPTIONS: Array<{ id: HandoffTemplateId; label: string }> = [
  { id: 'universal', label: 'Universal' },
  { id: 'coding', label: 'Coding / Repo' },
  { id: 'custom', label: 'Custom' },
];

function isHandoffTemplateId(value: unknown): value is HandoffTemplateId {
  return value === 'universal' || value === 'coding' || value === 'custom';
}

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
  private editorDetailsEl: HTMLDetailsElement | null = null;
  private editorBadgeEl: HTMLSpanElement | null = null;
  private editorEl: HTMLTextAreaElement | null = null;
  private editorStatusEl: HTMLDivElement | null = null;
  private editorSaveBtn: HTMLButtonElement | null = null;
  private editorResetBtn: HTMLButtonElement | null = null;
  private editorFlashTimerId = -1;
  private editorFlashMessage = '';
  private editorFlashKind: 'saved' | 'reset' | '' = '';
  private noteEl: HTMLTextAreaElement | null = null;
  private noteDraftControlsEl: HTMLSpanElement | null = null;
  private noteDraftClearBtn: HTMLButtonElement | null = null;
  private activeDraftChatKey: string = NEW_CHAT_DRAFT_KEY;
  private draftUnsavedPreviewEdits: Record<string, string> = {};
  private draftCustomTemplateText = '';
  private draftSaveTimerId = -1;
  private draftDirty = false;
  private hasActiveDraftInStorage = false;
  private backdropPressStarted = false;
  private autoSendEl: HTMLInputElement | null = null;
  private autoSendHintEl: HTMLDivElement | null = null;
  private renameToggleEl: HTMLInputElement | null = null;
  private renameHintEl: HTMLDivElement | null = null;
  private renameDetailEl: HTMLDivElement | null = null;
  private renamePrefixInputEl: HTMLInputElement | null = null;
  private renamePreviewEl: HTMLDivElement | null = null;
  private lineageMapEntryBtn: HTMLButtonElement | null = null;
  private segButtons = new Map<HandoffTemplateId, HTMLButtonElement>();
  private selectedTemplate: HandoffTemplateId = 'universal';

  private lineageStore: LineageStore = createEmptyLineageStore();
  private tagsStore: ChatTagsStore = createEmptyTagsStore();
  private externalLinksStore: ExternalLinksStore = createEmptyExternalLinksStore();
  private chatStats: ChatStatsMap = {};
  private chatStatsSaveTimerId = -1;
  private chatStatsDirty = false;
  private visitHydrationTimerId = -1;
  private activeVisitPromptId: string | null = null;
  private activeVisitHasTurnActivity = false;
  private usageBackfilledOnce = false;
  private historyCache: HandoffHistoryEntry[] = [];
  private pinsCache: PinnedChat[] = [];
  private searchIndexCache: LocalSearchEntry[] | null = null;
  private lineagePopover: LineageQuickJumpPopover | null = null;
  private chainPopover: UnifiedChainPopover | null = null;
  private lineageMapModal: LineageMapModal | null = null;
  private currentChatTagDialog: CurrentChatTagDialog | null = null;
  private externalLinkModal: ExternalLinkModal | null = null;
  private externalLinkBanner: ExternalLinkInChatBanner | null = null;
  private externalLinkShield: ExternalLinkComposerShield | null = null;
  private externalLinkDivider: ExternalLinkTurnDivider | null = null;
  private externalSurfaceObserver: MutationObserver | null = null;
  private externalSurfaceSyncTimerId = -1;
  private historyOrganizer: HistoryPageOrganizer | null = null;
  private sawNewChatForPendingLink = false;
  private titleSyncTimerId = -1;
  private isCommittingPendingLink = false;

  private activeAbort: AbortController | null = null;
  private stepAbort: AbortController | null = null;
  private renameAbort: AbortController | null = null;
  private activeRun: ActiveHandoffRun | null = null;
  private preExistingAlertSigs = new WeakMap<Element, string>();
  private consumeAbort: AbortController | null = null;
  private progressTimerId = -1;
  private progressStartMs = 0;
  private progressTitleEl: HTMLSpanElement | null = null;
  private progressStepEl: HTMLDivElement | null = null;
  private progressElapsedEl: HTMLSpanElement | null = null;
  private progressAutoSendRow: HTMLDivElement | null = null;
  private progressAutoSendInput: HTMLInputElement | null = null;
  private progressAutoSendStatusEl: HTMLSpanElement | null = null;
  private progressLimitBox: HTMLDivElement | null = null;
  private progressLimitDetailEl: HTMLDivElement | null = null;
  private progressFallbackSelect: HTMLSelectElement | null = null;
  private progressLimitErrorEl: HTMLDivElement | null = null;
  private progressSwitchRetryBtn: HTMLButtonElement | null = null;
  private progressRetryCurrentBtn: HTMLButtonElement | null = null;
  private progressCopyBtn: HTMLButtonElement | null = null;
  private progressNavNowBtn: HTMLButtonElement | null = null;
  private progressCancelBtn: HTMLButtonElement | null = null;
  private progressBars: HTMLDivElement[] = [];
  private lastExtractedBrief = '';
  private limitActionBusy = false;

  private rpcCaptureActive = false;
  private rpcCapturedRawText = '';
  private sawGenerateComplete = false;
  private saveWaitActive = false;
  private sawSaveAfterGenerate = false;
  private waitingForSave = false;
  private renameSaveWaitActive = false;
  private sawSaveAfterRename = false;
  private saveWaitResolve: ((reason: 'saved' | 'skip' | 'timeout' | 'aborted') => void) | null =
    null;
  private isConsumingPending = false;

  async init(ctx: PluginContext<HandoffWorkflowSettings>): Promise<void> {
    this.ctx = ctx;
    this.settings = await ctx.storage.getSettings();
    if (
      this.settings.customTemplate.trim().length > 0 &&
      !this.settings.templateOverrides?.custom
    ) {
      this.settings = await saveTemplateOverride(
        ctx.storage,
        'custom',
        this.settings.customTemplate
      );
    }
    this.selectedTemplate = this.settings.defaultTemplate;
    this.rpcCaptureActive = false;
    this.rpcCapturedRawText = '';
    this.sawGenerateComplete = false;
    this.saveWaitActive = false;
    this.sawSaveAfterGenerate = false;
    this.waitingForSave = false;
    this.renameSaveWaitActive = false;
    this.sawSaveAfterRename = false;
    this.saveWaitResolve = null;
    this.isConsumingPending = false;
    this.sawNewChatForPendingLink = false;
    this.isCommittingPendingLink = false;
    this.activeDraftChatKey = NEW_CHAT_DRAFT_KEY;
    this.draftUnsavedPreviewEdits = {};
    this.draftCustomTemplateText = '';
    this.draftSaveTimerId = -1;
    this.draftDirty = false;
    this.hasActiveDraftInStorage = false;
    this.backdropPressStarted = false;
    this.chatStats = {};
    this.chatStatsSaveTimerId = -1;
    this.chatStatsDirty = false;
    this.visitHydrationTimerId = -1;
    this.activeVisitPromptId = null;
    this.activeVisitHasTurnActivity = false;
    this.usageBackfilledOnce = false;
    this.consumeAbort = ctx.timers.createAbortController();

    ctx.timers.addEventListener(window, 'beforeunload', () => {
      if (this.dialogEl?.open || this.draftSaveTimerId !== -1) {
        this.flushModalDraft();
      }
      this.checkpointActiveChatHeartbeat();
      void this.flushChatStatsNow();
    });

    ctx.timers.addEventListener(document, 'visibilitychange', () => {
      this.checkpointActiveChatHeartbeat();
      if (document.hidden) {
        void this.flushChatStatsNow();
      }
    });

    this.lineageStore = normalizeLineageStore(
      await ctx.storage.getData<LineageStore>(LINEAGE_DATA_KEY, createEmptyLineageStore())
    );
    this.tagsStore = normalizeTagsStore(
      await ctx.storage.getData<ChatTagsStore>(TAGS_DATA_KEY, createEmptyTagsStore())
    );
    this.externalLinksStore = normalizeExternalLinksStore(
      await ctx.storage.getData<ExternalLinksStore>(
        EXTERNAL_LINKS_DATA_KEY,
        createEmptyExternalLinksStore()
      )
    );
    this.chatStats = normalizeChatStatsMap(
      await ctx.storage.getData<ChatStatsMap>(CHAT_STATS_DATA_KEY, {})
    );
    this.historyCache = await loadHandoffHistory(ctx.storage);
    this.pinsCache = normalizePinnedChats(
      await ctx.storage.readExternalData<unknown>('real-links', 'pins', [])
    );
    this.searchIndexCache = null;

    const copyBriefWithToast = async (text: string) => {
      const ok = await copyTextBestEffort(text);
      ctx.ui.toast(
        ok ? 'Copied handoff brief to clipboard' : 'Clipboard copy unavailable',
        { level: ok ? 'info' : 'warn', durationMs: 2200 }
      );
    };

    this.chainPopover = new UnifiedChainPopover({
      getLineageStore: () => this.lineageStore,
      getChatStats: () => this.chatStats,
      getHistorySync: () => this.historyCache,
      getHistory: () => loadHandoffHistory(ctx.storage),
      getPins: () => this.pinsCache,
      getLibraryRows: () => this.historyOrganizer?.getLastRowInputs() ?? [],
      getCurrentChatId: () => this.getCurrentPromptId(),
      getRenamePrefix: () => this.settings.renamePrefix,
      onOpenLineageMap: (rootId) => {
        void this.openLineageMap(rootId);
      },
      onNavigate: (chatId) => this.navigateToPrompt(chatId),
      onCopyBrief: copyBriefWithToast,
      onEnsureStatsBackfilled: () =>
        this.usageBackfilledOnce
          ? Promise.resolve(false)
          : this.maybeBackfillStatsFromUsageMeter(),
      mountFloatingPanel: (id, el) => ctx.ui.mountFloatingPanel(id, el),
      unmountFloatingPanel: (id) => ctx.ui.unmountFloatingPanel(id),
      timers: ctx.timers,
    });

    this.lineagePopover = new LineageQuickJumpPopover({
      getStore: () => this.lineageStore,
      getChatStats: () => this.chatStats,
      getCurrentChatId: () => this.getCurrentPromptId(),
      getRenamePrefix: () => this.settings.renamePrefix,
      getHistorySync: () => this.historyCache,
      getHistory: () => loadHandoffHistory(ctx.storage),
      onCopyBrief: copyBriefWithToast,
      onNavigate: (chatId) => this.navigateToPrompt(chatId),
      onOpenFullMap: (rootId) => {
        void this.openLineageMap(rootId);
      },
      mountFloatingPanel: (id, el) => ctx.ui.mountFloatingPanel(id, el),
      unmountFloatingPanel: (id) => ctx.ui.unmountFloatingPanel(id),
      timers: ctx.timers,
    });

    this.lineageMapModal = new LineageMapModal({
      getStore: () => this.lineageStore,
      getChatStats: () => this.chatStats,
      getExternalLinksStore: () => this.externalLinksStore,
      getHistory: () => loadHandoffHistory(ctx.storage),
      getCurrentChatId: () => this.getCurrentPromptId(),
      getCurrentChatTitle: () => ctx.adapter.selectors.getCurrentChatTitle(),
      getRenamePrefix: () => this.settings.renamePrefix,
      onManualLink: async (params) => this.handleManualLineageLink(params),
      onRemoveEdge: async (fromId, toId) => this.handleRemoveLineageEdge(fromId, toId),
      onRemoveNode: async (chatId) => this.handleRemoveLineageNode(chatId),
      onRenameChain: async (rootId, name) => this.handleRenameLineageChain(rootId, name),
      onSetNodeNote: async (promptId, note) => this.handleSetLineageNodeNote(promptId, note),
      onEditExternalLink: (promptId, title) => {
        this.externalLinkModal?.open({ promptId, title });
      },
      onCopyUrl: async (url) => {
        const ok = await copyTextBestEffort(url);
        if (!ok) {
          ctx.ui.toast('Clipboard copy unavailable', { level: 'warn', durationMs: 2200 });
        }
        return ok;
      },
      onNavigate: (chatId) => this.navigateToPrompt(chatId),
      onCopyBrief: copyBriefWithToast,
      mountDialog: (id, dlg) => ctx.ui.mountDialog(id, dlg),
      unmountDialog: (id) => ctx.ui.unmountDialog(id),
      timers: ctx.timers,
    });

    this.externalLinkModal = new ExternalLinkModal({
      getStore: () => this.externalLinksStore,
      getCurrentChatInfo: () => ({
        promptId: this.getCurrentPromptId(),
        title: ctx.adapter.selectors.getCurrentChatTitle(),
      }),
      getCurrentTurnCount: () => ctx.adapter.selectors.getChatTurnCount(document),
      onSave: (entry) => this.handleSaveExternalLink(entry),
      onRemove: (promptId) => this.handleRemoveExternalLink(promptId),
      onRemoveCustomLabel: (label) => this.handleRemoveCustomLabel(label),
      mountDialog: (id, dlg) => ctx.ui.mountDialog(id, dlg),
      unmountDialog: (id) => ctx.ui.unmountDialog(id),
    });

    this.externalLinkShield = new ExternalLinkComposerShield({
      getStore: () => this.externalLinksStore,
      getCurrentPromptId: () => this.getCurrentPromptId(),
      isLightTheme: () => ctx.adapter.selectors.isLibraryLightTheme(document),
      mountShieldHost: (hostEl) =>
        typeof ctx.adapter.actions.mountComposerShield === 'function'
          ? ctx.adapter.actions.mountComposerShield(document, hostEl)
          : false,
      unmountShieldHost: () => {
        if (typeof ctx.adapter.actions.unmountComposerShield === 'function') {
          ctx.adapter.actions.unmountComposerShield(document);
        }
      },
      onCopyUrl: async (url) => {
        const ok = await copyTextBestEffort(url);
        if (!ok) {
          ctx.ui.toast('Clipboard copy unavailable', { level: 'warn', durationMs: 2200 });
        }
        return ok;
      },
      onUnlock: () => {
        this.externalLinkBanner?.sync(false);
      },
      timers: ctx.timers,
    });

    this.externalLinkDivider = new ExternalLinkTurnDivider({
      getStore: () => this.externalLinksStore,
      getCurrentPromptId: () => this.getCurrentPromptId(),
      isLightTheme: () => ctx.adapter.selectors.isLibraryLightTheme(document),
      mountDividerHost: (afterTurnNumber, hostEl) =>
        typeof ctx.adapter.actions.mountChatTurnDivider === 'function'
          ? ctx.adapter.actions.mountChatTurnDivider(document, afterTurnNumber, hostEl)
          : false,
      unmountDividerHost: () => {
        if (typeof ctx.adapter.actions.unmountChatTurnDivider === 'function') {
          ctx.adapter.actions.unmountChatTurnDivider(document);
        }
      },
      timers: ctx.timers,
    });

    this.externalLinkBanner = new ExternalLinkInChatBanner({
      getStore: () => this.externalLinksStore,
      getCurrentPromptId: () => this.getCurrentPromptId(),
      getCurrentTurnCount: () => ctx.adapter.selectors.getChatTurnCount(document),
      isComposerUnlocked: (promptId) =>
        Boolean(this.externalLinkShield?.isDismissed(promptId)),
      onRelockComposer: (promptId) => {
        this.externalLinkShield?.clearDismissal(promptId);
        this.syncExternalLinkSurfaces(true);
      },
      onUpdateCheckpoint: (promptId, turnCount) =>
        this.handleUpdateExternalCheckpoint(promptId, turnCount),
      isLightTheme: () => ctx.adapter.selectors.isLibraryLightTheme(document),
      mountBannerHost: (hostEl) =>
        typeof ctx.adapter.actions.mountChatTopBanner === 'function'
          ? ctx.adapter.actions.mountChatTopBanner(document, hostEl)
          : false,
      unmountBannerHost: () => {
        if (typeof ctx.adapter.actions.unmountChatTopBanner === 'function') {
          ctx.adapter.actions.unmountChatTopBanner(document);
        }
      },
      onCopyUrl: async (url) => {
        const ok = await copyTextBestEffort(url);
        if (!ok) {
          ctx.ui.toast('Clipboard copy unavailable', { level: 'warn', durationMs: 2200 });
        }
        return ok;
      },
      onEdit: (promptId) => {
        this.externalLinkModal?.open({
          promptId,
          title: ctx.adapter.selectors.getCurrentChatTitle(),
        });
      },
      timers: ctx.timers,
    });

    this.currentChatTagDialog = new CurrentChatTagDialog({
      getTagsStore: () => this.tagsStore,
      getCurrentChatInfo: () => ({
        promptId: this.getCurrentPromptId(),
        title: ctx.adapter.selectors.getCurrentChatTitle(),
      }),
      onToggleTag: async (promptId, tagId) => {
        await this.handleToggleTagOnChats([promptId], tagId);
      },
      onCreateAndAssign: async (promptId, name) =>
        this.handleCreateAndAssignTag([promptId], name),
      mountDialog: (id, dlg) => ctx.ui.mountDialog(id, dlg),
      unmountDialog: (id) => ctx.ui.unmountDialog(id),
    });

    ctx.ui.addStyleSheet(STYLE_ID, HANDOFF_WORKFLOW_CSS);
    ctx.ui.registerQuickAction({
      id: QUICK_ACTION_ID,
      label: 'Continue in New Chat',
      icon: '↪',
      group: 'workflow',
      onClick: () => this.openDialog(),
    });
    ctx.ui.registerQuickAction({
      id: LINEAGE_QUICK_ACTION_ID,
      label: 'Chat Lineage Map',
      icon: '🗺',
      group: 'navigation',
      onClick: () => this.openLineageMap(),
    });
    this.syncTagQuickActionForRoute(typeof location !== 'undefined' ? location.pathname : '');
    this.syncExternalLinkQuickActionForRoute(
      typeof location !== 'undefined' ? location.pathname : ''
    );
    ctx.ui.registerSearchProvider?.({
      id: GLOBAL_SEARCH_PROVIDER_ID,
      sectionLabel: 'Chats & Briefs',
      maxResults: 12,
      search: (query) => this.searchChatsForPalette(query),
    });

    // Capture raw response payload and Drive autosave completion from network hooks
    ctx.bus.on('net:rpc-complete', (ev) => {
      if (ev.kind === 'generate') {
        this.sawGenerateComplete = true;
        if (this.saveWaitActive && !this.waitingForSave) {
          // Ignore any earlier UpdatePrompt triggered for the outgoing user message
          this.sawSaveAfterGenerate = false;
        }
        if (this.rpcCaptureActive && ev.resText && ev.resText.length > 0) {
          const extracted = ctx.adapter.selectors.extractMarkdownFromRpcPayload(ev.resText);
          if (extracted) {
            this.rpcCapturedRawText = extracted;
          }
        }
        const genChatId = this.getCurrentPromptId();
        if (genChatId) {
          this.activeVisitPromptId = genChatId;
          this.activeVisitHasTurnActivity = true;
          this.scheduleChatVisitRefresh(genChatId, 300);
        }
        if (genChatId && this.lineageStore.nodes[genChatId]) {
          void this.syncCurrentChatTitleToLineage();
          this.scheduleDelayedTitleSync(genChatId, 2000);
        }
        return;
      }

      if (ev.kind === 'update_prompt' && ev.status >= 200 && ev.status < 400) {
        if (this.renameSaveWaitActive) {
          this.sawSaveAfterRename = true;
          this.saveWaitResolve?.('saved');
          return;
        }
        // Ignore early UpdatePrompt autosaves fired right after submit or during active streaming;
        // only count saves that complete after generation finishes or once Step 4 save-wait begins.
        if (this.saveWaitActive && (this.sawGenerateComplete || this.waitingForSave)) {
          this.sawSaveAfterGenerate = true;
          this.saveWaitResolve?.('saved');
        }
        const curChatId = this.getCurrentPromptId();
        if (this.sawNewChatForPendingLink && curChatId) {
          void this.handlePromptRouteSettled();
        } else if (curChatId && this.lineageStore.nodes[curChatId]) {
          void this.syncCurrentChatTitleToLineage();
        }
      }
    });

    // React immediately to quota/rate-limit signals during an active handoff run
    ctx.bus.on('quota:limit-hit', (ev) => {
      this.handleQuotaLimitEvent(ev);
    });

    // Track per-chat turn telemetry emitted by usage-meter (zero direct plugin coupling)
    ctx.bus.on('usage:turn-recorded', (ev) => {
      if (!ev.promptId) return;
      this.chatStats[ev.promptId] = recordTurnTelemetry(this.chatStats[ev.promptId], ev);
      this.invalidateSearchIndex();
      this.activeVisitPromptId = ev.promptId;
      this.activeVisitHasTurnActivity = true;
      this.scheduleChatStatsSave();
      this.historyOrganizer?.handleTelemetryUpdated();
      this.refreshLineageViewsIfOpen();
    });

    // Open Lineage Map on decoupled cross-plugin requests (e.g. Usage Meter Turn Inspector)
    ctx.bus.on('lineage:open-map', (ev) => {
      const targetId = ev?.rootId || ev?.promptId;
      void this.openLineageMap(targetId);
    });

    // Open/toggle unified Lineage Chain Popover on ANY AI Studio page (e.g. sidebar pin pill)
    ctx.bus.on('lineage:toggle-popover', (ev) => {
      if (!ev || !ev.promptId) return;
      this.lineagePopover?.close();
      this.chainPopover?.toggle({
        promptId: ev.promptId,
        anchorRect: ev.anchorRect,
        preferredSide: ev.preferredSide ?? 'right',
        onStateChange: ev.onStateChange,
      });
    });

    ctx.storage.onExternalDataChange<unknown>('real-links', 'pins', (next) => {
      this.pinsCache = normalizePinnedChats(next);
      this.invalidateSearchIndex();
      if (this.chainPopover?.isOpen()) {
        this.chainPopover.refresh();
      }
    });

    ctx.bus.on('aistudio:generation-attempt', () => {
      const promptId = this.getCurrentPromptId();
      if (!promptId) return;
      this.activeVisitPromptId = promptId;
      this.activeVisitHasTurnActivity = true;
      this.checkpointActiveChatHeartbeat();
    });

    // Step 5 trigger & lineage tracking on SPA route changes
    ctx.bus.on('route:change', (ev) => {
      this.checkpointActiveChatHeartbeat();
      this.lineagePopover?.close();
      this.chainPopover?.close();
      this.syncTagQuickActionForRoute(ev.pathname);
      this.syncExternalLinkQuickActionForRoute(ev.pathname);
      this.historyOrganizer?.handleRouteChange(ev.pathname);
      if (ctx.adapter.selectors.isNewChatPath(ev.pathname)) {
        this.activeVisitPromptId = null;
        this.activeVisitHasTurnActivity = false;
        void this.markNewChatIfPendingLink();
        void this.tryConsumePendingHandoff();
      } else {
        if (ctx.adapter.selectors.isNewChatPath(ev.prevPathname)) {
          this.sawNewChatForPendingLink = true;
        }
        const nextPromptId = this.getCurrentPromptId();
        this.activeVisitPromptId = nextPromptId;
        this.activeVisitHasTurnActivity = false;
        if (nextPromptId) {
          this.recordCurrentChatVisit(nextPromptId);
          this.scheduleChatVisitRefresh(nextPromptId, 1400);
        }
        void this.handlePromptRouteSettled();
      }
      this.refreshLineagePillBadge();
      this.syncExternalLinkSurfaces(true);
    });

    // Keep history list fresh if open across tabs
    ctx.storage.onDataChange<HandoffHistoryEntry[]>('history', (next) => {
      this.historyCache = Array.isArray(next) ? next : [];
      this.invalidateSearchIndex();
      if (this.dialogEl?.open) {
        void this.renderHistoryList();
      }
      if (this.lineagePopover?.isOpen()) {
        this.lineagePopover.refresh();
      }
      if (this.chainPopover?.isOpen()) {
        this.chainPopover.refresh();
      }
      if (this.lineageMapModal?.isOpen()) {
        void this.lineageMapModal.refresh();
      }
      this.historyOrganizer?.handleHistoryUpdated();
    });

    // Keep lineage graph & badge synced across tabs
    ctx.storage.onDataChange<LineageStore>(LINEAGE_DATA_KEY, (next) => {
      this.lineageStore = normalizeLineageStore(next);
      this.invalidateSearchIndex();
      this.refreshLineagePillBadge();
      this.syncLineageEntryButton();
      this.historyOrganizer?.handleLineageUpdated();
      this.refreshLineageViewsIfOpen();
    });

    // Keep chat tags synced across tabs
    ctx.storage.onDataChange<ChatTagsStore>(TAGS_DATA_KEY, (next) => {
      this.tagsStore = normalizeTagsStore(next);
      this.invalidateSearchIndex();
      this.historyOrganizer?.handleTagsUpdated();
      if (this.currentChatTagDialog?.isOpen()) {
        this.currentChatTagDialog.refresh();
      }
    });

    // Keep external cross-account links synced across tabs
    ctx.storage.onDataChange<ExternalLinksStore>(EXTERNAL_LINKS_DATA_KEY, (next) => {
      this.applyUpdatedExternalLinksStore(next);
    });

    // Keep chat telemetry stats synced across tabs
    ctx.storage.onDataChange<ChatStatsMap>(CHAT_STATS_DATA_KEY, (next) => {
      const incoming = normalizeChatStatsMap(next);
      const merged: ChatStatsMap = { ...this.chatStats };
      for (const [pid, stat] of Object.entries(incoming)) {
        const m = mergeChatTelemetryStats(merged[pid], stat);
        if (m) merged[pid] = m;
      }
      this.chatStats = pruneChatStatsMap(merged);
      this.invalidateSearchIndex();
      this.historyOrganizer?.handleTelemetryUpdated();
      this.refreshLineageViewsIfOpen();
    });

    // History Page Organizer (/library)
    this.historyOrganizer = new HistoryPageOrganizer(ctx, {
      getLineageStore: () => this.lineageStore,
      getChatStats: () => this.chatStats,
      getHistorySync: () => this.historyCache,
      getHistory: () => loadHandoffHistory(ctx.storage),
      getRenamePrefix: () => this.settings.renamePrefix,
      isEnabled: () => Boolean(this.settings.organizeHistoryPage),
      isGroupChainsEnabled: () => Boolean(this.settings.historyGroupChains),
      onToggleGroupChains: (nextVal) => {
        this.settings = { ...this.settings, historyGroupChains: nextVal };
        this.historyOrganizer?.handleSettingsUpdated();
        void ctx.storage.setSettings({ historyGroupChains: nextVal }).then((saved) => {
          if (this.ctx === ctx) {
            this.settings = saved;
            this.historyOrganizer?.handleSettingsUpdated();
          }
        });
      },
      isCompactViewEnabled: () => Boolean(this.settings.historyCompactView),
      onToggleCompactView: (nextVal) => {
        this.settings = { ...this.settings, historyCompactView: nextVal };
        this.historyOrganizer?.handleSettingsUpdated();
        void ctx.storage.setSettings({ historyCompactView: nextVal }).then((saved) => {
          if (this.ctx === ctx) {
            this.settings = saved;
            this.historyOrganizer?.handleSettingsUpdated();
          }
        });
      },
      onOpenLineageMap: (rootId) => {
        void this.openLineageMap(rootId);
      },
      onNavigate: (chatId) => this.navigateToPrompt(chatId),
      onCopyBrief: copyBriefWithToast,
      onEnsureStatsBackfilled: () =>
        this.usageBackfilledOnce
          ? Promise.resolve(false)
          : this.maybeBackfillStatsFromUsageMeter(),
      chainPopover: this.chainPopover ?? undefined,
      getTagsStore: () => this.tagsStore,
      onCreateTag: (name) => this.handleCreateTag(name),
      onRenameTag: (id, name) => this.handleRenameTag(id, name),
      onCycleTagColor: (id, nextColor) => this.handleSetTagColor(id, nextColor),
      onDeleteTag: (id) => this.handleDeleteTag(id),
      onToggleTagOnChats: (memberIds, tagId) => this.handleToggleTagOnChats(memberIds, tagId),
      onCreateAndAssignTag: (memberIds, name) => this.handleCreateAndAssignTag(memberIds, name),
      getExternalLinksStore: () => this.externalLinksStore,
      onEditExternalLink: (promptId, title) => {
        this.externalLinkModal?.open({ promptId, title });
      },
      onCopyUrl: async (url) => {
        const ok = await copyTextBestEffort(url);
        if (!ok) {
          ctx.ui.toast('Clipboard copy unavailable', { level: 'warn', durationMs: 2200 });
        }
        return ok;
      },
    });
    await this.historyOrganizer.init();

    // Initial load checks (new_chat handoff consumption & lineage sync)
    if (ctx.adapter.selectors.isNewChatPath()) {
      this.activeVisitPromptId = null;
      this.activeVisitHasTurnActivity = false;
      void this.markNewChatIfPendingLink();
      void this.tryConsumePendingHandoff();
    } else {
      const initPromptId = this.getCurrentPromptId();
      this.activeVisitPromptId = initPromptId;
      this.activeVisitHasTurnActivity = false;
      if (initPromptId) {
        this.recordCurrentChatVisit(initPromptId);
        this.scheduleChatVisitRefresh(initPromptId, 1400);
      }
      void this.handlePromptRouteSettled();
    }
    this.refreshLineagePillBadge();
    this.syncExternalLinkSurfaces(true);
  }

  onSettingsChange(next: HandoffWorkflowSettings, prev?: HandoffWorkflowSettings): void {
    const prevCustom = (prev?.customTemplate ?? this.settings.customTemplate).trim();
    const prevPrefix = prev?.renamePrefix ?? this.settings.renamePrefix;
    const nextCustom = next.customTemplate.trim();
    const nextOverrideCustom = (next.templateOverrides?.custom ?? '').trim();

    this.settings = next;
    if (next.renamePrefix !== prevPrefix) {
      this.invalidateSearchIndex();
    }
    this.historyOrganizer?.handleSettingsUpdated();

    // Keep templateOverrides.custom aligned when edited via the Settings Drawer
    if (prev && nextCustom !== prevCustom && nextCustom !== nextOverrideCustom && this.ctx) {
      if (nextCustom.length > 0) {
        void saveTemplateOverride(this.ctx.storage, 'custom', nextCustom);
      } else {
        void resetTemplateOverride(this.ctx.storage, 'custom');
      }
      return;
    }

    if (this.autoSendEl) {
      const autoSend = Boolean(next.autoSend);
      this.autoSendEl.checked = autoSend;
      this.autoSendEl.setAttribute('aria-checked', String(autoSend));
    }
    this.syncAutoSendHint(Boolean(next.autoSend));
    this.syncRenameControls(Boolean(next.renameCurrentChat), next.renamePrefix);
    if (this.activeRun) {
      this.activeRun.autoSend = Boolean(next.autoSend);
    }
    this.syncLiveAutoSendControl(Boolean(next.autoSend));
    if (this.customHintEl) {
      this.syncTemplateHint();
    }
    if (this.editorEl && !this.isEditorDirty()) {
      this.editorEl.value = getBaseTemplate(
        this.selectedTemplate,
        this.settings.customTemplate,
        this.settings.templateOverrides
      );
      this.syncEditorState();
    }
  }

  dispose(): void {
    this.cancelWorkflow(false);
    this.clearEditorFlash();
    if (this.ctx && this.draftSaveTimerId !== -1) {
      this.ctx.timers.clearTimeout(this.draftSaveTimerId);
      this.draftSaveTimerId = -1;
    }
    if (this.ctx && this.titleSyncTimerId !== -1) {
      this.ctx.timers.clearTimeout(this.titleSyncTimerId);
      this.titleSyncTimerId = -1;
    }
    if (this.ctx && this.chatStatsSaveTimerId !== -1) {
      this.ctx.timers.clearTimeout(this.chatStatsSaveTimerId);
      this.chatStatsSaveTimerId = -1;
    }
    if (this.ctx && this.visitHydrationTimerId !== -1) {
      this.ctx.timers.clearTimeout(this.visitHydrationTimerId);
      this.visitHydrationTimerId = -1;
    }
    this.chatStats = {};
    this.chatStatsDirty = false;
    this.activeVisitPromptId = null;
    this.activeVisitHasTurnActivity = false;
    this.usageBackfilledOnce = false;
    this.consumeAbort?.abort();
    this.consumeAbort = null;
    this.stopProgressTimer();

    this.historyOrganizer?.dispose();
    this.historyOrganizer = null;
    this.chainPopover?.close();
    this.chainPopover = null;
    this.lineagePopover?.close();
    this.lineagePopover = null;
    this.lineageMapModal?.dispose();
    this.lineageMapModal = null;
    this.currentChatTagDialog?.dispose();
    this.currentChatTagDialog = null;
    this.externalLinkModal?.dispose();
    this.externalLinkModal = null;
    this.externalLinkBanner?.dispose();
    this.externalLinkBanner = null;
    this.externalLinkShield?.dispose();
    this.externalLinkShield = null;
    this.externalLinkDivider?.dispose();
    this.externalLinkDivider = null;
    this.stopExternalSurfaceObserver();
    this.tagsStore = createEmptyTagsStore();
    this.externalLinksStore = createEmptyExternalLinksStore();
    this.historyCache = [];
    this.pinsCache = [];
    this.searchIndexCache = null;

    if (this.ctx) {
      this.ctx.ui.unregisterSearchProvider?.(GLOBAL_SEARCH_PROVIDER_ID);
      this.ctx.ui.setPillBadge(LINEAGE_BADGE_ID, null);
      this.ctx.ui.unmountFloatingPanel(PROGRESS_PANEL_ID);
      this.ctx.ui.unmountDialog(DIALOG_ID);
      this.ctx.ui.unregisterQuickAction(QUICK_ACTION_ID);
      this.ctx.ui.unregisterQuickAction(LINEAGE_QUICK_ACTION_ID);
      this.ctx.ui.unregisterQuickAction(TAG_CHAT_QUICK_ACTION_ID);
      this.ctx.ui.unregisterQuickAction(EXTERNAL_LINK_QUICK_ACTION_ID);
      this.ctx.ui.removeStyleSheet(STYLE_ID);
    }

    this.dialogEl = null;
    this.lineageMapEntryBtn = null;
    this.sawNewChatForPendingLink = false;
    this.isCommittingPendingLink = false;
    this.historyListEl = null;
    this.customHintEl = null;
    this.editorDetailsEl = null;
    this.editorBadgeEl = null;
    this.editorEl = null;
    this.editorStatusEl = null;
    this.editorSaveBtn = null;
    this.editorResetBtn = null;
    this.noteEl = null;
    this.noteDraftControlsEl = null;
    this.noteDraftClearBtn = null;
    this.activeDraftChatKey = NEW_CHAT_DRAFT_KEY;
    this.draftUnsavedPreviewEdits = {};
    this.draftCustomTemplateText = '';
    this.draftSaveTimerId = -1;
    this.draftDirty = false;
    this.hasActiveDraftInStorage = false;
    this.backdropPressStarted = false;
    this.autoSendEl = null;
    this.autoSendHintEl = null;
    this.renameToggleEl = null;
    this.renameHintEl = null;
    this.renameDetailEl = null;
    this.renamePrefixInputEl = null;
    this.renamePreviewEl = null;
    this.segButtons.clear();
    this.progressTitleEl = null;
    this.progressStepEl = null;
    this.progressElapsedEl = null;
    this.progressAutoSendRow = null;
    this.progressAutoSendInput = null;
    this.progressAutoSendStatusEl = null;
    this.progressLimitBox = null;
    this.progressLimitDetailEl = null;
    this.progressFallbackSelect = null;
    this.progressLimitErrorEl = null;
    this.progressSwitchRetryBtn = null;
    this.progressRetryCurrentBtn = null;
    this.progressCopyBtn = null;
    this.progressNavNowBtn = null;
    this.progressCancelBtn = null;
    this.progressBars = [];
    this.activeRun = null;
    this.stepAbort = null;
    this.renameAbort = null;
    this.preExistingAlertSigs = new WeakMap<Element, string>();
    this.limitActionBusy = false;
    this.rpcCaptureActive = false;
    this.rpcCapturedRawText = '';
    this.sawGenerateComplete = false;
    this.saveWaitActive = false;
    this.sawSaveAfterGenerate = false;
    this.waitingForSave = false;
    this.renameSaveWaitActive = false;
    this.sawSaveAfterRename = false;
    this.saveWaitResolve = null;
    this.isConsumingPending = false;
    this.ctx = null;
  }

  async openDialog(): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;

    const chatKey = resolveModalDraftChatKey(this.getCurrentPromptId());
    const [settings, drafts] = await Promise.all([
      ctx.storage.getSettings(),
      loadModalDrafts(ctx.storage),
    ]);
    if (this.ctx !== ctx) return;
    this.settings = settings;

    this.ensureDialog();
    if (!this.dialogEl) return;

    if (this.draftSaveTimerId !== -1) {
      ctx.timers.clearTimeout(this.draftSaveTimerId);
      this.draftSaveTimerId = -1;
    }

    this.activeDraftChatKey = chatKey;
    const savedDraft = getModalDraft(drafts, chatKey);

    this.draftUnsavedPreviewEdits = {};
    this.draftCustomTemplateText = '';
    if (savedDraft) {
      if (savedDraft.unsavedPreviewEdits) {
        for (const [tplId, text] of Object.entries(savedDraft.unsavedPreviewEdits)) {
          if (!isHandoffTemplateId(tplId)) continue;
          const savedBase = getBaseTemplate(
            tplId,
            this.settings.customTemplate,
            this.settings.templateOverrides
          ).trim();
          if (text.trim().length > 0 && text.trim() !== savedBase) {
            this.draftUnsavedPreviewEdits[tplId] = text;
          }
        }
      }
      if (savedDraft.customTemplateText && savedDraft.customTemplateText.trim().length > 0) {
        const savedCustomBase = getBaseTemplate(
          'custom',
          this.settings.customTemplate,
          this.settings.templateOverrides
        ).trim();
        if (savedDraft.customTemplateText.trim() !== savedCustomBase) {
          this.draftCustomTemplateText = savedDraft.customTemplateText;
          if (!this.draftUnsavedPreviewEdits.custom) {
            this.draftUnsavedPreviewEdits.custom = savedDraft.customTemplateText;
          }
        }
      } else if (this.draftUnsavedPreviewEdits.custom) {
        this.draftCustomTemplateText = this.draftUnsavedPreviewEdits.custom;
      }
    }

    this.hasActiveDraftInStorage = Boolean(savedDraft);
    this.draftDirty = false;
    this.backdropPressStarted = false;

    const restoredTemplate =
      savedDraft?.templateId && isHandoffTemplateId(savedDraft.templateId)
        ? savedDraft.templateId
        : this.settings.defaultTemplate;

    this.clearEditorFlash();
    this.setSelectedTemplate(restoredTemplate);
    if (this.editorDetailsEl) {
      this.editorDetailsEl.open = Boolean(this.draftUnsavedPreviewEdits[restoredTemplate]);
    }
    if (this.noteEl) {
      this.noteEl.value = savedDraft?.customNote ?? '';
    }
    this.syncNoteDraftControls();
    if (this.autoSendEl) {
      const autoSend = Boolean(this.settings.autoSend);
      this.autoSendEl.checked = autoSend;
      this.autoSendEl.setAttribute('aria-checked', String(autoSend));
    }
    this.syncAutoSendHint(Boolean(this.settings.autoSend));
    this.syncRenameControls(Boolean(this.settings.renameCurrentChat), this.settings.renamePrefix);
    this.syncLineageEntryButton();
    await this.renderHistoryList();
    if (this.ctx !== ctx || !this.dialogEl) return;

    if (!this.dialogEl.open) {
      this.dialogEl.showModal();
    }
  }

  async openLineageMap(preferredChainRootId?: string): Promise<void> {
    if (!this.ctx || !this.lineageMapModal) return;
    this.lineagePopover?.close();
    this.checkpointActiveChatHeartbeat();
    this.lineageStore = normalizeLineageStore(
      await this.ctx.storage.getData<LineageStore>(LINEAGE_DATA_KEY, createEmptyLineageStore())
    );
    const storedStats = normalizeChatStatsMap(
      await this.ctx.storage.getData<ChatStatsMap>(CHAT_STATS_DATA_KEY, {})
    );
    for (const [pid, stat] of Object.entries(storedStats)) {
      const merged = mergeChatTelemetryStats(this.chatStats[pid], stat);
      if (merged) this.chatStats[pid] = merged;
    }
    await this.maybeBackfillStatsFromUsageMeter();
    let resolvedRootId = preferredChainRootId;
    if (preferredChainRootId) {
      const chains = getLineageChains(this.lineageStore);
      const matchingChain = chains.find(
        (c) => c.rootNode.id === preferredChainRootId || c.nodeIds.includes(preferredChainRootId)
      );
      if (matchingChain) {
        resolvedRootId = matchingChain.rootNode.id;
      }
    }
    await this.lineageMapModal.open(resolvedRootId);
  }

  closeDialog(): void {
    this.flushModalDraft();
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
            onClick: () => {
              this.recordCurrentEditorDraft();
              this.setSelectedTemplate(opt.id);
              if (this.settings.defaultTemplate !== opt.id) {
                this.settings = { ...this.settings, defaultTemplate: opt.id };
                void ctx.storage.setSettings({ defaultTemplate: opt.id }).then((saved) => {
                  if (this.ctx === ctx) this.settings = saved;
                });
              }
              if (this.hasActiveDraftInStorage || hasDraftContent(this.buildCurrentModalDraft())) {
                this.scheduleModalDraftSave();
              }
            },
          },
          opt.label
        );
        this.segButtons.set(opt.id, btn);
        return btn;
      })
    );

    this.customHintEl = h('div', { className: 'aispp-handoff-hint' });

    const editorId = 'aispp-handoff-prompt-editor';
    this.editorBadgeEl = h('span', { className: 'aispp-handoff-editor-badge' }, 'Default');
    this.editorEl = h('textarea', {
      id: editorId,
      className: 'aispp-handoff-prompt-editor',
      rows: 9,
      spellcheck: 'false',
      'aria-label': 'Prompt template preview and editor',
      placeholder: 'Enter handoff prompt template…',
    });
    ctx.timers.addEventListener(this.editorEl, 'input', () => {
      this.clearEditorFlash();
      this.recordCurrentEditorDraft();
      this.syncEditorState();
      this.scheduleModalDraftSave();
    });

    this.editorStatusEl = h('div', { className: 'aispp-handoff-editor-status' });
    this.editorResetBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-btn aispp-btn-sm',
        disabled: true,
        onClick: () => {
          void this.handleResetOverride();
        },
      },
      'Reset to Default'
    );
    this.editorSaveBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-btn aispp-btn-sm aispp-btn-primary',
        disabled: true,
        onClick: () => {
          void this.handleSaveOverride();
        },
      },
      'Save Override'
    );

    this.editorDetailsEl = h(
      'details',
      { className: 'aispp-handoff-editor' },
      h(
        'summary',
        { className: 'aispp-handoff-editor-summary' },
        h(
          'span',
          { className: 'aispp-handoff-editor-title' },
          h('span', { className: 'aispp-handoff-editor-chevron', 'aria-hidden': 'true' }, '▸'),
          h('span', {}, 'Prompt Preview / Edit')
        ),
        this.editorBadgeEl
      ),
      h(
        'div',
        { className: 'aispp-handoff-editor-panel' },
        this.editorEl,
        h(
          'div',
          { className: 'aispp-handoff-editor-bar' },
          this.editorStatusEl,
          h(
            'div',
            { className: 'aispp-handoff-editor-actions' },
            this.editorResetBtn,
            this.editorSaveBtn
          )
        )
      )
    );

    const noteId = 'aispp-handoff-custom-note';
    this.noteEl = h('textarea', {
      id: noteId,
      className: 'aispp-handoff-note',
      rows: 3,
      placeholder: 'Optional: extra focus, constraints, or details to emphasize…',
    });
    ctx.timers.addEventListener(this.noteEl, 'input', () => {
      this.syncNoteDraftControls();
      this.scheduleModalDraftSave();
    });

    this.noteDraftClearBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-handoff-draft-clear',
        'aria-label': 'Clear custom note draft',
        onClick: () => {
          this.clearCurrentModalDraft();
        },
      },
      'Clear'
    );
    this.noteDraftControlsEl = h(
      'span',
      { className: 'aispp-handoff-draft-controls', hidden: true },
      h('span', { className: 'aispp-handoff-draft-badge' }, 'Draft saved'),
      this.noteDraftClearBtn
    );

    const autoSendId = 'aispp-handoff-auto-send';
    this.autoSendHintEl = h('div', { className: 'aispp-handoff-hint' });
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
        this.syncAutoSendHint(checked);
        this.settings = { ...this.settings, autoSend: checked };
        void ctx.storage.setSettings({ autoSend: checked }).then((saved) => {
          if (this.ctx === ctx) this.settings = saved;
        });
      },
    });
    this.syncAutoSendHint(Boolean(this.settings.autoSend));

    const renameToggleId = 'aispp-handoff-rename-current';
    const renamePrefixId = 'aispp-handoff-rename-prefix';
    this.renameHintEl = h('div', { className: 'aispp-handoff-hint' });
    this.renamePreviewEl = h('div', { className: 'aispp-handoff-rename-preview' });
    this.renamePrefixInputEl = h('input', {
      id: renamePrefixId,
      type: 'text',
      className: 'aispp-handoff-rename-input',
      placeholder: DEFAULT_RENAME_PREFIX,
      value: this.settings.renamePrefix,
      'aria-label': 'Title prefix',
    });

    const persistRenamePrefix = (normalizeEmpty: boolean) => {
      const raw = this.renamePrefixInputEl?.value ?? '';
      if (raw.trim().length === 0) {
        if (normalizeEmpty) {
          if (this.renamePrefixInputEl) {
            this.renamePrefixInputEl.value = DEFAULT_RENAME_PREFIX;
          }
          this.settings = { ...this.settings, renamePrefix: DEFAULT_RENAME_PREFIX };
          this.syncRenamePreview(DEFAULT_RENAME_PREFIX);
          void ctx.storage.setSettings({ renamePrefix: DEFAULT_RENAME_PREFIX }).then((saved) => {
            if (this.ctx === ctx) this.settings = saved;
          });
        } else {
          this.syncRenamePreview(raw);
        }
        return;
      }
      this.settings = { ...this.settings, renamePrefix: raw };
      this.syncRenamePreview(raw);
      void ctx.storage.setSettings({ renamePrefix: raw }).then((saved) => {
        if (this.ctx === ctx) this.settings = saved;
      });
    };

    ctx.timers.addEventListener(this.renamePrefixInputEl, 'input', () => {
      this.syncRenamePreview(this.renamePrefixInputEl?.value ?? '');
    });
    ctx.timers.addEventListener(this.renamePrefixInputEl, 'change', () => {
      persistRenamePrefix(true);
    });
    ctx.timers.addEventListener(this.renamePrefixInputEl, 'blur', () => {
      persistRenamePrefix(true);
    });

    this.renameDetailEl = h(
      'div',
      {
        className: 'aispp-handoff-rename-detail',
        hidden: !this.settings.renameCurrentChat,
      },
      h(
        'div',
        { className: 'aispp-handoff-rename-row' },
        h('label', { className: 'aispp-handoff-rename-label', for: renamePrefixId }, 'Title prefix'),
        this.renamePrefixInputEl
      ),
      this.renamePreviewEl
    );

    this.renameToggleEl = h('input', {
      id: renameToggleId,
      type: 'checkbox',
      role: 'switch',
      className: 'aispp-switch',
      checked: Boolean(this.settings.renameCurrentChat),
      'aria-checked': String(Boolean(this.settings.renameCurrentChat)),
      onChange: (e: Event) => {
        const checked = (e.target as HTMLInputElement).checked;
        this.settings = { ...this.settings, renameCurrentChat: checked };
        this.syncRenameControls(checked, this.renamePrefixInputEl?.value ?? this.settings.renamePrefix);
        void ctx.storage.setSettings({ renameCurrentChat: checked }).then((saved) => {
          if (this.ctx === ctx) this.settings = saved;
        });
      },
    });
    this.syncRenameControls(Boolean(this.settings.renameCurrentChat), this.settings.renamePrefix);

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
      this.editorDetailsEl,
      h(
        'div',
        {},
        h(
          'div',
          { className: 'aispp-handoff-label-row' },
          h('label', { className: 'aispp-handoff-label', for: noteId }, 'Custom Note (optional)'),
          this.noteDraftControlsEl
        ),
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
          this.autoSendHintEl
        ),
        this.autoSendEl
      ),
      h(
        'div',
        { className: 'aispp-handoff-rename-card' },
        h(
          'div',
          { className: 'aispp-handoff-rename-head' },
          h(
            'div',
            { className: 'aispp-handoff-toggle-copy' },
            h(
              'label',
              { className: 'aispp-handoff-toggle-title', for: renameToggleId },
              'Rename current chat on handoff'
            ),
            this.renameHintEl
          ),
          this.renameToggleEl
        ),
        this.renameDetailEl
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
          const savedBase = getBaseTemplate(
            templateId,
            this.settings.customTemplate,
            this.settings.templateOverrides
          ).trim();
          const editedText = (this.editorEl?.value ?? '').trim();
          const overrideText =
            editedText.length > 0 && editedText !== savedBase ? editedText : undefined;
          const draftChatKey = this.activeDraftChatKey;
          this.closeDialog();
          void this.runWorkflow({
            templateId,
            customNote,
            autoSend,
            overrideText,
            draftChatKey,
          });
        },
      },
      'Continue in New Chat'
    );

    this.lineageMapEntryBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-btn aispp-btn-sm aispp-handoff-foot-lineage-btn',
        onClick: () => {
          this.closeDialog();
          void this.openLineageMap();
        },
      },
      '🗺 Lineage Map'
    );
    this.syncLineageEntryButton();

    const footer = h(
      'div',
      { className: 'aispp-handoff-foot' },
      this.lineageMapEntryBtn,
      cancelBtn,
      submitBtn
    );

    const dialog = h(
      'dialog',
      {
        className: 'aispp-dialog aispp-handoff-dialog',
        'aria-labelledby': titleId,
        closedby: 'closerequest',
      },
      header,
      body,
      footer
    );

    // Drag-select-safe backdrop dismiss: only close on backdrop click if BOTH
    // pointerdown/mousedown and click originated directly on the <dialog> backdrop.
    this.backdropPressStarted = false;
    const onBackdropPressStart = (e: Event) => {
      this.backdropPressStarted = e.target === dialog;
    };
    ctx.timers.addEventListener(dialog, 'pointerdown', onBackdropPressStart);
    ctx.timers.addEventListener(dialog, 'mousedown', onBackdropPressStart);
    ctx.timers.addEventListener(dialog, 'click', (e: Event) => {
      const startedOnBackdrop = this.backdropPressStarted;
      this.backdropPressStarted = false;
      if (startedOnBackdrop && e.target === dialog) {
        this.closeDialog();
      }
    });
    ctx.timers.addEventListener(dialog, 'cancel', () => {
      this.flushModalDraft();
    });
    ctx.timers.addEventListener(dialog, 'close', () => {
      this.backdropPressStarted = false;
      this.flushModalDraft();
    });

    this.dialogEl = dialog;
    ctx.ui.mountDialog(DIALOG_ID, dialog);
  }

  private syncNoteDraftControls(): void {
    const hasNote = (this.noteEl?.value ?? '').trim().length > 0;
    if (this.noteDraftControlsEl) {
      this.noteDraftControlsEl.hidden = !hasNote;
    }
  }

  private recordCurrentEditorDraft(): void {
    if (!this.editorEl) return;
    const tplId = this.selectedTemplate;
    const savedBase = getBaseTemplate(
      tplId,
      this.settings.customTemplate,
      this.settings.templateOverrides
    ).trim();
    const rawVal = this.editorEl.value;
    if (rawVal.trim().length > 0 && rawVal.trim() !== savedBase) {
      this.draftUnsavedPreviewEdits[tplId] = rawVal;
      if (tplId === 'custom') {
        this.draftCustomTemplateText = rawVal;
      }
    } else {
      delete this.draftUnsavedPreviewEdits[tplId];
      if (tplId === 'custom') {
        this.draftCustomTemplateText = '';
      }
    }
  }

  private buildCurrentModalDraft(): HandoffModalDraftInput {
    this.recordCurrentEditorDraft();
    const customNote = this.noteEl?.value ?? '';
    const unsavedPreviewEdits: Record<string, string> = {};
    for (const [tplId, text] of Object.entries(this.draftUnsavedPreviewEdits)) {
      if (text.trim().length > 0) {
        unsavedPreviewEdits[tplId] = text;
      }
    }
    const customTemplateText =
      this.draftCustomTemplateText.trim().length > 0
        ? this.draftCustomTemplateText
        : unsavedPreviewEdits.custom;
    return {
      templateId: this.selectedTemplate,
      customNote,
      ...(customTemplateText ? { customTemplateText } : {}),
      ...(Object.keys(unsavedPreviewEdits).length > 0 ? { unsavedPreviewEdits } : {}),
    };
  }

  private scheduleModalDraftSave(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    this.draftDirty = true;
    if (this.draftSaveTimerId !== -1) {
      ctx.timers.clearTimeout(this.draftSaveTimerId);
    }
    this.draftSaveTimerId = ctx.timers.setTimeout(() => {
      this.draftSaveTimerId = -1;
      this.flushModalDraft();
    }, MODAL_DRAFT_DEBOUNCE_MS);
  }

  private flushModalDraft(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    if (this.draftSaveTimerId !== -1) {
      ctx.timers.clearTimeout(this.draftSaveTimerId);
      this.draftSaveTimerId = -1;
    }
    const draft = this.buildCurrentModalDraft();
    const hasContent = hasDraftContent(draft);
    if (!this.draftDirty && !this.hasActiveDraftInStorage && !hasContent) {
      return;
    }
    this.draftDirty = false;
    this.hasActiveDraftInStorage = hasContent;
    const chatKey = this.activeDraftChatKey;
    void saveModalDraftForChat(ctx.storage, chatKey, draft);
  }

  private clearCurrentModalDraft(): void {
    const ctx = this.ctx;
    if (ctx && this.draftSaveTimerId !== -1) {
      ctx.timers.clearTimeout(this.draftSaveTimerId);
      this.draftSaveTimerId = -1;
    }
    this.draftUnsavedPreviewEdits = {};
    this.draftCustomTemplateText = '';
    this.draftDirty = false;
    this.hasActiveDraftInStorage = false;
    if (this.noteEl) {
      this.noteEl.value = '';
    }
    if (this.editorEl) {
      this.editorEl.value = getBaseTemplate(
        this.selectedTemplate,
        this.settings.customTemplate,
        this.settings.templateOverrides
      );
      this.syncEditorState();
    }
    this.syncNoteDraftControls();
    if (ctx) {
      void clearModalDraftForChat(ctx.storage, this.activeDraftChatKey);
    }
  }

  private getTemplateLabel(id: HandoffTemplateId): string {
    return TEMPLATE_OPTIONS.find((opt) => opt.id === id)?.label ?? id;
  }

  private isEditorDirty(): boolean {
    if (!this.editorEl) return false;
    const saved = getBaseTemplate(
      this.selectedTemplate,
      this.settings.customTemplate,
      this.settings.templateOverrides
    ).trim();
    return this.editorEl.value.trim() !== saved;
  }

  private clearEditorFlash(): void {
    if (this.ctx && this.editorFlashTimerId !== -1) {
      this.ctx.timers.clearTimeout(this.editorFlashTimerId);
      this.editorFlashTimerId = -1;
    }
    this.editorFlashMessage = '';
    this.editorFlashKind = '';
  }

  private flashEditorStatus(message: string, kind: 'saved' | 'reset'): void {
    this.clearEditorFlash();
    this.editorFlashMessage = message;
    this.editorFlashKind = kind;
    this.syncEditorState();
    if (this.ctx) {
      this.editorFlashTimerId = this.ctx.timers.setTimeout(() => {
        this.editorFlashTimerId = -1;
        this.editorFlashMessage = '';
        this.editorFlashKind = '';
        this.syncEditorState();
      }, 2400);
    }
  }

  private async handleSaveOverride(): Promise<void> {
    const ctx = this.ctx;
    if (!ctx || !this.editorEl) return;

    const trimmed = this.editorEl.value.trim();
    if (!trimmed) {
      ctx.ui.toast('Template cannot be empty — use Reset to Default to revert.', {
        level: 'warn',
        durationMs: 2600,
      });
      return;
    }

    const templateId = this.selectedTemplate;
    this.settings = await saveTemplateOverride(ctx.storage, templateId, trimmed);
    delete this.draftUnsavedPreviewEdits[templateId];
    if (templateId === 'custom') {
      this.draftCustomTemplateText = '';
    }
    if (this.editorEl) {
      this.editorEl.value = getBaseTemplate(
        templateId,
        this.settings.customTemplate,
        this.settings.templateOverrides
      );
    }
    this.syncTemplateHint();
    const label = this.getTemplateLabel(templateId);
    this.flashEditorStatus('Saved!', 'saved');
    this.draftDirty = true;
    this.flushModalDraft();
    ctx.ui.toast(`Saved ${label} template override`, { level: 'info', durationMs: 2200 });
  }

  private async handleResetOverride(): Promise<void> {
    const ctx = this.ctx;
    if (!ctx || !this.editorEl) return;

    const templateId = this.selectedTemplate;
    const hadOverride = hasTemplateOverride(
      templateId,
      this.settings.customTemplate,
      this.settings.templateOverrides
    );
    if (hadOverride) {
      this.settings = await resetTemplateOverride(ctx.storage, templateId);
    }

    delete this.draftUnsavedPreviewEdits[templateId];
    if (templateId === 'custom') {
      this.draftCustomTemplateText = '';
    }
    this.editorEl.value = getFactoryTemplate(templateId);
    this.syncTemplateHint();
    const label = this.getTemplateLabel(templateId);
    this.flashEditorStatus('Reset to default', 'reset');
    this.draftDirty = true;
    this.flushModalDraft();
    ctx.ui.toast(`Reset ${label} template to factory default`, {
      level: 'info',
      durationMs: 2200,
    });
  }

  private setSelectedTemplate(id: HandoffTemplateId): void {
    this.selectedTemplate = id;
    this.clearEditorFlash();
    for (const [optId, btn] of this.segButtons.entries()) {
      const active = optId === id;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-checked', String(active));
    }
    if (this.editorEl) {
      const unsavedDraft = this.draftUnsavedPreviewEdits[id];
      this.editorEl.value =
        unsavedDraft && unsavedDraft.trim().length > 0
          ? unsavedDraft
          : getBaseTemplate(
              id,
              this.settings.customTemplate,
              this.settings.templateOverrides
            );
    }
    this.syncTemplateHint();
    this.syncEditorState();
  }

  private syncAutoSendHint(enabled: boolean): void {
    if (!this.autoSendHintEl) return;
    this.autoSendHintEl.textContent = enabled
      ? 'On — will automatically submit in the new chat.'
      : 'Off — paste only so you can review before sending.';
  }

  private syncRenameControls(enabled: boolean, prefixValue: string): void {
    if (this.renameToggleEl) {
      this.renameToggleEl.checked = enabled;
      this.renameToggleEl.setAttribute('aria-checked', String(enabled));
    }
    if (this.renameHintEl) {
      this.renameHintEl.textContent = enabled
        ? 'On — prefixes this chat’s title before opening the new chat.'
        : 'Off — leaves the current chat title unchanged.';
    }
    if (this.renameDetailEl) {
      this.renameDetailEl.hidden = !enabled;
    }
    if (this.renamePrefixInputEl && document.activeElement !== this.renamePrefixInputEl) {
      this.renamePrefixInputEl.value = prefixValue;
    }
    this.syncRenamePreview(prefixValue);
  }

  private syncRenamePreview(rawPrefix: string): void {
    if (!this.renamePreviewEl) return;
    const sampleTitle = 'Current Chat';
    if (!rawPrefix || rawPrefix.trim().length === 0) {
      this.renamePreviewEl.classList.add('is-warn');
      this.renamePreviewEl.textContent = `Blank prefix — will fall back to "${DEFAULT_RENAME_PREFIX}${sampleTitle}"`;
      return;
    }
    this.renamePreviewEl.classList.remove('is-warn');
    const { nextTitle } = formatPrefixedChatTitle(sampleTitle, rawPrefix);
    this.renamePreviewEl.textContent = `Preview: ${nextTitle}`;
  }

  private syncLiveAutoSendControl(enabled: boolean): void {
    if (this.progressAutoSendInput) {
      this.progressAutoSendInput.checked = enabled;
      this.progressAutoSendInput.setAttribute('aria-checked', String(enabled));
    }
    if (this.progressAutoSendStatusEl) {
      this.progressAutoSendStatusEl.textContent = enabled
        ? 'Will auto-send'
        : 'Will paste for review';
      this.progressAutoSendStatusEl.classList.toggle('is-on', enabled);
    }
  }

  private handleLiveAutoSendToggle(checked: boolean): void {
    const ctx = this.ctx;
    if (!ctx) return;

    if (this.activeRun) {
      this.activeRun.autoSend = checked;
    }
    this.settings = { ...this.settings, autoSend: checked };
    this.syncLiveAutoSendControl(checked);
    if (this.autoSendEl) {
      this.autoSendEl.checked = checked;
      this.autoSendEl.setAttribute('aria-checked', String(checked));
    }
    this.syncAutoSendHint(checked);

    void ctx.storage.setSettings({ autoSend: checked }).then((saved) => {
      if (this.ctx === ctx) this.settings = saved;
    });
  }

  private snapshotPreExistingAlerts(): void {
    this.preExistingAlertSigs = new WeakMap<Element, string>();
    const signals = this.ctx?.adapter.selectors.findLockoutAlertSignals?.() ?? [];
    for (const sig of signals) {
      this.preExistingAlertSigs.set(sig.element, normalizeAlertSignature(sig.text));
    }
  }

  private handleQuotaLimitEvent(ev: QuotaLimitHitEvent): void {
    const run = this.activeRun;
    if (!run || run.inLimitRecovery) return;

    const prev = run.limitHit;
    if (
      !prev ||
      (prev.kind !== 'daily' && ev.kind === 'daily') ||
      (!prev.resetText && ev.resetText)
    ) {
      run.limitHit = {
        ...ev,
        modelId:
          normalizeModelSlug(ev.modelId) !== 'unknown'
            ? normalizeModelSlug(ev.modelId)
            : run.modelId,
        resetText: ev.resetText || prev?.resetText,
      };
    }

    // Wake up Step 2's waitForStreamComplete immediately rather than waiting for timeout
    if (this.stepAbort && !this.stepAbort.signal.aborted) {
      this.stepAbort.abort();
    }
  }

  private detectFreshLimitHit(turnElFromStream: Element | null): QuotaLimitHitEvent | null {
    const ctx = this.ctx;
    const run = this.activeRun;
    if (!ctx || !run) return null;

    const currentModel =
      run.modelId !== 'unknown'
        ? run.modelId
        : normalizeModelSlug(ctx.adapter.selectors.readModelForMeter?.('unknown'));
    const chatId = ctx.adapter.selectors.getCurrentChatId?.() ?? '';

    let best: QuotaLimitHitEvent | null = run.limitHit ? { ...run.limitHit } : null;

    const consider = (cand: QuotaLimitHitEvent) => {
      if (!best) {
        best = cand;
        return;
      }
      const bestIsDaily = best.kind === 'daily';
      const candIsDaily = cand.kind === 'daily';
      if (!bestIsDaily && candIsDaily) {
        best = {
          ...cand,
          resetText: cand.resetText || best.resetText,
        };
      } else if (!best.resetText && cand.resetText) {
        best = { ...best, resetText: cand.resetText };
      }
    };

    // 1. Check fresh DOM lockout alerts (toast / modal / non-stale banner / fresh turn error)
    const signals = ctx.adapter.selectors.findLockoutAlertSignals?.() ?? [];
    for (const sig of signals) {
      const normSig = normalizeAlertSignature(sig.text);
      if (this.preExistingAlertSigs.get(sig.element) === normSig) continue;
      consider({
        modelId: currentModel,
        kind: sig.kind,
        message: sig.text,
        resetText: sig.resetText,
        source: 'dom',
        chatId,
        ts: Date.now(),
      });
    }

    // 2. Check the latest model turn created by THIS run for inline error
    const turns = ctx.adapter.actions.getModelTurns();
    const latestTurn =
      turnElFromStream ||
      (turns.length > 0 &&
      (turns.length > run.initialTurnCount || turns[turns.length - 1] !== run.initialLastTurnEl)
        ? turns[turns.length - 1]
        : null);

    if (latestTurn) {
      const turnErr = ctx.adapter.selectors.inspectTurnError?.(latestTurn) ?? null;
      if (turnErr?.isError) {
        run.lastFailedTurnEl = latestTurn;
        consider({
          modelId: currentModel,
          kind: turnErr.kind,
          message: turnErr.message,
          resetText: turnErr.resetText,
          source: 'dom',
          chatId,
          ts: Date.now(),
        });
      }
    }

    return best;
  }

  private async loadFallbackModelChoices(
    lockedModelId: string,
    kind: QuotaLimitKind,
    signal: AbortSignal
  ): Promise<{ choices: FallbackModelChoice[]; usedFallbackList: boolean }> {
    const ctx = this.ctx;
    if (!ctx) return { choices: [], usedFallbackList: false };

    const normLocked = normalizeModelSlug(lockedModelId);
    const meterState = await ctx.storage.readExternalData<UsageMeterPublicSnapshot | null>(
      'usage-meter',
      'state',
      null
    );
    const todayStr = getTodayPacificStr();
    const lockedToday = new Set<string>();
    if (normLocked !== 'unknown' && kind === 'daily') {
      lockedToday.add(normLocked);
    }
    if (Array.isArray(meterState?.lockouts)) {
      for (const lo of meterState.lockouts) {
        if (!lo || lo.ignored) continue;
        if (lo.pstDay === todayStr) {
          const m = normalizeModelSlug(lo.model);
          if (m !== 'unknown') lockedToday.add(m);
        }
      }
    }

    const domModels = (await ctx.adapter.actions.listAvailableModels?.({ signal })) ?? [];
    if (signal.aborted) return { choices: [], usedFallbackList: false };

    let usedFallbackList = false;
    const byId = new Map<string, FallbackModelChoice>();

    for (const opt of domModels) {
      const id = normalizeModelSlug(opt.id);
      if (id === 'unknown' || id === normLocked) continue;
      if (!byId.has(id)) {
        const isLocked = lockedToday.has(id);
        byId.set(id, {
          id,
          label: isLocked ? `${opt.label} (locked today)` : opt.label,
          lockedToday: isLocked,
        });
      }
    }

    if (byId.size === 0 && meterState) {
      usedFallbackList = true;
      const knownModels: string[] = [];
      if (Array.isArray(meterState.turns)) {
        const sortedTurns = meterState.turns.slice().sort((a, b) => (b.ts || 0) - (a.ts || 0));
        for (const t of sortedTurns) {
          const m = normalizeModelSlug(t?.model);
          if (m !== 'unknown' && m !== normLocked && !knownModels.includes(m)) {
            knownModels.push(m);
          }
        }
      }
      for (const key of [
        ...Object.keys(meterState.customCaps || {}),
        ...Object.keys(meterState.learnedCaps || {}),
      ]) {
        const parts = key.split('::');
        const m = normalizeModelSlug(parts[1]);
        if (m !== 'unknown' && m !== normLocked && !knownModels.includes(m)) {
          knownModels.push(m);
        }
      }

      for (const id of knownModels) {
        const isLocked = lockedToday.has(id);
        byId.set(id, {
          id,
          label: isLocked ? `${id} (locked today)` : id,
          lockedToday: isLocked,
        });
      }
    }

    // Prefer non-locked models first
    const choices = Array.from(byId.values()).sort(
      (a, b) => Number(a.lockedToday) - Number(b.lockedToday)
    );
    return { choices, usedFallbackList };
  }

  private syncTemplateHint(): void {
    if (!this.customHintEl) return;
    const hasOverride = hasTemplateOverride(
      this.selectedTemplate,
      this.settings.customTemplate,
      this.settings.templateOverrides
    );
    if (this.selectedTemplate === 'universal') {
      this.customHintEl.textContent = hasOverride
        ? 'Full-Chat Memory Transfer (custom override saved).'
        : 'Full-Chat Memory Transfer — 6-section brief inside a 4-backtick fenced markdown block.';
    } else if (this.selectedTemplate === 'coding') {
      this.customHintEl.textContent = hasOverride
        ? 'Full-Chat Engineering Memory Transfer (custom override saved).'
        : 'Full-Chat Memory Transfer — repo paths, commits, invariants, tests & IDE habits.';
    } else {
      this.customHintEl.textContent = hasOverride
        ? 'Uses your saved Custom template override.'
        : 'No custom template saved yet — defaults to Universal Full-Chat Memory Transfer.';
    }
  }

  private syncEditorState(): void {
    const templateId = this.selectedTemplate;
    const saved = getBaseTemplate(
      templateId,
      this.settings.customTemplate,
      this.settings.templateOverrides
    ).trim();
    const factory = getFactoryTemplate(templateId).trim();
    const hasOverride = hasTemplateOverride(
      templateId,
      this.settings.customTemplate,
      this.settings.templateOverrides
    );
    const editorText = (this.editorEl?.value ?? saved).trim();
    const isDirty = editorText !== saved;
    const matchesFactory = !hasOverride && editorText === factory;

    if (this.editorBadgeEl) {
      this.editorBadgeEl.classList.toggle('is-dirty', isDirty);
      this.editorBadgeEl.classList.toggle('is-override', !isDirty && hasOverride);
      this.editorBadgeEl.textContent = isDirty
        ? 'Unsaved edit'
        : hasOverride
          ? 'Override'
          : 'Default';
    }

    if (this.editorStatusEl) {
      this.editorStatusEl.classList.toggle('is-dirty', isDirty);
      this.editorStatusEl.classList.toggle(
        'is-saved',
        !isDirty && this.editorFlashKind === 'saved'
      );
      this.editorStatusEl.classList.toggle(
        'is-override',
        !isDirty && !this.editorFlashMessage && hasOverride
      );

      if (this.editorFlashMessage && !isDirty) {
        this.editorStatusEl.textContent = this.editorFlashMessage;
      } else if (isDirty && editorText.length === 0) {
        this.editorStatusEl.textContent = 'Cannot save empty prompt — Reset to Default to revert.';
      } else if (isDirty) {
        this.editorStatusEl.textContent = 'Unsaved edit (used for this run)';
      } else if (hasOverride) {
        this.editorStatusEl.textContent = 'Override saved';
      } else if (templateId === 'custom') {
        this.editorStatusEl.textContent = 'Using Universal default';
      } else {
        this.editorStatusEl.textContent = 'Using factory default';
      }
    }

    if (this.editorSaveBtn) {
      this.editorSaveBtn.disabled = !isDirty || editorText.length === 0;
    }
    if (this.editorResetBtn) {
      this.editorResetBtn.disabled = matchesFactory;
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
      this.progressBars = Array.from({ length: TOTAL_STEPS }, () =>
        h('div', { className: 'aispp-handoff-step-bar' })
      );
      this.progressStepEl = h('div', { className: 'aispp-handoff-progress-msg' });

      // Live mid-run Auto-send toggle (visible during steps 1–4 and limit-hit)
      const liveToggleId = 'aispp-handoff-live-autosend';
      const initialAutoSend = this.activeRun?.autoSend ?? Boolean(this.settings.autoSend);
      this.progressAutoSendStatusEl = h(
        'span',
        {
          className: `aispp-handoff-live-toggle-status${initialAutoSend ? ' is-on' : ''}`,
        },
        initialAutoSend ? 'Will auto-send' : 'Will paste for review'
      );
      this.progressAutoSendInput = h('input', {
        id: liveToggleId,
        type: 'checkbox',
        role: 'switch',
        className: 'aispp-switch',
        checked: initialAutoSend,
        'aria-checked': String(initialAutoSend),
        onChange: (e: Event) => {
          this.handleLiveAutoSendToggle((e.target as HTMLInputElement).checked);
        },
      });
      this.progressAutoSendRow = h(
        'div',
        { className: 'aispp-handoff-live-toggle' },
        h(
          'div',
          { className: 'aispp-handoff-live-toggle-copy' },
          h(
            'label',
            { className: 'aispp-handoff-live-toggle-label', for: liveToggleId },
            'Auto-send in new chat'
          ),
          this.progressAutoSendStatusEl
        ),
        this.progressAutoSendInput
      );

      // Dedicated limit-hit recovery panel
      const fallbackSelectId = 'aispp-handoff-fallback-select';
      this.progressLimitDetailEl = h('div', { className: 'aispp-handoff-limit-detail' });
      this.progressFallbackSelect = h('select', {
        id: fallbackSelectId,
        className: 'aispp-select aispp-handoff-fallback-select',
        'aria-label': 'Fallback model',
      });
      this.progressLimitErrorEl = h('div', {
        className: 'aispp-handoff-limit-error',
        hidden: true,
      });
      this.progressSwitchRetryBtn = h(
        'button',
        {
          type: 'button',
          className: 'aispp-btn aispp-btn-sm aispp-btn-primary',
          onClick: () => {
            void this.handleSwitchAndRetry();
          },
        },
        'Switch & Retry'
      );
      this.progressRetryCurrentBtn = h(
        'button',
        {
          type: 'button',
          className: 'aispp-btn aispp-btn-sm',
          onClick: () => {
            void this.handleRetryCurrent();
          },
        },
        'Retry Current'
      );
      this.progressLimitBox = h(
        'div',
        { className: 'aispp-handoff-limit-box', hidden: true },
        this.progressLimitDetailEl,
        h(
          'div',
          { className: 'aispp-handoff-limit-field' },
          h(
            'label',
            { className: 'aispp-handoff-limit-field-label', for: fallbackSelectId },
            'Fallback model'
          ),
          this.progressFallbackSelect
        ),
        this.progressLimitErrorEl,
        h(
          'div',
          { className: 'aispp-handoff-limit-actions' },
          this.progressRetryCurrentBtn,
          this.progressSwitchRetryBtn
        )
      );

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

      this.progressNavNowBtn = h(
        'button',
        {
          type: 'button',
          className: 'aispp-btn aispp-btn-sm',
          hidden: true,
          onClick: () => {
            this.renameAbort?.abort();
            this.saveWaitResolve?.('skip');
          },
        },
        'Navigate Now'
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
        this.progressLimitBox,
        this.progressAutoSendRow,
        h(
          'div',
          { className: 'aispp-handoff-progress-actions' },
          this.progressCopyBtn,
          this.progressNavNowBtn,
          this.progressCancelBtn
        )
      );

      ctx.ui.mountFloatingPanel(PROGRESS_PANEL_ID, panel);
      this.startProgressTimer();
    }

    if (this.progressTitleEl) {
      this.progressTitleEl.textContent = '↪ Handoff in progress';
    }
    if (this.progressLimitBox) {
      this.progressLimitBox.hidden = true;
    }
    if (this.progressAutoSendRow) {
      this.progressAutoSendRow.hidden = step >= 5;
    }
    this.syncLiveAutoSendControl(this.activeRun?.autoSend ?? Boolean(this.settings.autoSend));
    if (this.progressCancelBtn) {
      this.progressCancelBtn.textContent = 'Cancel';
      this.progressCancelBtn.className = 'aispp-btn aispp-btn-sm aispp-btn-danger';
    }
    this.progressBars.forEach((bar, idx) => {
      const n = idx + 1;
      bar.classList.toggle('is-done', n < step);
      bar.classList.toggle('is-active', n === step);
      bar.classList.remove('is-error');
    });
    if (this.progressStepEl) {
      this.progressStepEl.textContent = `${step}/${TOTAL_STEPS} • ${message ?? STEP_LABELS[step] ?? ''}`;
    }
    if (this.progressCopyBtn) {
      this.progressCopyBtn.hidden = !this.lastExtractedBrief;
    }
    if (this.progressNavNowBtn) {
      this.progressNavNowBtn.hidden = !(step === 4 && this.waitingForSave);
    }
  }

  private startProgressTimer(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    this.stopProgressTimer();
    this.progressTimerId = ctx.timers.setInterval(() => {
      if (this.progressElapsedEl) {
        const sec = Math.max(0, Math.floor((Date.now() - this.progressStartMs) / 1000));
        this.progressElapsedEl.textContent = `${sec}s`;
      }
    }, 1000);
  }

  private async showLimitHitState(limitHit: QuotaLimitHitEvent): Promise<void> {
    const ctx = this.ctx;
    const run = this.activeRun;
    const signal = this.activeAbort?.signal;
    if (!ctx || !run || !signal || signal.aborted) return;

    run.inLimitRecovery = true;
    this.showProgressPanel(2);
    this.stopProgressTimer();

    const modelLabel =
      limitHit.modelId && limitHit.modelId !== 'unknown' ? limitHit.modelId : run.modelId;
    const hasModel = Boolean(modelLabel && modelLabel !== 'unknown');
    const isDaily = limitHit.kind === 'daily';

    if (this.progressTitleEl) {
      this.progressTitleEl.textContent = isDaily
        ? hasModel
          ? `🔒 Daily limit hit on ${modelLabel}`
          : '🔒 Daily limit hit'
        : hasModel
          ? `⚠ Rate limit hit on ${modelLabel}`
          : '⚠ Rate limit hit';
    }

    this.progressBars.forEach((bar, idx) => {
      const n = idx + 1;
      bar.classList.toggle('is-done', n < 2);
      bar.classList.remove('is-active');
      bar.classList.toggle('is-error', n === 2);
    });

    const resetPart = limitHit.resetText ? `Resets in ${limitHit.resetText}` : '';
    const summaryText = isDaily
      ? resetPart
        ? `Daily quota reached — ${resetPart}. Pick a fallback model to continue.`
        : 'Daily quota reached for this model. Pick a fallback model to continue.'
      : resetPart
        ? `Temporary rate limit hit (${resetPart}). Retry or switch to another model.`
        : 'Rate limit hit on this turn. Switch models or retry when ready.';

    if (this.progressStepEl) {
      this.progressStepEl.textContent = summaryText;
    }
    if (this.progressLimitBox) {
      this.progressLimitBox.hidden = false;
    }
    if (this.progressLimitDetailEl) {
      const conciseReason = limitHit.message.replace(/\s+/g, ' ').trim().slice(0, 180);
      this.progressLimitDetailEl.textContent = conciseReason || summaryText;
    }
    if (this.progressAutoSendRow) {
      this.progressAutoSendRow.hidden = false;
    }
    if (this.progressCopyBtn) {
      this.progressCopyBtn.hidden = true;
    }
    if (this.progressNavNowBtn) {
      this.progressNavNowBtn.hidden = true;
    }
    if (this.progressCancelBtn) {
      this.progressCancelBtn.textContent = 'Cancel';
      this.progressCancelBtn.className = 'aispp-btn aispp-btn-sm aispp-btn-danger';
    }

    this.setLimitErrorText('');
    this.setLimitButtonsDisabled(true);

    if (this.progressFallbackSelect) {
      clearChildren(this.progressFallbackSelect);
      this.progressFallbackSelect.appendChild(
        h('option', { value: '' }, 'Loading available models…')
      );
      this.progressFallbackSelect.disabled = true;
    }

    const { choices, usedFallbackList } = await this.loadFallbackModelChoices(
      hasModel ? modelLabel : 'unknown',
      limitHit.kind,
      signal
    );
    if (signal.aborted || this.activeRun !== run) return;

    if (this.progressFallbackSelect) {
      clearChildren(this.progressFallbackSelect);
      if (choices.length === 0) {
        this.progressFallbackSelect.appendChild(
          h('option', { value: '' }, 'No fallback models found')
        );
        this.progressFallbackSelect.disabled = true;
        this.setLimitErrorText(
          'Could not read available models from AI Studio. Switch models manually in the sidebar, then click Retry Current.'
        );
      } else {
        for (const ch of choices) {
          this.progressFallbackSelect.appendChild(h('option', { value: ch.id }, ch.label));
        }
        this.progressFallbackSelect.value = choices[0].id;
        this.progressFallbackSelect.disabled = false;
        if (usedFallbackList) {
          this.setLimitErrorText(
            'Model menu could not be inspected — showing known models from Usage Meter.'
          );
        }
      }
    }

    this.limitActionBusy = false;
    if (this.progressRetryCurrentBtn) {
      this.progressRetryCurrentBtn.disabled = false;
    }
    if (this.progressSwitchRetryBtn) {
      this.progressSwitchRetryBtn.disabled = choices.length === 0;
    }
  }

  private setLimitErrorText(msg: string): void {
    if (!this.progressLimitErrorEl) return;
    this.progressLimitErrorEl.textContent = msg;
    this.progressLimitErrorEl.hidden = !msg;
  }

  private setLimitButtonsDisabled(disabled: boolean): void {
    if (this.progressSwitchRetryBtn) this.progressSwitchRetryBtn.disabled = disabled;
    if (this.progressRetryCurrentBtn) this.progressRetryCurrentBtn.disabled = disabled;
  }

  private async handleSwitchAndRetry(): Promise<void> {
    const ctx = this.ctx;
    const run = this.activeRun;
    const ac = this.activeAbort;
    if (!ctx || !run || !ac || ac.signal.aborted || this.limitActionBusy) return;

    const targetModel = this.progressFallbackSelect?.value?.trim() || '';
    if (!targetModel) {
      this.setLimitErrorText(
        'Select a fallback model first, or switch manually and click Retry Current.'
      );
      return;
    }

    this.limitActionBusy = true;
    this.setLimitButtonsDisabled(true);
    this.setLimitErrorText('');
    if (this.progressStepEl) {
      this.progressStepEl.textContent = `Switching to ${targetModel}…`;
    }

    try {
      await ctx.adapter.actions.dismissQuotaModal?.();
      if (ac.signal.aborted) return;

      const switched = await ctx.adapter.actions.switchModel?.(targetModel, {
        signal: ac.signal,
      });
      if (ac.signal.aborted) return;

      if (!switched) {
        this.setLimitErrorText(
          `Could not switch to ${targetModel}. Please switch manually in AI Studio, then click Retry Current.`
        );
        this.limitActionBusy = false;
        this.setLimitButtonsDisabled(false);
        return;
      }

      run.modelId = normalizeModelSlug(targetModel);
      await this.resumeRunAfterRecovery(ctx, ac, targetModel);
    } catch (err) {
      if (!ac.signal.aborted) {
        this.setLimitErrorText(
          `Switch failed: ${err instanceof Error ? err.message : String(err)}`
        );
        this.limitActionBusy = false;
        this.setLimitButtonsDisabled(false);
      }
    }
  }

  private async handleRetryCurrent(): Promise<void> {
    const ctx = this.ctx;
    const run = this.activeRun;
    const ac = this.activeAbort;
    if (!ctx || !run || !ac || ac.signal.aborted || this.limitActionBusy) return;

    this.limitActionBusy = true;
    this.setLimitButtonsDisabled(true);
    this.setLimitErrorText('');

    try {
      await ctx.adapter.actions.dismissQuotaModal?.();
      if (ac.signal.aborted) return;

      const currentModel = normalizeModelSlug(
        ctx.adapter.selectors.readModelForMeter?.('unknown') || run.modelId
      );
      if (currentModel !== 'unknown') {
        run.modelId = currentModel;
      }
      await this.resumeRunAfterRecovery(ctx, ac, run.modelId);
    } catch (err) {
      if (!ac.signal.aborted) {
        this.setLimitErrorText(
          `Retry failed: ${err instanceof Error ? err.message : String(err)}`
        );
        this.limitActionBusy = false;
        this.setLimitButtonsDisabled(false);
      }
    }
  }

  private async resumeRunAfterRecovery(
    ctx: PluginContext<HandoffWorkflowSettings>,
    ac: AbortController,
    modelId: string
  ): Promise<void> {
    const run = this.activeRun;
    if (!run || ac.signal.aborted) return;

    const turnsBefore = ctx.adapter.actions.getModelTurns();
    const rerunReplacesLast =
      Boolean(run.lastFailedTurnEl) &&
      turnsBefore.length > 0 &&
      turnsBefore[turnsBefore.length - 1] === run.lastFailedTurnEl;
    run.initialTurnCount = rerunReplacesLast
      ? Math.max(0, turnsBefore.length - 1)
      : turnsBefore.length;
    run.initialLastTurnEl = rerunReplacesLast
      ? turnsBefore.length >= 2
        ? turnsBefore[turnsBefore.length - 2]
        : null
      : turnsBefore.length > 0
        ? turnsBefore[turnsBefore.length - 1]
        : null;
    run.limitHit = null;
    run.inLimitRecovery = false;

    // Snapshot any remaining stale banners (e.g. bottom upgrade banner from the previous locked model)
    this.snapshotPreExistingAlerts();

    this.rpcCapturedRawText = '';
    this.rpcCaptureActive = true;
    this.sawGenerateComplete = false;
    this.saveWaitActive = true;
    this.sawSaveAfterGenerate = false;
    this.waitingForSave = false;

    const chatId = ctx.adapter.selectors.getCurrentChatId?.() ?? '';
    ctx.bus.emit('aistudio:generation-attempt', {
      chatId,
      modelId: modelId !== 'unknown' ? modelId : undefined,
      source: 'rerun',
    });

    const retried =
      (await ctx.adapter.actions.rerunLastTurn?.({
        turnEl: run.lastFailedTurnEl,
        fallbackPromptText: run.promptText,
        signal: ac.signal,
      })) ?? false;
    if (ac.signal.aborted) return;

    if (!retried) {
      run.inLimitRecovery = true;
      this.setLimitErrorText(
        'Could not rerun or resubmit automatically. Click Rerun in AI Studio or try again.'
      );
      this.limitActionBusy = false;
      this.setLimitButtonsDisabled(false);
      return;
    }

    this.limitActionBusy = false;
    this.startProgressTimer();
    await this.continueFromWaitStep(ctx, ac);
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
    if (this.progressLimitBox) {
      this.progressLimitBox.hidden = true;
    }
    if (this.progressAutoSendRow) {
      this.progressAutoSendRow.hidden = true;
    }
    if (this.progressNavNowBtn) {
      this.progressNavNowBtn.hidden = true;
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
    this.progressAutoSendRow = null;
    this.progressAutoSendInput = null;
    this.progressAutoSendStatusEl = null;
    this.progressLimitBox = null;
    this.progressLimitDetailEl = null;
    this.progressFallbackSelect = null;
    this.progressLimitErrorEl = null;
    this.progressSwitchRetryBtn = null;
    this.progressRetryCurrentBtn = null;
    this.progressCopyBtn = null;
    this.progressNavNowBtn = null;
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
    this.stepAbort?.abort();
    this.stepAbort = null;
    this.renameAbort?.abort();
    this.renameAbort = null;
    this.activeAbort?.abort();
    this.activeAbort = null;
    this.activeRun = null;
    this.limitActionBusy = false;
    this.rpcCaptureActive = false;
    this.sawGenerateComplete = false;
    this.saveWaitActive = false;
    this.waitingForSave = false;
    this.renameSaveWaitActive = false;
    this.sawSaveAfterRename = false;
    this.saveWaitResolve?.('aborted');
    this.saveWaitResolve = null;
    this.hideProgressPanel();
    if (showToast && hadActive && this.ctx) {
      this.ctx.ui.toast('Handoff cancelled', { level: 'info', durationMs: 2400 });
    }
  }

  private async waitForSaveSignal(
    ctx: PluginContext<HandoffWorkflowSettings>,
    signal: AbortSignal,
    opts: { timeoutMs: number; alreadySaved: () => boolean }
  ): Promise<'saved' | 'skip' | 'timeout' | 'aborted'> {
    if (signal.aborted) return 'aborted';
    if (opts.alreadySaved()) {
      return 'saved';
    }
    return await new Promise<'saved' | 'skip' | 'timeout' | 'aborted'>((resolve) => {
      let finished = false;
      const done = (reason: 'saved' | 'skip' | 'timeout' | 'aborted') => {
        if (finished) return;
        finished = true;
        ctx.timers.clearTimeout(timeoutId);
        signal.removeEventListener('abort', onAbort);
        if (this.saveWaitResolve === done) {
          this.saveWaitResolve = null;
        }
        resolve(reason);
      };
      const onAbort = () => done('aborted');
      const timeoutId = ctx.timers.setTimeout(() => done('timeout'), opts.timeoutMs);
      this.saveWaitResolve = done;
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  private async waitForSaveSettle(
    ctx: PluginContext<HandoffWorkflowSettings>,
    signal: AbortSignal
  ): Promise<'saved' | 'skip' | 'timeout' | 'aborted'> {
    if (signal.aborted) return 'aborted';
    return await new Promise<'saved' | 'skip' | 'timeout' | 'aborted'>((resolve) => {
      let finished = false;
      const done = (reason: 'saved' | 'skip' | 'timeout' | 'aborted') => {
        if (finished) return;
        finished = true;
        ctx.timers.clearTimeout(timerId);
        signal.removeEventListener('abort', onAbort);
        if (this.saveWaitResolve === done) {
          this.saveWaitResolve = null;
        }
        resolve(reason);
      };
      const onAbort = () => done('aborted');
      const timerId = ctx.timers.setTimeout(() => done('timeout'), SAVE_SETTLE_MS);
      this.saveWaitResolve = done;
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  private async waitForChatSave(
    ctx: PluginContext<HandoffWorkflowSettings>,
    signal: AbortSignal
  ): Promise<'saved' | 'skip' | 'timeout' | 'aborted'> {
    if (signal.aborted) return 'aborted';
    this.waitingForSave = true;
    this.showProgressPanel(4);

    try {
      const settledReason = await this.waitForSaveSignal(ctx, signal, {
        timeoutMs: SAVE_WAIT_TIMEOUT_MS,
        alreadySaved: () => this.sawSaveAfterGenerate,
      });

      if (settledReason === 'aborted' || signal.aborted) return 'aborted';

      if (settledReason === 'saved') {
        const settleRes = await this.waitForSaveSettle(ctx, signal);
        return settleRes === 'aborted' || signal.aborted ? 'aborted' : settleRes === 'skip' ? 'skip' : 'saved';
      }

      return settledReason;
    } finally {
      this.waitingForSave = false;
      this.saveWaitResolve = null;
      if (this.progressNavNowBtn) {
        this.progressNavNowBtn.hidden = true;
      }
    }
  }

  private async maybeRenameCurrentChat(
    ctx: PluginContext<HandoffWorkflowSettings>,
    signal: AbortSignal
  ): Promise<void> {
    if (signal.aborted || !this.settings.renameCurrentChat) return;
    if (typeof ctx.adapter.actions.renameCurrentChat !== 'function') return;

    const { prefix, usedFallback } = resolveEffectiveRenamePrefix(this.settings.renamePrefix);
    if (usedFallback) {
      ctx.ui.toast(`Empty rename prefix — using "${DEFAULT_RENAME_PREFIX.trim()}"`, {
        level: 'warn',
        durationMs: 2600,
      });
    }

    const renameAc = ctx.timers.createAbortController();
    this.renameAbort = renameAc;
    const forwardAbort = () => renameAc.abort();
    signal.addEventListener('abort', forwardAbort, { once: true });

    this.waitingForSave = true;
    this.renameSaveWaitActive = true;
    this.sawSaveAfterRename = false;
    this.showProgressPanel(4, 'Renaming current chat…');

    try {
      const result = await ctx.adapter.actions.renameCurrentChat(prefix, renameAc.signal);
      if (signal.aborted || renameAc.signal.aborted) return;

      if (result.status === 'renamed') {
        const renameSaveReason = await this.waitForSaveSignal(ctx, renameAc.signal, {
          timeoutMs: RENAME_SAVE_WAIT_TIMEOUT_MS,
          alreadySaved: () => this.sawSaveAfterRename,
        });
        if (signal.aborted || renameAc.signal.aborted || renameSaveReason === 'skip') return;
        if (renameSaveReason === 'saved') {
          await this.waitForSaveSettle(ctx, renameAc.signal);
        }
        return;
      }

      if (result.status === 'skipped') {
        if (result.reason === 'already-prefixed') {
          ctx.ui.toast('Chat title already prefixed — kept as-is', {
            level: 'info',
            durationMs: 2200,
          });
        } else if (result.reason === 'no-title-button') {
          ctx.ui.toast('Skipped chat rename (no editable title found)', {
            level: 'info',
            durationMs: 2200,
          });
        } else if (result.reason === 'empty-title') {
          ctx.ui.toast('Skipped chat rename (empty title)', {
            level: 'info',
            durationMs: 2200,
          });
        }
        return;
      }

      // Failed rename must NEVER block or break the handoff
      ctx.logger.warn('Current chat rename failed during handoff:', result);
      ctx.ui.toast('Could not rename current chat — continuing handoff', {
        level: 'warn',
        durationMs: 2800,
      });
    } catch (err) {
      if (!signal.aborted && !renameAc.signal.aborted) {
        ctx.logger.warn('Current chat rename threw during handoff:', err);
        ctx.ui.toast('Could not rename current chat — continuing handoff', {
          level: 'warn',
          durationMs: 2800,
        });
      }
    } finally {
      signal.removeEventListener('abort', forwardAbort);
      if (this.renameAbort === renameAc) {
        this.renameAbort = null;
      }
      this.renameSaveWaitActive = false;
      this.sawSaveAfterRename = false;
      this.waitingForSave = false;
      this.saveWaitResolve = null;
      if (this.progressNavNowBtn) {
        this.progressNavNowBtn.hidden = true;
      }
    }
  }

  private async runWorkflow(opts: {
    templateId: HandoffTemplateId;
    customNote: string;
    autoSend: boolean;
    overrideText?: string;
    draftChatKey?: string;
  }): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;

    this.cancelWorkflow(false);
    const ac = ctx.timers.createAbortController();
    this.activeAbort = ac;
    const signal = ac.signal;
    this.lastExtractedBrief = '';

    const sourceTitle = ctx.adapter.selectors.getCurrentChatTitle();
    const sourceId = this.getCurrentPromptId();
    const sourceCleanTitle = stripTransferPrefix(sourceTitle, this.settings.renamePrefix);
    const timeoutMs = Math.max(15, Number(this.settings.timeoutSeconds) || 180) * 1000;
    const promptText = buildHandoffPrompt({
      templateId: opts.templateId,
      customTemplate: this.settings.customTemplate,
      templateOverrides: this.settings.templateOverrides,
      overrideText: opts.overrideText,
      customNote: opts.customNote,
    });

    const initialTurns = ctx.adapter.actions.getModelTurns();
    const activeModel = normalizeModelSlug(ctx.adapter.selectors.readModelForMeter?.('unknown'));
    const chatId = ctx.adapter.selectors.getCurrentChatId?.() ?? '';

    this.activeRun = {
      templateId: opts.templateId,
      customNote: opts.customNote,
      overrideText: opts.overrideText,
      promptText,
      sourceId,
      sourceTitle,
      sourceCleanTitle,
      autoSend: opts.autoSend,
      timeoutMs,
      initialTurnCount: initialTurns.length,
      initialLastTurnEl: initialTurns.length > 0 ? initialTurns[initialTurns.length - 1] : null,
      modelId: activeModel,
      limitHit: null,
      lastFailedTurnEl: null,
      inLimitRecovery: false,
    };

    try {
      // Snapshot pre-existing stale banners before submitting
      this.snapshotPreExistingAlerts();

      // Step 1: Send handoff prompt
      this.showProgressPanel(1);
      this.rpcCapturedRawText = '';
      this.rpcCaptureActive = true;
      this.sawGenerateComplete = false;
      this.saveWaitActive = true;
      this.sawSaveAfterGenerate = false;
      this.waitingForSave = false;

      const wrote = await ctx.adapter.actions.setPromptText(promptText);
      if (signal.aborted) return;
      if (!wrote) {
        ctx.ui.toast('Could not locate prompt input box for handoff.', { level: 'error' });
        this.cleanupFinishedRun(ac, false);
        return;
      }

      // Workflow has actually started — clear the temporary modal draft for this chat
      const clearKey = opts.draftChatKey ?? resolveModalDraftChatKey(sourceId);
      if (this.activeDraftChatKey === clearKey) {
        this.draftUnsavedPreviewEdits = {};
        this.draftCustomTemplateText = '';
        this.draftDirty = false;
        this.hasActiveDraftInStorage = false;
        if (this.noteEl) this.noteEl.value = '';
        this.syncNoteDraftControls();
      }
      await clearModalDraftForChat(ctx.storage, clearKey);
      if (signal.aborted) return;

      ctx.bus.emit('aistudio:generation-attempt', {
        chatId,
        modelId: activeModel !== 'unknown' ? activeModel : undefined,
        source: 'programmatic',
      });

      const submitted = await ctx.adapter.actions.submitPrompt({ signal });
      if (signal.aborted) return;
      if (!submitted) {
        ctx.ui.toast('Could not submit handoff prompt.', { level: 'error' });
        this.cleanupFinishedRun(ac, false);
        return;
      }

      await this.continueFromWaitStep(ctx, ac);
    } catch (err) {
      if (!signal.aborted) {
        ctx.logger.error('Handoff workflow error:', err);
        ctx.ui.toast(
          `Handoff failed: ${err instanceof Error ? err.message : String(err)}`,
          { level: 'error', durationMs: 4500 }
        );
      }
      this.cleanupFinishedRun(ac, false);
    }
  }

  private cleanupFinishedRun(ac: AbortController, keepPanelVisible: boolean): void {
    this.stepAbort?.abort();
    this.stepAbort = null;
    this.renameAbort?.abort();
    this.renameAbort = null;
    this.rpcCaptureActive = false;
    this.sawGenerateComplete = false;
    this.saveWaitActive = false;
    this.waitingForSave = false;
    this.renameSaveWaitActive = false;
    this.sawSaveAfterRename = false;
    this.saveWaitResolve = null;
    if (this.activeAbort === ac) {
      if (!keepPanelVisible) {
        this.activeAbort = null;
        this.activeRun = null;
        this.hideProgressPanel();
      } else if (!this.activeRun?.inLimitRecovery) {
        // Extraction error panel stays visible until dismissed, but run is no longer active
        this.activeAbort = null;
        this.activeRun = null;
      }
    }
  }

  private async continueFromWaitStep(
    ctx: PluginContext<HandoffWorkflowSettings>,
    ac: AbortController
  ): Promise<void> {
    const signal = ac.signal;
    const run = this.activeRun;
    if (!run || signal.aborted) return;

    let keepPanelVisible = false;

    const resolveLatestNewTurn = (preferred: Element | null): Element | null => {
      if (preferred) return preferred;
      const turns = ctx.adapter.actions.getModelTurns();
      if (turns.length === 0) return null;
      const latest = turns[turns.length - 1];
      if (turns.length > run.initialTurnCount || latest !== run.initialLastTurnEl) {
        return latest;
      }
      return null;
    };

    const readTurnTextSnapshot = (turnEl: Element | null): string => {
      if (!turnEl) return '';
      if (typeof ctx.adapter.selectors.extractResponseMarkdown === 'function') {
        return ctx.adapter.selectors.extractResponseMarkdown(turnEl);
      }
      if (typeof ctx.adapter.selectors.extractCleanResponse === 'function') {
        return ctx.adapter.selectors.extractCleanResponse(turnEl, { raw: true });
      }
      return '';
    };

    const deadlineMs = Date.now() + run.timeoutMs;
    const maxExtractAttempts = 5;

    try {
      let brief = '';
      let streamRes: { completed: boolean; turnEl: Element | null; text: string } = {
        completed: false,
        turnEl: null,
        text: '',
      };

      for (let attempt = 0; attempt < maxExtractAttempts; attempt++) {
        const remainingTimeoutMs = Math.max(1000, deadlineMs - Date.now());
        this.rpcCaptureActive = true;

        // Step 2: Wait for stream completion (interruptible immediately by quota:limit-hit)
        this.showProgressPanel(2);

        const stepAc = ctx.timers.createAbortController();
        this.stepAbort = stepAc;
        const forwardAbort = () => stepAc.abort();
        signal.addEventListener('abort', forwardAbort, { once: true });

        try {
          // If a quota limit already arrived before wait began, skip straight to limit handling
          if (run.limitHit) {
            streamRes = { completed: false, turnEl: null, text: '' };
          } else {
            streamRes = await ctx.adapter.actions.waitForStreamComplete({
              timeoutMs: remainingTimeoutMs,
              settleMs: STREAM_SETTLE_MS,
              footerFallbackMs: STREAM_FOOTER_FALLBACK_MS,
              initialTurnCount: run.initialTurnCount,
              initialLastTurnEl: run.initialLastTurnEl,
              shouldInterrupt: (turnEl) => Boolean(run.limitHit || this.detectFreshLimitHit(turnEl)),
              signal: stepAc.signal,
            });
          }
        } finally {
          signal.removeEventListener('abort', forwardAbort);
          if (this.stepAbort === stepAc) {
            this.stepAbort = null;
          }
        }

        if (signal.aborted) return;

        // If a transient rate-limit fired first, allow a brief 200ms beat for a simultaneous daily toast/modal to upgrade it
        if (run.limitHit && run.limitHit.kind !== 'daily') {
          const okWait = await abortableDelay(ctx, 200, signal);
          if (!okWait || signal.aborted) return;
        }

        // Check for quota/rate-limit or error-only turn BEFORE extraction
        const preExtractLimit = this.detectFreshLimitHit(streamRes.turnEl);
        if (preExtractLimit) {
          keepPanelVisible = true;
          this.rpcCaptureActive = false;
          this.saveWaitActive = false;
          await this.showLimitHitState(preExtractLimit);
          return;
        }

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
        while (!this.rpcCapturedRawText && !run.limitHit && Date.now() - rpcWaitStart < 600) {
          const okDelay = await abortableDelay(ctx, 100, signal);
          if (!okDelay || signal.aborted) return;
        }

        const lateLimit = this.detectFreshLimitHit(streamRes.turnEl);
        if (lateLimit) {
          keepPanelVisible = true;
          this.rpcCaptureActive = false;
          this.saveWaitActive = false;
          await this.showLimitHitState(lateLimit);
          return;
        }

        const extractedTurn = resolveLatestNewTurn(streamRes.turnEl);
        const beforeDomText = readTurnTextSnapshot(extractedTurn);
        const beforeRpcLen = this.rpcCapturedRawText.length;

        brief = ctx.adapter.actions.getLastResponseMarkdown({
          preferredRawMarkdown: this.rpcCapturedRawText,
        });
        const beforeBriefLen = brief.length;

        // Final 400ms post-extraction re-check: verify generation is still idle and text did not grow
        const hasLiveVerifySignals =
          typeof ctx.adapter.selectors.isGenerating === 'function' || extractedTurn !== null;
        if (hasLiveVerifySignals) {
          let sawActiveDuringVerify = ctx.adapter.selectors.isGenerating?.() === true;
          if (!sawActiveDuringVerify) {
            const halfWait = Math.floor(POST_EXTRACT_VERIFY_MS / 2);
            const okHalf = await abortableDelay(ctx, halfWait, signal);
            if (!okHalf || signal.aborted) return;
            if (ctx.adapter.selectors.isGenerating?.() === true) {
              sawActiveDuringVerify = true;
            } else {
              const okRest = await abortableDelay(ctx, POST_EXTRACT_VERIFY_MS - halfWait, signal);
              if (!okRest || signal.aborted) return;
              if (ctx.adapter.selectors.isGenerating?.() === true) {
                sawActiveDuringVerify = true;
              }
            }
          }

          if (signal.aborted) return;

          const afterTurn = resolveLatestNewTurn(null) ?? extractedTurn;
          const afterDomText = readTurnTextSnapshot(afterTurn);
          const afterBrief = ctx.adapter.actions.getLastResponseMarkdown({
            preferredRawMarkdown: this.rpcCapturedRawText,
          });
          const textGrew =
            afterDomText.length > beforeDomText.length ||
            afterBrief.length > beforeBriefLen ||
            this.rpcCapturedRawText.length > beforeRpcLen ||
            (afterTurn !== null && extractedTurn !== null && afterTurn !== extractedTurn);

          if ((sawActiveDuringVerify || textGrew) && attempt + 1 < maxExtractAttempts && Date.now() < deadlineMs) {
            ctx.logger.info(
              'Handoff post-extraction re-check detected active streaming or text growth — waiting to re-extract.'
            );
            continue;
          }
          brief = afterBrief;
        }

        break;
      }

      this.rpcCaptureActive = false;

      const check = validateHandoffBrief(brief);
      if (!check.ok) {
        const turns = ctx.adapter.actions.getModelTurns();
        const lastTurn = turns.length > 0 ? turns[turns.length - 1] : null;
        const turnLimit = this.detectFreshLimitHit(lastTurn);
        if (turnLimit) {
          keepPanelVisible = true;
          this.saveWaitActive = false;
          await this.showLimitHitState(turnLimit);
          return;
        }

        const hasNativeCopy = ctx.adapter.selectors.hasCodeBlockCopyButton(lastTurn);
        ctx.logger.warn('Handoff extraction failed sanity guard:', {
          reason: check.reason,
          length: brief.trim().length,
          hasNativeCopy,
          usedRpc: Boolean(this.rpcCapturedRawText),
        });
        ctx.health.reportAnomaly({
          id: 'handoff-workflow:extraction-failed',
          source: 'handoff-workflow',
          category: 'plugin',
          severity: 'warn',
          message: `Handoff brief extraction failed (${check.reason})`,
          details: `extractedChars=${brief.trim().length}, usedRpc=${Boolean(this.rpcCapturedRawText)}, hasNativeCopy=${hasNativeCopy}`,
        });
        keepPanelVisible = true;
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
        sourceTitle: run.sourceTitle,
        templateId: run.templateId,
      };
      const updatedHistory = await appendHandoffHistory(ctx.storage, historyEntry);
      this.historyCache = updatedHistory;
      this.invalidateSearchIndex();
      if (signal.aborted) return;

      // Step 4: Wait for AI Studio Drive autosave (UpdatePrompt) before navigating away
      const saveReason = await this.waitForChatSave(ctx, signal);
      if (saveReason === 'aborted' || signal.aborted) return;

      // Optional: prefix current chat title before leaving (non-blocking, skipped on Navigate Now)
      if (saveReason !== 'skip' && this.settings.renameCurrentChat) {
        await this.maybeRenameCurrentChat(ctx, signal);
        if (signal.aborted) return;
      }

      this.showProgressPanel(
        5,
        copied
          ? 'Brief copied & saved — opening new chat…'
          : 'Brief saved — opening new chat…'
      );

      // Step 5: Persist pendingHandoff with live autoSend preference and 2-minute TTL, then navigate
      const pending: PendingHandoff = {
        text: brief,
        autoSend: run.autoSend,
        createdAt: Date.now(),
        sourceTitle: run.sourceTitle,
      };
      await ctx.storage.setData(PENDING_HANDOFF_KEY, pending);

      if (run.sourceId) {
        const now = Date.now();
        this.recordCurrentChatVisit(run.sourceId);
        const stampedStats = stampTransferredStats(
          this.chatStats[run.sourceId],
          run.sourceId,
          now
        );
        this.chatStats[run.sourceId] = stampedStats;
        await this.flushChatStatsNow();

        if (this.lineageStore.nodes[run.sourceId]) {
          const updatedLineage = await ctx.storage.mutateData<LineageStore>(
            LINEAGE_DATA_KEY,
            createEmptyLineageStore(),
            (raw) => stampNodeStats(normalizeLineageStore(raw), run.sourceId!, stampedStats)
          );
          this.lineageStore = normalizeLineageStore(updatedLineage);
          this.invalidateSearchIndex();
        }

        const trimmedNote = run.customNote.replace(/\r?\n+/g, ' ').trim();
        const pendingLink: PendingLineageLink = {
          fromId: run.sourceId,
          fromTitle: run.sourceCleanTitle || run.sourceTitle,
          createdAt: now,
          expiresAt: now + PENDING_LINEAGE_TTL_MS,
          template: run.templateId,
          charCount: brief.length,
          briefPreview: brief.replace(/\s+/g, ' ').trim().slice(0, 160),
          promptFingerprint: computePromptFingerprint(brief),
          historyId: historyEntry.id,
          fromStats: stampedStats,
          ...(trimmedNote ? { note: trimmedNote } : {}),
        };
        await ctx.storage.setData(PENDING_LINEAGE_KEY, pendingLink);
      }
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

      // Step 6: If navigation stayed in SPA, inject directly (consume-once prevents races)
      this.showProgressPanel(6);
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
      this.cleanupFinishedRun(ac, keepPanelVisible);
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

      const expectedText = pending.text.replace(/\r\n/g, '\n');
      const injected = await ctx.adapter.actions.setPromptText(expectedText, {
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

      // Verify full textarea injection integrity before proceeding / auto-sending;
      // re-set once if Angular hydration dropped or clipped the pasted brief.
      if (typeof ctx.adapter.actions.readPromptText === 'function') {
        let liveTa = ctx.adapter.selectors.findPromptTextarea() ?? freshTa;
        let actualText = ctx.adapter.actions.readPromptText(liveTa).replace(/\r\n/g, '\n');
        if (actualText.length !== expectedText.length) {
          const okRetryWait = await abortableDelay(ctx, 120, signal);
          if (!okRetryWait || signal.aborted) return;
          liveTa = ctx.adapter.selectors.findPromptTextarea() ?? liveTa;
          await ctx.adapter.actions.setPromptText(expectedText, {
            el: liveTa,
            focus: true,
          });
          actualText = ctx.adapter.actions.readPromptText(liveTa).replace(/\r\n/g, '\n');
          if (actualText.length !== expectedText.length) {
            ctx.logger.warn('Handoff brief injection length mismatch after retry:', {
              expected: expectedText.length,
              actual: actualText.length,
            });
            ctx.health.reportAnomaly({
              id: 'handoff-workflow:injection-length-mismatch',
              source: 'handoff-workflow',
              category: 'plugin',
              severity: 'warn',
              message: 'Handoff brief injection aborted due to length mismatch after retry',
              details: `expectedChars=${expectedText.length}, actualChars=${actualText.length}`,
            });
            ctx.ui.toast(
              'Handoff brief injection was clipped — copy the full brief from Recent Handoffs before sending.',
              { level: 'warn', durationMs: 5500 }
            );
            return;
          }
        }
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

      await this.markNewChatIfPendingLink();
    } finally {
      this.isConsumingPending = false;
    }
  }

  private getCurrentPromptId(): string | null {
    return extractPromptIdFromUrl(location.href);
  }

  private navigateToPrompt(chatId: string): void {
    const ctx = this.ctx;
    if (ctx && typeof ctx.adapter.actions.navigateToPrompt === 'function') {
      ctx.adapter.actions.navigateToPrompt(chatId);
      return;
    }
    try {
      location.assign(`/prompts/${encodeURIComponent(chatId)}`);
    } catch {
      // ignore in restricted environments
    }
  }

  private syncLineageEntryButton(): void {
    if (!this.lineageMapEntryBtn) return;
    const chains = getLineageChains(this.lineageStore);
    this.lineageMapEntryBtn.textContent =
      chains.length > 0 ? `🗺 Lineage Map (${chains.length})` : '🗺 Lineage Map';
  }

  private refreshLineagePillBadge(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const chatId = this.getCurrentPromptId();
    if (!chatId) {
      ctx.ui.setPillBadge(LINEAGE_BADGE_ID, null);
      return;
    }

    const pos = getChatLineagePosition(this.lineageStore, chatId);
    if (!pos.inLineage) {
      ctx.ui.setPillBadge(LINEAGE_BADGE_ID, null);
      return;
    }

    ctx.ui.setPillBadge(LINEAGE_BADGE_ID, {
      text: pos.badgeText,
      title: `Chat Lineage: Step ${pos.depth} of ${pos.chainTotal} — click for quick jump`,
      tone: pos.badgeTone,
      onClick: (anchorEl) => {
        this.checkpointActiveChatHeartbeat();
        this.lineagePopover?.toggle(anchorEl);
        if (this.lineagePopover?.isOpen() && !this.usageBackfilledOnce) {
          void this.maybeBackfillStatsFromUsageMeter().then((changed) => {
            if (changed && this.lineagePopover?.isOpen()) {
              this.lineagePopover.refresh();
            }
          });
        }
      },
    });
  }

  private refreshLineageViewsIfOpen(): void {
    if (this.lineagePopover?.isOpen()) {
      this.lineagePopover.refresh();
    }
    if (this.chainPopover?.isOpen()) {
      this.chainPopover.refresh();
    }
    if (this.lineageMapModal?.isOpen()) {
      void this.lineageMapModal.refresh();
    }
  }

  private recordCurrentChatVisit(promptIdOverride?: string | null): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const promptId = promptIdOverride ?? this.getCurrentPromptId();
    if (!promptId) return;

    this.activeVisitPromptId = promptId;
    const model =
      ctx.adapter.selectors.readModelForMeter?.('unknown') ??
      ctx.adapter.selectors.detectModelFromDom?.() ??
      null;
    const headerTokens = ctx.adapter.selectors.getHeaderTokenCount?.() ?? null;
    const domTurnCount = ctx.adapter.selectors.findModelTurns?.().length ?? 0;

    const prev = this.chatStats[promptId];
    const next = recordChatVisit(prev, {
      promptId,
      now: Date.now(),
      model: model && model !== 'unknown' ? model : null,
      headerTokens,
      domTurnCount,
    });
    if (next !== prev) {
      this.chatStats[promptId] = next;
      this.scheduleChatStatsSave();
    }
  }

  private scheduleChatVisitRefresh(expectedPromptId: string, delayMs: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    if (this.visitHydrationTimerId !== -1) {
      ctx.timers.clearTimeout(this.visitHydrationTimerId);
    }
    this.visitHydrationTimerId = ctx.timers.setTimeout(() => {
      this.visitHydrationTimerId = -1;
      if (this.getCurrentPromptId() === expectedPromptId) {
        this.recordCurrentChatVisit(expectedPromptId);
      }
    }, delayMs);
  }

  private checkpointActiveChatHeartbeat(now: number = Date.now()): void {
    if (!this.activeVisitHasTurnActivity) return;
    const promptId = this.activeVisitPromptId ?? this.getCurrentPromptId();
    if (!promptId) return;
    const existing = this.chatStats[promptId];
    if (!existing) return;
    const updated = recordActiveHeartbeat(existing, now);
    if (updated !== existing) {
      this.chatStats[promptId] = updated;
      this.scheduleChatStatsSave();
    }
  }

  private scheduleChatStatsSave(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    this.chatStatsDirty = true;
    if (this.chatStatsSaveTimerId !== -1) {
      ctx.timers.clearTimeout(this.chatStatsSaveTimerId);
    }
    this.chatStatsSaveTimerId = ctx.timers.setTimeout(() => {
      this.chatStatsSaveTimerId = -1;
      void this.flushChatStatsNow();
    }, 1500);
  }

  private async flushChatStatsNow(): Promise<void> {
    const ctx = this.ctx;
    if (!ctx || !this.chatStatsDirty || !ctx.storage.isAvailable()) return;
    if (this.chatStatsSaveTimerId !== -1) {
      ctx.timers.clearTimeout(this.chatStatsSaveTimerId);
      this.chatStatsSaveTimerId = -1;
    }
    this.chatStatsDirty = false;
    const localSnapshot = pruneChatStatsMap(this.chatStats);
    try {
      const saved = await ctx.storage.mutateData<ChatStatsMap>(
        CHAT_STATS_DATA_KEY,
        {},
        (raw) => {
          const base = normalizeChatStatsMap(raw);
          for (const [pid, stat] of Object.entries(localSnapshot)) {
            const merged = mergeChatTelemetryStats(base[pid], stat);
            if (merged) base[pid] = merged;
          }
          return pruneChatStatsMap(base);
        }
      );
      this.chatStats = normalizeChatStatsMap(saved);
      this.invalidateSearchIndex();
    } catch {
      // Non-fatal: keep in-memory telemetry intact
    }
  }

  private async maybeBackfillStatsFromUsageMeter(): Promise<boolean> {
    const ctx = this.ctx;
    if (!ctx || this.usageBackfilledOnce) return false;
    this.usageBackfilledOnce = true;

    try {
      const meterState = await ctx.storage.readExternalData<UsageMeterPublicSnapshot>(
        'usage-meter',
        'state',
        {}
      );
      const turns = Array.isArray(meterState?.turns) ? meterState.turns : [];
      if (turns.length === 0) return false;

      const beforeJson = JSON.stringify(this.chatStats);
      const enriched = backfillStatsFromUsageHistory(turns, this.chatStats);
      const afterJson = JSON.stringify(enriched);
      if (beforeJson === afterJson) return false;

      this.chatStats = enriched;
      this.invalidateSearchIndex();
      this.chatStatsDirty = true;
      await this.flushChatStatsNow();
      return true;
    } catch {
      return false;
    }
  }

  private async markNewChatIfPendingLink(): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;
    const pendingLink = await ctx.storage.getData<PendingLineageLink | null>(
      PENDING_LINEAGE_KEY,
      null
    );
    if (!pendingLink) {
      this.sawNewChatForPendingLink = false;
      return;
    }
    if (Date.now() > pendingLink.expiresAt) {
      await ctx.storage.setData(PENDING_LINEAGE_KEY, null);
      this.sawNewChatForPendingLink = false;
      return;
    }
    this.sawNewChatForPendingLink = true;
  }

  private currentPageMatchesFingerprint(fingerprint?: string): boolean {
    const ctx = this.ctx;
    if (!ctx || !fingerprint) return false;
    const userTurns = ctx.adapter.selectors.findUserTurns?.() ?? [];
    for (const turn of userTurns) {
      const compact = (turn.textContent || '').replace(/\s+/g, '');
      if (compact.includes(fingerprint)) {
        return true;
      }
    }
    return false;
  }

  private async handlePromptRouteSettled(): Promise<void> {
    await this.tryCommitPendingLineageLink();
    await this.syncCurrentChatTitleToLineage();
    const chatId = this.getCurrentPromptId();
    if (chatId && this.lineageStore.nodes[chatId]) {
      this.scheduleDelayedTitleSync(chatId, 1800);
    }
    this.refreshLineagePillBadge();
    this.syncExternalLinkSurfaces(true);
  }

  private async tryCommitPendingLineageLink(): Promise<void> {
    const ctx = this.ctx;
    if (!ctx || this.isCommittingPendingLink) return;

    const pendingLink = await ctx.storage.getData<PendingLineageLink | null>(
      PENDING_LINEAGE_KEY,
      null
    );
    if (!pendingLink) return;

    if (Date.now() > pendingLink.expiresAt) {
      await ctx.storage.setData(PENDING_LINEAGE_KEY, null);
      this.sawNewChatForPendingLink = false;
      return;
    }

    const targetId = this.getCurrentPromptId();
    if (!targetId || targetId === pendingLink.fromId) return;
    if (!this.sawNewChatForPendingLink) return;

    this.isCommittingPendingLink = true;
    try {
      const latestStore = normalizeLineageStore(
        await ctx.storage.getData<LineageStore>(LINEAGE_DATA_KEY, createEmptyLineageStore())
      );
      const isKnownNode = Boolean(latestStore.nodes[targetId]);
      const matchesFingerprint = this.currentPageMatchesFingerprint(pendingLink.promptFingerprint);
      if (isKnownNode && !matchesFingerprint) {
        return;
      }

      const liveTitle = ctx.adapter.selectors.getCurrentChatTitle();
      let committed = false;
      const updatedStore = await ctx.storage.mutateData<LineageStore>(
        LINEAGE_DATA_KEY,
        createEmptyLineageStore(),
        (raw) => {
          const base = normalizeLineageStore(raw);
          const res = addLineageLink(base, {
            fromId: pendingLink.fromId,
            toId: targetId,
            fromTitle: pendingLink.fromTitle,
            toTitle: liveTitle,
            createdAt: Date.now(),
            template: pendingLink.template,
            charCount: pendingLink.charCount,
            briefPreview: pendingLink.briefPreview,
            historyId: pendingLink.historyId,
            note: pendingLink.note,
            fromStats: pendingLink.fromStats ?? this.chatStats[pendingLink.fromId],
          });
          if (res.added || res.reason === undefined) {
            committed = true;
            return res.store;
          }
          return base;
        }
      );

      await ctx.storage.setData(PENDING_LINEAGE_KEY, null);
      this.sawNewChatForPendingLink = false;
      this.lineageStore = normalizeLineageStore(updatedStore);
      this.invalidateSearchIndex();
      this.refreshLineagePillBadge();
      this.syncLineageEntryButton();

      if (committed) {
        await this.inheritParentTags(pendingLink.fromId, targetId);
        const cleanFrom =
          stripTransferPrefix(pendingLink.fromTitle, this.settings.renamePrefix) ||
          pendingLink.fromId;
        ctx.ui.toast(`⛓ Linked to "${cleanFrom}"`, { level: 'info', durationMs: 3200 });
        this.scheduleDelayedTitleSync(targetId, 3500);
      }
    } finally {
      this.isCommittingPendingLink = false;
    }
  }

  private scheduleDelayedTitleSync(expectedChatId: string, delayMs: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    if (this.titleSyncTimerId !== -1) {
      ctx.timers.clearTimeout(this.titleSyncTimerId);
    }
    this.titleSyncTimerId = ctx.timers.setTimeout(() => {
      this.titleSyncTimerId = -1;
      if (this.getCurrentPromptId() === expectedChatId) {
        void this.syncCurrentChatTitleToLineage();
      }
    }, delayMs);
  }

  private async syncCurrentChatTitleToLineage(): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;
    const chatId = this.getCurrentPromptId();
    const existingNode = chatId ? this.lineageStore.nodes[chatId] : undefined;
    if (!chatId || !existingNode) return;

    const liveTitle = ctx.adapter.selectors.getCurrentChatTitle();
    const existingClean = stripTransferPrefix(existingNode.title, this.settings.renamePrefix);
    const liveClean = stripTransferPrefix(liveTitle, this.settings.renamePrefix);
    if (existingClean && liveClean && existingClean === liveClean) {
      return;
    }

    const isTransferred = Boolean(
      existingNode.stats?.transferredAt || this.chatStats[chatId]?.transferredAt
    );
    const syncTs = isTransferred ? existingNode.updatedAt : Date.now();
    const preview = syncNodeTitle(this.lineageStore, chatId, liveTitle, syncTs);
    if (!preview.changed) return;

    const updated = await ctx.storage.mutateData<LineageStore>(
      LINEAGE_DATA_KEY,
      createEmptyLineageStore(),
      (raw) => {
        const base = normalizeLineageStore(raw);
        const node = base.nodes[chatId];
        const ts = isTransferred && node ? node.updatedAt : syncTs;
        return syncNodeTitle(base, chatId, liveTitle, ts).store;
      }
    );
    this.lineageStore = normalizeLineageStore(updated);
    this.invalidateSearchIndex();
    this.refreshLineagePillBadge();
    if (this.lineagePopover?.isOpen()) {
      this.lineagePopover.refresh();
    }
    if (this.lineageMapModal?.isOpen()) {
      void this.lineageMapModal.refresh();
    }
  }

  private async handleRenameLineageChain(rootId: string, name: string): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;
    const trimmed = name.replace(/\r?\n+/g, ' ').trim();
    const updated = await ctx.storage.mutateData<LineageStore>(
      LINEAGE_DATA_KEY,
      createEmptyLineageStore(),
      (raw) => setChainName(normalizeLineageStore(raw), rootId, trimmed)
    );
    this.lineageStore = normalizeLineageStore(updated);
    this.invalidateSearchIndex();
    this.refreshLineagePillBadge();
    this.historyOrganizer?.handleLineageUpdated();
    if (this.lineagePopover?.isOpen()) {
      this.lineagePopover.refresh();
    }
    ctx.ui.toast(
      trimmed ? `Renamed chain to "${trimmed}"` : 'Reset chain name to automatic',
      { level: 'info', durationMs: 2200 }
    );
  }

  private async handleSetLineageNodeNote(promptId: string, note: string): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;
    const trimmed = note.replace(/\r?\n+/g, ' ').trim();
    const updated = await ctx.storage.mutateData<LineageStore>(
      LINEAGE_DATA_KEY,
      createEmptyLineageStore(),
      (raw) => setNodeNote(normalizeLineageStore(raw), promptId, trimmed)
    );
    this.lineageStore = normalizeLineageStore(updated);
    this.invalidateSearchIndex();
    if (this.lineagePopover?.isOpen()) {
      this.lineagePopover.refresh();
    }
    ctx.ui.toast(trimmed ? 'Saved step note' : 'Cleared step note', {
      level: 'info',
      durationMs: 2000,
    });
  }

  private async handleManualLineageLink(params: {
    fromId: string;
    toId: string;
    fromTitle?: string;
    toTitle?: string;
  }): Promise<{ ok: boolean; error?: string }> {
    const ctx = this.ctx;
    if (!ctx) return { ok: false, error: 'Plugin is not active.' };

    let linkResult: { added: boolean; reason?: 'self-loop' | 'cycle' } = { added: false };
    const updated = await ctx.storage.mutateData<LineageStore>(
      LINEAGE_DATA_KEY,
      createEmptyLineageStore(),
      (raw) => {
        const base = normalizeLineageStore(raw);
        const res = addLineageLink(base, {
          fromId: params.fromId,
          toId: params.toId,
          fromTitle: params.fromTitle,
          toTitle: params.toTitle,
          template: 'manual',
        });
        linkResult = { added: res.added, reason: res.reason };
        return res.store;
      }
    );

    if (linkResult.reason === 'self-loop') {
      return { ok: false, error: 'Parent and Child cannot be the same chat.' };
    }
    if (linkResult.reason === 'cycle') {
      return { ok: false, error: 'Cannot create link: that would form a cycle in the chain.' };
    }

    this.lineageStore = normalizeLineageStore(updated);
    this.invalidateSearchIndex();
    this.refreshLineagePillBadge();
    this.syncLineageEntryButton();
    this.historyOrganizer?.handleLineageUpdated();
    ctx.ui.toast(
      linkResult.added ? '⛓ Linked chats in Lineage Map' : 'Updated existing chat link',
      { level: 'info', durationMs: 2600 }
    );
    return { ok: true };
  }

  private async handleRemoveLineageEdge(fromId: string, toId: string): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;
    const updated = await ctx.storage.mutateData<LineageStore>(
      LINEAGE_DATA_KEY,
      createEmptyLineageStore(),
      (raw) => removeEdge(normalizeLineageStore(raw), fromId, toId)
    );
    this.lineageStore = normalizeLineageStore(updated);
    this.invalidateSearchIndex();
    this.refreshLineagePillBadge();
    this.syncLineageEntryButton();
    this.historyOrganizer?.handleLineageUpdated();
    ctx.ui.toast('Unlinked chat from chain', { level: 'info', durationMs: 2200 });
  }

  private async handleRemoveLineageNode(chatId: string): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;
    const updated = await ctx.storage.mutateData<LineageStore>(
      LINEAGE_DATA_KEY,
      createEmptyLineageStore(),
      (raw) => removeNode(normalizeLineageStore(raw), chatId)
    );
    this.lineageStore = normalizeLineageStore(updated);
    this.invalidateSearchIndex();
    this.refreshLineagePillBadge();
    this.syncLineageEntryButton();
    this.historyOrganizer?.handleLineageUpdated();
    ctx.ui.toast('Removed chat from Lineage Map', { level: 'info', durationMs: 2200 });
  }

  private syncTagQuickActionForRoute(pathname: string): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const isChatRoute =
      typeof ctx.adapter.selectors.isPromptPagePath === 'function'
        ? ctx.adapter.selectors.isPromptPagePath(pathname) ||
          Boolean(ctx.adapter.selectors.isNewChatPath?.(pathname))
        : !Boolean(ctx.adapter.selectors.isLibraryRoute?.(pathname));
    ctx.ui.registerQuickAction({
      id: TAG_CHAT_QUICK_ACTION_ID,
      label: 'Tag this chat…',
      icon: '🏷',
      group: 'navigation',
      paletteOnly: !isChatRoute,
      onClick: () => {
        this.currentChatTagDialog?.open();
      },
    });
  }

  private syncExternalLinkQuickActionForRoute(pathname: string): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const isChatRoute =
      typeof ctx.adapter.selectors.isPromptPagePath === 'function'
        ? ctx.adapter.selectors.isPromptPagePath(pathname) ||
          Boolean(ctx.adapter.selectors.isNewChatPath?.(pathname))
        : !Boolean(ctx.adapter.selectors.isLibraryRoute?.(pathname));
    const currentPromptId = pathname
      ? extractPromptIdFromUrl(pathname)
      : this.getCurrentPromptId();
    const existing = currentPromptId
      ? getExternalLink(this.externalLinksStore, currentPromptId)
      : null;

    ctx.ui.registerQuickAction({
      id: EXTERNAL_LINK_QUICK_ACTION_ID,
      label: existing ? 'Edit external link…' : 'Mark chat as moved / external…',
      icon: existing?.direction === 'continued_from' ? '↙' : '↗',
      group: 'workflow',
      paletteOnly: !isChatRoute,
      onClick: () => {
        this.externalLinkModal?.open();
      },
    });
  }

  private syncExternalLinkSurfaces(scheduleRetries = true): void {
    this.externalLinkBanner?.sync(scheduleRetries);
    this.externalLinkShield?.sync(scheduleRetries);
    this.externalLinkDivider?.sync(scheduleRetries);
    this.syncExternalSurfaceObserver();
  }

  private stopExternalSurfaceObserver(): void {
    if (this.externalSurfaceObserver) {
      this.externalSurfaceObserver.disconnect();
      this.externalSurfaceObserver = null;
    }
    if (this.ctx && this.externalSurfaceSyncTimerId !== -1) {
      this.ctx.timers.clearTimeout(this.externalSurfaceSyncTimerId);
      this.externalSurfaceSyncTimerId = -1;
    }
  }

  /**
   * Keeps the moved-chat composer shield, inline turn divider, and banner checkpoint
   * button synced when Angular asynchronously mounts/re-renders turns or composer.
   * Only active on chats marked `moved_out` (zero overhead on normal chats).
   */
  private syncExternalSurfaceObserver(): void {
    const ctx = this.ctx;
    const promptId = this.getCurrentPromptId();
    const entry = promptId ? getExternalLink(this.externalLinksStore, promptId) : null;
    const needsObserver = Boolean(ctx && promptId && entry && entry.direction === 'moved_out');

    if (!needsObserver) {
      this.stopExternalSurfaceObserver();
      return;
    }

    if (this.externalSurfaceObserver || !ctx || !document.body) return;

    const isOwnNode = (node: Node | EventTarget | null): boolean => {
      if (ctx.ui.isOwnNode(node)) return true;
      if (node instanceof Element) {
        return node.getAttribute('data-aispp-root') === '1' || Boolean(node.closest('[data-aispp-root="1"]'));
      }
      return false;
    };

    this.externalSurfaceObserver = ctx.timers.observeMutations(
      document.body,
      { childList: true, subtree: true },
      (records) => {
        let hasExternalDomChange = false;
        for (const rec of records) {
          if (isOwnNode(rec.target)) {
            continue;
          }
          if (rec.addedNodes.length > 0 || rec.removedNodes.length > 0) {
            let nonOwn = false;
            for (const n of Array.from(rec.addedNodes)) {
              if (!isOwnNode(n)) {
                nonOwn = true;
                break;
              }
            }
            if (!nonOwn) {
              for (const n of Array.from(rec.removedNodes)) {
                if (!isOwnNode(n)) {
                  nonOwn = true;
                  break;
                }
              }
            }
            if (nonOwn) {
              hasExternalDomChange = true;
              break;
            }
          }
        }
        if (!hasExternalDomChange || !this.ctx) return;
        if (this.externalSurfaceSyncTimerId !== -1) {
          this.ctx.timers.clearTimeout(this.externalSurfaceSyncTimerId);
        }
        this.externalSurfaceSyncTimerId = this.ctx.timers.setTimeout(() => {
          this.externalSurfaceSyncTimerId = -1;
          this.externalLinkBanner?.sync(false);
          this.externalLinkShield?.sync(false);
          this.externalLinkDivider?.sync(false);
        }, 140);
      }
    );
  }

  private applyUpdatedExternalLinksStore(next: unknown): void {
    this.externalLinksStore = normalizeExternalLinksStore(next);
    this.syncExternalLinkQuickActionForRoute(
      typeof location !== 'undefined' ? location.pathname : ''
    );
    this.syncExternalLinkSurfaces(true);
    this.externalLinkModal?.refreshChips();
    this.historyOrganizer?.handleExternalLinksUpdated();
    this.refreshLineageViewsIfOpen();
  }

  private async handleSaveExternalLink(entry: {
    promptId: string;
    targetUrl: string;
    accountLabel: string;
    direction: ExternalDirection;
    note?: string;
    movedAtTurnCount?: number;
  }): Promise<{ ok: boolean; error?: string }> {
    const ctx = this.ctx;
    if (!ctx) return { ok: false, error: 'Plugin is not active.' };

    const isActiveChat = entry.promptId === this.getCurrentPromptId();
    const existingBefore = getExternalLink(this.externalLinksStore, entry.promptId);
    let movedAtTurnCount = entry.movedAtTurnCount;
    if (
      entry.direction === 'moved_out' &&
      movedAtTurnCount === undefined &&
      !existingBefore?.movedAtTurnCount &&
      isActiveChat
    ) {
      const liveTurns = ctx.adapter.selectors.getChatTurnCount(document);
      if (liveTurns > 0) {
        movedAtTurnCount = liveTurns;
      }
    }

    let error: string | undefined;
    const updated = await ctx.storage.mutateData<ExternalLinksStore>(
      EXTERNAL_LINKS_DATA_KEY,
      createEmptyExternalLinksStore(),
      (raw) => {
        const res = setExternalLink(normalizeExternalLinksStore(raw), {
          ...entry,
          ...(movedAtTurnCount !== undefined ? { movedAtTurnCount } : {}),
        });
        if (res.error || !res.entry) {
          error = res.error ?? 'Could not save external link.';
          return res.store;
        }
        return saveCustomLabel(res.store, res.entry.accountLabel);
      }
    );

    if (error) {
      return { ok: false, error };
    }

    this.externalLinkBanner?.clearDismissal(entry.promptId);
    this.externalLinkShield?.clearDismissal(entry.promptId);
    this.applyUpdatedExternalLinksStore(updated);
    ctx.ui.toast(
      entry.direction === 'continued_from'
        ? `Saved link: Continued from ${entry.accountLabel}`
        : `Saved link: Moved to ${entry.accountLabel}`,
      { level: 'info', durationMs: 2400 }
    );
    return { ok: true };
  }

  private async handleUpdateExternalCheckpoint(
    promptId: string,
    turnCount: number
  ): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;

    let error: string | undefined;
    const updated = await ctx.storage.mutateData<ExternalLinksStore>(
      EXTERNAL_LINKS_DATA_KEY,
      createEmptyExternalLinksStore(),
      (raw) => {
        const res = updateExternalLinkCheckpoint(
          normalizeExternalLinksStore(raw),
          promptId,
          turnCount
        );
        if (res.error || !res.entry) {
          error = res.error ?? 'Could not update checkpoint.';
          return res.store;
        }
        return res.store;
      }
    );

    if (error) {
      ctx.ui.toast(error, { level: 'warn', durationMs: 2400 });
      return;
    }

    this.applyUpdatedExternalLinksStore(updated);
    ctx.ui.toast(`Updated move checkpoint to turn #${Math.floor(turnCount)}`, {
      level: 'info',
      durationMs: 2200,
    });
  }

  private async handleRemoveCustomLabel(label: string): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;

    const updated = await ctx.storage.mutateData<ExternalLinksStore>(
      EXTERNAL_LINKS_DATA_KEY,
      createEmptyExternalLinksStore(),
      (raw) => removeCustomLabel(normalizeExternalLinksStore(raw), label)
    );
    this.applyUpdatedExternalLinksStore(updated);
  }

  private async handleRemoveExternalLink(promptId: string): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;

    const updated = await ctx.storage.mutateData<ExternalLinksStore>(
      EXTERNAL_LINKS_DATA_KEY,
      createEmptyExternalLinksStore(),
      (raw) => removeExternalLink(normalizeExternalLinksStore(raw), promptId)
    );
    this.applyUpdatedExternalLinksStore(updated);
    ctx.ui.toast('Removed external continuation link', {
      level: 'info',
      durationMs: 2200,
    });
  }

  private applyUpdatedTagsStore(next: ChatTagsStore): void {
    this.tagsStore = normalizeTagsStore(next);
    this.invalidateSearchIndex();
    this.historyOrganizer?.handleTagsUpdated();
    if (this.currentChatTagDialog?.isOpen()) {
      this.currentChatTagDialog.refresh();
    }
  }

  private async handleCreateTag(name: string): Promise<{ ok: boolean; error?: string }> {
    const ctx = this.ctx;
    if (!ctx) return { ok: false, error: 'Plugin is not active.' };
    let error: string | undefined;
    const updated = await ctx.storage.mutateData<ChatTagsStore>(
      TAGS_DATA_KEY,
      createEmptyTagsStore(),
      (raw) => {
        const res = createTag(normalizeTagsStore(raw), name);
        if (res.error === 'empty') error = 'Tag name cannot be empty.';
        else if (res.error === 'duplicate') error = 'A tag with that name already exists.';
        return res.store;
      }
    );
    this.applyUpdatedTagsStore(updated);
    return error ? { ok: false, error } : { ok: true };
  }

  private async handleRenameTag(
    id: string,
    name: string
  ): Promise<{ ok: boolean; error?: string }> {
    const ctx = this.ctx;
    if (!ctx) return { ok: false, error: 'Plugin is not active.' };
    let error: string | undefined;
    const updated = await ctx.storage.mutateData<ChatTagsStore>(
      TAGS_DATA_KEY,
      createEmptyTagsStore(),
      (raw) => {
        const res = renameTag(normalizeTagsStore(raw), id, name);
        if (res.error === 'empty') error = 'Tag name cannot be empty.';
        else if (res.error === 'duplicate') error = 'A tag with that name already exists.';
        else if (res.error === 'not-found') error = 'Tag not found.';
        return res.store;
      }
    );
    this.applyUpdatedTagsStore(updated);
    return error ? { ok: false, error } : { ok: true };
  }

  private async handleSetTagColor(id: string, color: TagColorId): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;
    const updated = await ctx.storage.mutateData<ChatTagsStore>(
      TAGS_DATA_KEY,
      createEmptyTagsStore(),
      (raw) => setTagColor(normalizeTagsStore(raw), id, color)
    );
    this.applyUpdatedTagsStore(updated);
  }

  private async handleDeleteTag(id: string): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;
    const updated = await ctx.storage.mutateData<ChatTagsStore>(
      TAGS_DATA_KEY,
      createEmptyTagsStore(),
      (raw) => deleteTag(normalizeTagsStore(raw), id)
    );
    this.applyUpdatedTagsStore(updated);
  }

  private async handleToggleTagOnChats(
    memberIds: readonly string[],
    tagId: string
  ): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;
    const updated = await ctx.storage.mutateData<ChatTagsStore>(
      TAGS_DATA_KEY,
      createEmptyTagsStore(),
      (raw) => toggleTagOnChats(normalizeTagsStore(raw), memberIds, tagId)
    );
    this.applyUpdatedTagsStore(updated);
  }

  private async handleCreateAndAssignTag(
    memberIds: readonly string[],
    name: string
  ): Promise<{ ok: boolean; error?: string }> {
    const ctx = this.ctx;
    if (!ctx) return { ok: false, error: 'Plugin is not active.' };
    let error: string | undefined;
    const updated = await ctx.storage.mutateData<ChatTagsStore>(
      TAGS_DATA_KEY,
      createEmptyTagsStore(),
      (raw) => {
        const base = normalizeTagsStore(raw);
        const res = createTag(base, name);
        if (res.error === 'empty') {
          error = 'Tag name cannot be empty.';
          return base;
        }
        if (!res.tag) {
          error = 'Could not create tag.';
          return base;
        }
        return assignTagToChats(res.store, memberIds, res.tag.id);
      }
    );
    this.applyUpdatedTagsStore(updated);
    return error ? { ok: false, error } : { ok: true };
  }

  private async inheritParentTags(sourcePromptId: string, targetPromptId: string): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;
    let changed = false;
    const updated = await ctx.storage.mutateData<ChatTagsStore>(
      TAGS_DATA_KEY,
      createEmptyTagsStore(),
      (raw) => {
        const base = normalizeTagsStore(raw);
        const next = inheritTags(base, sourcePromptId, targetPromptId);
        if (next !== base) changed = true;
        return next;
      }
    );
    if (changed) {
      this.applyUpdatedTagsStore(updated);
    }
  }

  private invalidateSearchIndex(): void {
    this.searchIndexCache = null;
  }

  private getSearchIndex(): LocalSearchEntry[] {
    if (!this.searchIndexCache) {
      this.searchIndexCache = buildLocalChatSearchIndex({
        lineage: this.lineageStore,
        history: this.historyCache,
        chatStats: this.chatStats,
        pins: this.pinsCache,
        tags: this.tagsStore,
        renamePrefix: this.settings.renamePrefix,
      });
    }
    return this.searchIndexCache;
  }

  private searchChatsForPalette(query: string): CommandPaletteDynamicItem[] {
    const hits = searchLocalChats(this.getSearchIndex(), query, { limit: 12 });
    return hits.map((hit) => {
      const { entry } = hit;
      const replacesCommandIds =
        entry.matchedPinIds.length > 0
          ? entry.matchedPinIds.map((pinId) => `qa:real-links:pin-jump:${pinId}`)
          : undefined;

      let subtitle: string | undefined;
      if (hit.snippetParts.length === 0) {
        if (entry.kind === 'brief') {
          subtitle = 'Copy standalone handoff brief';
        } else if (hit.matchedFields.tag && entry.tags.length > 0) {
          subtitle = `Tags: ${entry.tags.map((t) => `#${t.name}`).join(' · ')}`;
        }
      }

      return {
        id: entry.entryId,
        label: entry.title,
        icon: entry.kind === 'brief' ? '📋' : entry.isPinned ? '📌' : '💬',
        badges: hit.badges,
        snippetParts: hit.snippetParts.length > 0 ? hit.snippetParts : undefined,
        subtitle,
        rankScore: hit.score,
        source: 'handoff-workflow:global-search',
        replacesCommandIds,
        execute: async () => {
          if (entry.promptId) {
            this.navigateToPrompt(entry.promptId);
            return;
          }
          const ok = await copyTextBestEffort(entry.briefText);
          this.ctx?.ui.toast(
            ok ? 'Copied handoff brief' : 'Clipboard copy unavailable',
            { level: ok ? 'info' : 'warn', durationMs: 2200 }
          );
        },
      };
    });
  }
}

const controller = new HandoffWorkflowController();

export const plugin: PowerpackPlugin<HandoffWorkflowSettings> = {
  id: 'handoff-workflow',
  name: 'Handoff Workflow',
  description:
    'Generates a Full-Chat Memory Transfer brief and transfers it into a new chat via the Powerpack quick-actions menu.',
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
      description: 'Automatically submit the pasted handoff brief in the new chat (off = paste only).',
    },
    {
      type: 'boolean',
      key: 'renameCurrentChat',
      label: 'Rename current chat on handoff',
      description: 'Prefix the current chat title right before opening the new chat (off by default).',
    },
    {
      type: 'string',
      key: 'renamePrefix',
      label: 'Current chat title prefix',
      description: 'Prefix added when renaming on handoff (e.g. "[TRANSFERRED] ", "[MOVED] ", "✅ ").',
      placeholder: DEFAULT_RENAME_PREFIX,
    },
    {
      type: 'boolean',
      key: 'organizeHistoryPage',
      label: 'Organize History page (/library)',
      description: 'Add filter chips, lineage chain consolidation, and pin badges to the AI Studio History table.',
    },
    {
      type: 'boolean',
      key: 'historyGroupChains',
      label: 'Group lineage chains in History',
      description: 'Fold older and transferred chats in a chain under their active head row.',
    },
    {
      type: 'boolean',
      key: 'historyCompactView',
      label: 'Compact History rows (/library)',
      description: 'Tighten row padding on the AI Studio History table to fit more chats per screen.',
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
  onSettingsChange: (next, prev) => controller.onSettingsChange(next, prev),
};
