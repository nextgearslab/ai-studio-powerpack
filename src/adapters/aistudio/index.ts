import { aistudioActions } from './actions';
import { aistudioSelectors } from './selectors';
import type { AiStudioAdapter } from './types';

export {
  aistudioActions,
  aistudioSelectors,
};
export {
  BUILTIN_AI_STUDIO_MODELS,
  clearObservedModelsCache,
  getAvailableModels,
  getPromptInputElement,
  getSystemInstructionsInput,
  mountComposerMicButton,
  mountSidebarPinnedSection,
  navigateToLibrary,
  readSystemInstructionsValue,
  removeSidebarPinnedSection,
  replacePromptRange,
  setSystemInstructionsValue,
  switchModelByQuery,
} from './actions';
export {
  hydrateAndReadAllTurns,
  readRenderedTurns,
  scrollToTurnIndex,
} from './transcript';
export {
  countTurnActionButtons,
  findModelCarouselRows,
  findModelDrawerSearchInput,
  findModelSelectionDrawer,
  findRunSettingsToggleButton,
  getChatTurnCount,
  getHeaderTokenCount,
  getHeaderTokenCounterStatus,
  getPromptIdFromLocation,
  getUnsentPromptText,
  hasCompletedModelTurnFooter,
  isLockoutRelatedMutation,
  isModelSelectionDrawerOpen,
  isMutatingChatControl,
  isPromptBoxRelatedMutation,
  isRunSettingsPanelCollapsed,
  isSidebarRelatedMutation,
  isStreamingContentMutation,
  readCarouselRowModelInfo,
  readChatTitleFromDom,
  stripModelBadgeText,
} from './selectors';
export {
  LIBRARY_BADGES_ATTR,
  LIBRARY_BUCKET_HEADER_ATTR,
  LIBRARY_COMPACT_ATTR,
  LIBRARY_PIN_BTN_ATTR,
  LIBRARY_PIN_CELL_ATTR,
  LIBRARY_PIN_COL_ATTR,
  LIBRARY_PIN_HEADER_ATTR,
  LIBRARY_PIN_WRAP_ATTR,
  LIBRARY_TAG_BTN_ATTR,
  LIBRARY_TAG_CELL_ATTR,
  LIBRARY_TAG_COL_ATTR,
  LIBRARY_TAG_HEADER_ATTR,
  LIBRARY_ROW_HIDDEN_ATTR,
  LIBRARY_ROW_META_ATTR,
  LIBRARY_STYLE_ATTR,
  LIBRARY_TOOLBAR_ATTR,
  LIBRARY_UPDATED_DISPLAY_ATTR,
  LIBRARY_UPDATED_ENHANCED_ATTR,
  LIBRARY_NATIVE_UPDATED_ATTR,
  clearLibraryRowEnhancements,
  ensureLibraryPageStyles,
  getLibraryElements,
  getLibraryRows,
  getLibrarySearchQuery,
  isLibraryLightTheme,
  isLibraryRoute,
  mountLibraryToolbar,
  openLibraryRow,
  scrollToLibraryBucket,
  setLibraryCompactMode,
  setLibraryRowHidden,
  syncLibraryRowBadges,
  syncLibraryRowBucket,
  syncLibraryRowPinButton,
  syncLibraryRowTagButton,
  syncLibraryRowUpdatedCell,
  unmountLibraryToolbar,
} from './library';
export {
  extractMarkdownFromRpcPayload,
  extractReadableTurnText,
  extractResponseMarkdown,
  hasCodeBlockCopyButton,
  hasFencedCodeBlock,
  hasRenderedCodeBlock,
  isTimestampOrChromeOnly,
  unwrapSingleFencedBlock,
} from './extraction';
export {
  WIDE_CHAT_ATTR,
  WIDE_CHAT_CODE_SELECTORS,
  WIDE_CHAT_PROSE_SELECTORS,
  ZEN_HIDE_ATTR,
  applyZenModeTargets,
  clearWideChatContainers,
  clearZenModeTargets,
  tagWideChatContainers,
  type WideChatRole,
} from './layout';
export {
  collectSanitizedDomHints,
  getSanitizedRoutePattern,
  registerAiStudioHealthProbes,
  type AiStudioHealthProbeOptions,
} from './health-probes';
export {
  cancelActiveDomPicker,
  extractSanitizedElementTree,
  startSanitizedDomPicker,
  type DomPickerOptions,
  type ExtractElementTreeOptions,
  type SanitizedPickerButtonDescriptor,
  type SanitizedPickerNode,
  type SanitizedPickerPayload,
} from './dom-picker';
export * from './types';

export const aistudioAdapter: AiStudioAdapter = {
  selectors: aistudioSelectors,
  actions: aistudioActions,
};
