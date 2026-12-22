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
  startTimeoutMs?: number;
  skipCodeBlocks?: boolean;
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

export interface AiStudioSelectors {
  readonly TOOL_LABELS: readonly string[];
  isNewChatPath(pathname?: string): boolean;
  isPromptPagePath(pathname?: string): boolean;
  getUrlModel(urlStr?: string): string | null;
  getCurrentChatId(urlStr?: string): string;
  getCurrentChatTitle(): string;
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
  isNewChatTriggerClick(target: EventTarget | null): boolean;
  isRunSettingsInteraction(target: EventTarget | null): boolean;
  findLeftSidebar(): HTMLElement | null;
  getSidebarItemCandidates(sidebar: HTMLElement): HTMLElement[];
  getCleanSidebarLabel(el: HTMLElement): string;
  isAlreadyNativeLink(el: HTMLElement): boolean;
  getAngularRouterLink(el: HTMLElement): string | null;
  findMicButton(): HTMLButtonElement | null;
  getMicSnapshot(btn: HTMLElement | null): MicSnapshot | null;
  isMicActive(btn: HTMLElement | null, restingSnapshot: MicSnapshot | null, fallbackKnown: boolean): boolean;
  findModelTurns(): Element[];
  extractCleanResponse(turnEl: Element | null, opts?: CleanResponseOptions): string;
  extractResponseMarkdown(turnEl: Element | null): string;
  extractMarkdownFromRpcPayload(rawText: string): string;
  unwrapSingleFencedBlock(text: string): string;
  hasCodeBlockCopyButton(turnEl: Element | null): boolean;
  getTurnSignature(turnEl: Element, text: string): string;
  detectPlanFromDom(): 'FREE' | 'PRO' | 'ULTRA' | null;
  readModelForMeter(fallback?: string): string;
  readTokenCountFromDom(): number | null;
  findLockoutAlertElements(): Element[];
  findLockoutAlertElement(): Element | null;
}

export interface AiStudioActions {
  readPromptText(el?: HTMLElement | null): string;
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
  navigateToNewChat(opts?: NavigateNewChatOptions): Promise<boolean>;
  scrubPromptBoxOverlays(killClass: string): number;
}

export interface AiStudioAdapter {
  selectors: AiStudioSelectors;
  actions: AiStudioActions;
}
