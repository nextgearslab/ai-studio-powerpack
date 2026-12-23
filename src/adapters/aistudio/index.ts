import { aistudioActions } from './actions';
import { aistudioSelectors } from './selectors';
import type { AiStudioAdapter } from './types';

export { aistudioActions, aistudioSelectors };
export {
  extractMarkdownFromRpcPayload,
  extractReadableTurnText,
  extractResponseMarkdown,
  hasCodeBlockCopyButton,
  isTimestampOrChromeOnly,
  unwrapSingleFencedBlock,
} from './extraction';
export * from './types';

export const aistudioAdapter: AiStudioAdapter = {
  selectors: aistudioSelectors,
  actions: aistudioActions,
};
