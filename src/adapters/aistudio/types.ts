export interface RunSettingsSnapshot {
  model: string | null;
  thinkingLevel: string | null;
  tools: Record<string, boolean>;
  hasPanel: boolean;
}

export interface MicSnapshot {
  aria: string;
  txt: string;
  color: string;
  iconColor: string;
}

export interface CleanResponseOptions {
  skipCodeBlocks?: boolean;
  raw?: boolean;
}

export interface ReadableTurnTextOptions {
  skipCodeBlocks?: boolean;
  announceSkippedCode?: boolean;
}

export interface ReadableTurnTextResult {
  text: string;
  hasCodeBlocks: boolean;
  skippedCodeBlockCount: number;
  rawLength?: number;
}

export interface TurnActionButtonState {
  label: string;
  title: string;
  active: boolean;
  paused?: boolean;
}

export interface TurnActionMountOptions {
  actionId: string;
  getState(turnEl: Element): TurnActionButtonState;
  onClick(turnEl: Element, buttonEl: HTMLButtonElement): void;
}

export interface TurnActionMountHandle {
  refresh(): void;
  dispose(): void;
}

export interface ComposerMicButtonState {
  /** True ONLY when actively listening — applies pulsing red indicator. */
  listening: boolean;
  /** True when speech recognition is unavailable in this browser (e.g. Firefox). */
  disabled?: boolean;
  label: string;
  title: string;
}

export interface ComposerMicMountOptions {
  actionId: string;
  getState(): ComposerMicButtonState;
  onClick(buttonEl: HTMLButtonElement): void;
}

export interface ComposerMicMountHandle {
  refresh(): void;
  getButton(): HTMLButtonElement | null;
  dispose(): void;
}

export interface SetPromptTextOptions {
  append?: boolean;
  focus?: boolean;
  el?: HTMLElement | null;
}

export interface SubmitPromptOptions {
  waitForEnabledMs?: number;
  signal?: AbortSignal;
}

export interface WaitForStreamOptions {
  timeoutMs?: number;
  settleMs?: number;
  footerFallbackMs?: number;
  startTimeoutMs?: number;
  pollIntervalMs?: number;
  skipCodeBlocks?: boolean;
  initialTurnCount?: number;
  initialLastTurnEl?: Element | null;
  shouldInterrupt?: (turnEl: Element | null) => boolean;
  signal?: AbortSignal;
}

export interface StreamCompleteResult {
  completed: boolean;
  turnEl: Element | null;
  text: string;
}

export interface NavigateNewChatOptions {
  model?: string;
  waitForReadyMs?: number;
  signal?: AbortSignal;
}

export type LockoutSignalKind = 'daily' | 'rate' | 'unknown';
export type LockoutSignalSurface = 'toast' | 'modal' | 'banner' | 'turn_error' | 'alert';

export interface LockoutAlertSignal {
  element: Element;
  kind: LockoutSignalKind;
  surface: LockoutSignalSurface;
  text: string;
  resetText?: string;
}

export interface TurnErrorInfo {
  isError: boolean;
  kind: LockoutSignalKind;
  message: string;
  resetText?: string;
  surface: LockoutSignalSurface;
}

export interface AvailableModelOption {
  id: string;
  label: string;
  aliases?: string[];
}

export interface SwitchModelByQueryResult {
  ok: boolean;
  modelLabel?: string;
  alreadyActive?: boolean;
  reason?: string;
}

export interface RerunLastTurnOptions {
  turnEl?: Element | null;
  fallbackPromptText?: string;
  signal?: AbortSignal;
}

export type RenameChatResult =
  | { status: 'renamed'; previousTitle: string; newTitle: string }
  | {
      status: 'skipped';
      reason:
        | 'aborted'
        | 'empty-prefix'
        | 'no-title-button'
        | 'empty-title'
        | 'already-prefixed';
      previousTitle?: string;
    }
  | {
      status: 'failed';
      reason:
        | 'dialog-timeout'
        | 'input-not-found'
        | 'save-disabled'
        | 'save-timeout'
        | 'error';
      detail?: string;
    };

export interface RenameCurrentChatOptions {
  dialogTimeoutMs?: number;
  saveTimeoutMs?: number;
  settleMs?: number;
}

export interface TranscriptTurn {
  index: number;
  domId?: string;
  role: 'user' | 'model';
  text: string;
  thought?: string;
  timestamp?: string;
  hasCode: boolean;
  hasAttachment?: boolean;
  virtualized: boolean;
  element?: HTMLElement;
}

export interface SidebarPinnedItem {
  originalId: string;
  targetId: string;
  label: string;
  href: string;
  title: string;
  movedToChild: boolean;
  depthLabel?: string;
  active: boolean;
  /** True only when the user is currently viewing `targetId` directly (for safe no-op click). */
  isTargetActive?: boolean;
  /** Number of chats in this pin's lineage (1 for standalone chats). */
  chainLength?: number;
  /** Compact label for the lineage inspector pill (e.g. "4 chats ▾", "#2 of 4 ▾", "Fixed #1/4 ▾"). */
  lineagePillLabel?: string;
  /** Visual tone for the lineage inspector pill. */
  lineagePillTone?: 'follow' | 'viewing-older' | 'fixed';
  /** Tooltip for the lineage inspector pill. */
  lineagePillTitle?: string;
  /** Prompt ID passed to the lineage inspector popover when the pill is clicked. */
  lineagePromptId?: string;
}

export interface SidebarPinnedCallbacks {
  onManageClick?: () => void;
  onLineagePillClick?: (item: SidebarPinnedItem, buttonEl: HTMLButtonElement) => void;
  /** Whether the sidebar PINNED list is currently collapsed. */
  collapsed?: boolean;
  /** Called when the user clicks the PINNED header toggle to collapse or expand. */
  onToggleCollapsed?: (nextCollapsed: boolean) => void;
}

export interface SidebarRecentItem {
  promptId: string;
  title: string;
  href: string;
  ageText: string;
  chainCount: number;
  chainRootId: string | null;
  isActive: boolean;
  /** True only when the user is currently viewing `promptId` directly (for safe no-op click). */
  isTargetActive: boolean;
  isPinned: boolean;
}

export interface SidebarRecentCallbacks {
  /** Whether the sidebar RECENT list is currently collapsed (defaults to true). */
  collapsed: boolean;
  /** Called when the user clicks the RECENT header toggle to collapse or expand. */
  onToggleCollapsed: (nextCollapsed: boolean) => void;
  onLineagePillClick?: (item: SidebarRecentItem, buttonEl: HTMLButtonElement) => void;
}

export interface SetSystemInstructionsOptions {
  /** When true, aborts without writing if the System Instructions textarea already has non-whitespace text. */
  onlyIfEmpty?: boolean;
  /** Maximum time to wait after expanding a collapsed System Instructions panel (ms). */
  expandTimeoutMs?: number;
  signal?: AbortSignal;
}

export interface HeaderTokenCounterStatus {
  found: boolean;
  loading: boolean;
  count: number | null;
}

export interface LibraryElements {
  libraryEl: HTMLElement | null;
  tableEl: HTMLElement | null;
  searchBarEl: HTMLElement | null;
  searchInputEl: HTMLInputElement | null;
}

export interface LibraryRowInfo {
  index: number;
  rowEl: HTMLElement;
  titleEl: HTMLElement | null;
  title: string;
  promptId: string | null;
  updatedText: string;
  updatedEl?: HTMLElement | null;
  updatedTimestampRaw?: string | null;
}

export interface LibraryRowMetaItem {
  kind: 'turns' | 'size' | 'model' | 'note';
  text: string;
  tooltip?: string;
}

export interface LibraryRowUpdatedSpec {
  primaryText: string;
  subText?: string | null;
  tooltip?: string | null;
  isEstimated: boolean;
}

export interface LibraryRowTagChipSpec {
  id: string;
  name: string;
  color: string;
  active?: boolean;
}

export interface LibraryRowTagSummarySpec {
  chips: readonly LibraryRowTagChipSpec[];
  overflowCount: number;
  tooltip: string;
}

export interface LibraryRowExternalLinkSpec {
  promptId: string;
  direction: 'moved_out' | 'continued_from';
  accountLabel: string;
  targetUrl: string;
  note?: string;
}

export interface LibraryRowBadgeSpec {
  isPinned: boolean;
  chainCount: number;
  chainLabel?: string;
  chainTitle?: string;
  chainTone?: 'grouped' | 'og' | 'latest' | 'step';
  chainMetaText?: string;
  chainCustomTitle?: string;
  showArchived: boolean;
  showLink: boolean;
  metaItems?: readonly LibraryRowMetaItem[];
  tags?: LibraryRowTagSummarySpec;
  externalLink?: LibraryRowExternalLinkSpec;
}

export interface LibraryRowBadgeCallbacks {
  onChainBadgeClick?: (anchorEl: HTMLElement) => void;
  onLinkClick?: (anchorEl: HTMLElement) => void;
  onTagChipClick?: (tagId: string, anchorEl: HTMLElement) => void;
  onExternalChipClick?: (promptId: string, anchorEl: HTMLElement) => void;
}

export interface LibraryRowTagButtonSpec {
  tagCount: number;
  title?: string;
  active?: boolean;
}

export interface LibraryRowTagButtonCallbacks {
  onClick?: (anchorEl: HTMLButtonElement) => void;
}

export interface LibraryRowPinSpec {
  isPinned: boolean;
  title?: string;
}

export interface LibraryRowPinCallbacks {
  onToggle?: () => void;
}

export interface HydrateTurnsOptions {
  onProgress?: (loaded: number, total: number) => void;
  signal?: AbortSignal;
  doc?: Document;
  settleMs?: number;
  /** Maximum milliseconds to poll for a scrolled turn's DOM content to materialize (default 500). */
  maxWaitMs?: number;
  /** Polling interval ceiling in milliseconds paired with requestAnimationFrame (default 30). */
  pollIntervalMs?: number;
  /** Brief settle delay before polling on the targeted retry pass (default 60). */
  retrySettleMs?: number;
  /**
   * Optional 0-based turn indices to scroll-hydrate incrementally.
   * When provided, only these specific indices are scrolled into view (0 scrolling when empty),
   * and `onProgress` reports `(hydratedTargets, pendingTargetsTotal)`.
   */
  targetIndices?: readonly number[];
}

export interface AiStudioSelectors {
  readonly TOOL_LABELS: readonly string[];
  isNewChatPath(pathname?: string): boolean;
  isPromptPagePath(pathname?: string): boolean;
  getUrlModel(urlStr?: string): string | null;
  getPromptIdFromLocation(url?: string): string | null;
  getCurrentChatId(urlStr?: string): string;
  getCurrentChatTitle(): string;
  readChatTitleFromDom(): string | null;
  getChatTurnCount(root?: Document): number;
  getHeaderTokenCount(root?: Document): number | null;
  getHeaderTokenCounterStatus(doc?: Document): HeaderTokenCounterStatus;
  isLibraryRoute(pathname?: string): boolean;
  getLibraryElements(doc?: Document): LibraryElements;
  getLibraryRows(doc?: Document): LibraryRowInfo[];
  getLibrarySearchQuery(doc?: Document): string;
  isLibraryLightTheme(doc?: Document): boolean;
  getUnsentPromptText(root?: Document): string;
  isMutatingChatControl(target: EventTarget | null): boolean;
  findRunSettingsPanel(): HTMLElement | null;
  detectModelFromDom(panel?: HTMLElement | null): string | null;
  findThinkingLevelControl(panel?: HTMLElement | null): HTMLElement | null;
  readThinkingLevel(panel?: HTMLElement | null): string | null;
  findToolToggleMap(panel?: HTMLElement | null): Record<string, HTMLElement>;
  getToggleState(toggle: HTMLElement | null): boolean | null;
  readCurrentRunSettings(): RunSettingsSnapshot;
  isPromptTextarea(el: EventTarget | null): el is HTMLElement;
  findPromptTextarea(): HTMLElement | null;
  findPromptBoxContainer(): HTMLElement | null;
  findRunButton(): HTMLButtonElement | null;
  isGenerating(): boolean;
  isSubmitTriggerClick(target: EventTarget | null): boolean;
  isStopButtonElement(target: EventTarget | null): boolean;
  watchStopGeneration(callback: () => void): () => void;
  isNewChatTriggerClick(target: EventTarget | null): boolean;
  isRunSettingsInteraction(target: EventTarget | null): boolean;
  findLeftSidebar(): HTMLElement | null;
  isLeftSidebarExpanded(sidebar?: HTMLElement | null): boolean;
  isLeftSidebarCollapsed(sidebar?: HTMLElement | null): boolean;
  getSidebarItemCandidates(sidebar: HTMLElement): HTMLElement[];
  getCleanSidebarLabel(el: HTMLElement): string;
  isAlreadyNativeLink(el: HTMLElement): boolean;
  getAngularRouterLink(el: HTMLElement): string | null;
  findSystemInstructionsToggle(doc?: Document): HTMLElement | null;
  findMicButton(): HTMLButtonElement | null;
  getMicSnapshot(btn: HTMLElement | null): MicSnapshot | null;
  isMicActive(btn: HTMLElement | null, restingSnapshot: MicSnapshot | null, fallbackKnown: boolean): boolean;
  findModelTurns(): Element[];
  findUserTurns(): Element[];
  findModelTurnActionBar(turnEl: Element | null): HTMLElement | null;
  hasCompletedModelTurnFooter(turnEl: Element | null): boolean;
  countTurnActionButtons(turnEl: Element, actionId: string): number;
  isStreamingContentMutation(record: MutationRecord): boolean;
  isSidebarRelatedMutation(record: MutationRecord): boolean;
  isPromptBoxRelatedMutation(record: MutationRecord): boolean;
  isLockoutRelatedMutation(record: MutationRecord): boolean;
  extractCleanResponse(turnEl: Element | null, opts?: CleanResponseOptions): string;
  extractReadableTurnText(turnEl: Element | null, opts?: ReadableTurnTextOptions): ReadableTurnTextResult;
  extractResponseMarkdown(turnEl: Element | null): string;
  extractMarkdownFromRpcPayload(rawText: string): string;
  unwrapSingleFencedBlock(text: string): string;
  hasCodeBlockCopyButton(turnEl: Element | null): boolean;
  getTurnSignature(turnEl: Element, text: string): string;
  detectPlanFromDom(): 'FREE' | 'PRO' | 'ULTRA' | null;
  readModelForMeter(fallback?: string): string;
  readActiveModelLabel(): string | null;
  findModelSelectorControl(): HTMLElement | null;
  isRunSettingsPanelCollapsed(doc?: Document): boolean;
  findRunSettingsToggleButton(intent?: 'open' | 'close', doc?: Document): HTMLElement | null;
  readTokenCountFromDom(): number | null;
  extractResetCountdownText(text: string): string | undefined;
  findLockoutAlertSignals(): LockoutAlertSignal[];
  findLockoutAlertElements(): Element[];
  findLockoutAlertElement(): Element | null;
  inspectTurnError(turnEl: Element | null): TurnErrorInfo | null;
  findRerunButtonForTurn(turnEl: Element | null): HTMLButtonElement | null;
  findQuotaModalDismissButton(): HTMLButtonElement | null;
  findChatTitleEditButton(): HTMLButtonElement | null;
  findSavePromptDialog(): HTMLElement | null;
  findSavePromptNameInput(dialog: HTMLElement): HTMLInputElement | null;
  findSavePromptActionButton(dialog: HTMLElement, action: 'save' | 'cancel'): HTMLButtonElement | null;
  formatPrefixedChatTitle(title: string, prefix: string): { nextTitle: string; alreadyPrefixed: boolean };
}

export interface AiStudioActions {
  readPromptText(el?: HTMLElement | null): string;
  getPromptInputElement(doc?: Document): HTMLTextAreaElement | null;
  getSystemInstructionsInput(doc?: Document): HTMLTextAreaElement | null;
  readSystemInstructionsValue(doc?: Document): string | null;
  setSystemInstructionsValue(
    text: string,
    doc?: Document,
    opts?: SetSystemInstructionsOptions
  ): Promise<boolean>;
  mountSidebarPinnedSection(
    items: readonly SidebarPinnedItem[],
    callbacks?: (() => void) | SidebarPinnedCallbacks
  ): boolean;
  removeSidebarPinnedSection(): void;
  mountSidebarRecentSection(
    items: readonly SidebarRecentItem[],
    callbacks: SidebarRecentCallbacks
  ): boolean;
  removeSidebarRecentSection(): void;
  replacePromptRange(
    textarea: HTMLTextAreaElement,
    start: number,
    end: number,
    replacement: string,
    cursorOffset?: number
  ): boolean;
  setPromptText(text: string, opts?: SetPromptTextOptions): Promise<boolean>;
  writePromptTextSync(el: HTMLElement, text: string): void;
  submitPrompt(opts?: SubmitPromptOptions): Promise<boolean>;
  waitForPromptTextarea(timeoutMs?: number, signal?: AbortSignal): Promise<HTMLElement | null>;
  waitForRunSettings(timeoutMs?: number, signal?: AbortSignal): Promise<HTMLElement | null>;
  setThinkingLevel(panel: HTMLElement, targetLevel: string): Promise<boolean>;
  ensureToolsExpanded(panel: HTMLElement): Promise<void>;
  setToolToggle(toggle: HTMLElement, desiredState: boolean): Promise<boolean>;
  waitForStreamComplete(opts?: WaitForStreamOptions): Promise<StreamCompleteResult>;
  getModelTurns(): Element[];
  getLastResponseText(opts?: CleanResponseOptions): string;
  getLastResponseMarkdown(opts?: { preferredRawMarkdown?: string }): string;
  readRenderedTurns(doc?: Document): TranscriptTurn[];
  hydrateAndReadAllTurns(opts?: HydrateTurnsOptions): Promise<TranscriptTurn[]>;
  scrollToTurnIndex(index: number, doc?: Document): boolean;
  navigateToNewChat(opts?: NavigateNewChatOptions): Promise<boolean>;
  navigateToLibrary(): boolean;
  navigateToPrompt(chatId: string): boolean;
  scrubPromptBoxOverlays(killClass: string): number;
  getAvailableModels(): AvailableModelOption[];
  listAvailableModels(opts?: { signal?: AbortSignal }): Promise<AvailableModelOption[]>;
  switchModel(targetModelId: string, opts?: { signal?: AbortSignal }): Promise<boolean>;
  switchModelByQuery(
    target: { id: string; label: string },
    opts?: { signal?: AbortSignal }
  ): Promise<SwitchModelByQueryResult>;
  dismissQuotaModal(): Promise<boolean>;
  rerunLastTurn(opts?: RerunLastTurnOptions): Promise<boolean>;
  renameCurrentChat(
    prefix: string,
    signal?: AbortSignal,
    opts?: RenameCurrentChatOptions
  ): Promise<RenameChatResult>;
  mountModelTurnActionButtons(opts: TurnActionMountOptions): TurnActionMountHandle;
  mountComposerMicButton(opts: ComposerMicMountOptions): ComposerMicMountHandle;
  tagWideChatContainers(root?: Document): () => void;
  clearWideChatContainers(root?: Document): void;
  applyZenModeTargets(doc?: Document): number;
  clearZenModeTargets(doc?: Document): void;
  mountChatTopBanner(doc: Document, hostEl: HTMLElement): boolean;
  unmountChatTopBanner(doc?: Document): void;
  mountComposerShield(doc: Document, hostEl: HTMLElement): boolean;
  unmountComposerShield(doc?: Document): void;
  mountChatTurnDivider(doc: Document, afterTurnNumber: number, hostEl: HTMLElement): boolean;
  unmountChatTurnDivider(doc?: Document): void;
  mountLibraryToolbar(doc: Document, hostEl: HTMLElement): boolean;
  unmountLibraryToolbar(doc?: Document): void;
  openLibraryRow(row: LibraryRowInfo, navigateFn?: (url: string) => void): boolean;
  scrollToLibraryBucket(
    bucketHeader: string,
    doc?: Document,
    fallbackRowIndex?: number
  ): boolean;
  setLibraryRowHidden(rowEl: HTMLElement, hidden: boolean): void;
  setLibraryCompactMode(doc: Document, compact: boolean): void;
  syncLibraryRowUpdatedCell(row: LibraryRowInfo, spec: LibraryRowUpdatedSpec | null): void;
  syncLibraryRowBucket(
    row: LibraryRowInfo,
    bucketHeader: string | null,
    isFirstBucket?: boolean
  ): void;
  syncLibraryRowBadges(
    row: LibraryRowInfo,
    spec: LibraryRowBadgeSpec,
    callbacks?: LibraryRowBadgeCallbacks
  ): void;
  syncLibraryRowPinButton(
    row: LibraryRowInfo,
    spec: LibraryRowPinSpec | null,
    callbacks?: LibraryRowPinCallbacks
  ): void;
  syncLibraryRowTagButton(
    row: LibraryRowInfo,
    spec: LibraryRowTagButtonSpec | null,
    callbacks?: LibraryRowTagButtonCallbacks
  ): void;
  clearLibraryRowEnhancements(doc?: Document): void;
}

export interface AiStudioAdapter {
  selectors: AiStudioSelectors;
  actions: AiStudioActions;
}
