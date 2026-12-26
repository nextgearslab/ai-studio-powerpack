import { aistudioActions } from './actions';
import { aistudioSelectors } from './selectors';
import type { AiStudioAdapter } from './types';

export {
  aistudioActions,
  aistudioSelectors,
};
export {
  getPromptInputElement,
  getSystemInstructionsInput,
  mountSidebarPinnedSection,
  readSystemInstructionsValue,
  removeSidebarPinnedSection,
  replacePromptRange,
  setSystemInstructionsValue,
} from './actions';
export {
  hydrateAndReadAllTurns,
  readRenderedTurns,
  scrollToTurnIndex,
} from './transcript';
export {
  countTurnActionButtons,
  getChatTurnCount,
  getHeaderTokenCount,
  getPromptIdFromLocation,
  getUnsentPromptText,
  hasCompletedModelTurnFooter,
  isLockoutRelatedMutation,
  isMutatingChatControl,
  isPromptBoxRelatedMutation,
  isSidebarRelatedMutation,
  isStreamingContentMutation,
  readChatTitleFromDom,
} from './selectors';
export {
  extractMarkdownFromRpcPayload,
  extractReadableTurnText,
  extractResponseMarkdown,
  hasCodeBlockCopyButton,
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
export * from './types';

export const aistudioAdapter: AiStudioAdapter = {
  selectors: aistudioSelectors,
  actions: aistudioActions,
};
