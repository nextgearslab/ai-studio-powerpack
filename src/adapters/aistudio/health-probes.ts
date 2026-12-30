import { sanitizeDiagnosticText } from '../../core/health';
import type { HealthMonitorApi } from '../../core/types';
import {
  OVERLAY_LINK_CLASS,
  findCollapsedNavMenuToggle,
  findLeftSidebar,
  findModelSelectorControl,
  findModelTurns,
  findPromptTextarea,
  findRunButton,
  findRunSettingsPanel,
  findUserTurns,
  getChatTurnCount,
  getCleanSidebarLabel,
  getHeaderTokenCounterStatus,
  getPromptIdFromLocation,
  getRightPanelVisibilityInfo,
  getSidebarItemCandidates,
  hasCompletedModelTurnFooter,
  inspectTurnError,
  isGenerating,
  isNewChatPath,
  isPromptPagePath,
  isRunSettingsPanelCollapsed,
  isZenModeActive,
  readModelForMeter,
} from './selectors';

const OWN_UI_SELECTOR = '#aispp-shadow-host, [data-aispp-root="1"]';
export const ICON_ELEMENT_SELECTOR =
  'mat-icon, .material-symbols-outlined, .material-symbols-rounded, .material-icons, .google-symbols';
const ICON_LIGATURE_RE = /^[a-z][a-z0-9_-]{1,39}$/;
const NG_VOLATILE_CLASS_RE = /^_ng(?:content|host)(?:-|$)/i;
const MAX_PROBE_TRACE_CHARS = 600;

const STATIC_PROMPT_SEGMENTS = new Set([
  'new_chat',
  'library',
  'history',
  'shared',
  'gallery',
  'templates',
  'create',
  'import',
]);

const KNOWN_NAV_LABELS = new Set([
  'playground',
  'history',
  'library',
  'build',
  'chat',
  'stream',
  'media',
  'images',
  'video',
  'audio',
  'decisions',
  'apps',
  'new app',
  'my apps',
  'gallery',
  'dashboard',
  'documentation',
  'docs',
  'api keys',
  'get api key',
  'new chat',
  'home',
  'usage',
]);

function normalizeNavLabelForMatch(raw: string): string {
  return raw
    .replace(/\s+(?:new|beta|preview|experimental)$/i, '')
    .trim();
}

export interface AiStudioHealthProbeOptions {
  doc?: Document;
  getPathname?: () => string;
  getHref?: () => string;
}

export function isOwnDiagnosticNode(el: Element | null): boolean {
  if (!el) return false;
  return Boolean(el.closest(OWN_UI_SELECTOR));
}

function isOwnNode(el: Element | null): boolean {
  return isOwnDiagnosticNode(el);
}

/**
 * Returns a strictly redacted route pattern safe for diagnostic reports:
 * `/prompts/<realId>` -> `/prompts/<redacted>`, while preserving static routes
 * like `/prompts/new_chat`, `/prompts/library`, and `/history`.
 */
export function getSanitizedRoutePattern(pathname?: string): string {
  const raw =
    typeof pathname === 'string' && pathname.length > 0
      ? pathname
      : typeof location !== 'undefined'
        ? location.pathname
        : '/';

  const cleanPath = raw.split(/[?#]/)[0] || '/';
  if (isNewChatPath(cleanPath)) return '/prompts/new_chat';

  const promptMatch = cleanPath.match(/^\/prompts\/([^/]+)(\/.*)?$/i);
  if (promptMatch) {
    const seg = promptMatch[1].trim();
    const rest = promptMatch[2] || '';
    if (STATIC_PROMPT_SEGMENTS.has(seg.toLowerCase())) {
      return sanitizeDiagnosticText(`/prompts/${seg.toLowerCase()}${rest ? '/<redacted>' : ''}`);
    }
    return `/prompts/<redacted>${rest ? '/<redacted>' : ''}`;
  }

  const segments = cleanPath.split('/').map((seg) => {
    if (!seg) return '';
    if (seg.length >= 12 && /[0-9]/.test(seg) && /^[A-Za-z0-9_-]+$/.test(seg)) {
      return '<redacted>';
    }
    return seg;
  });

  return sanitizeDiagnosticText(segments.join('/') || '/');
}

export function sanitizeControlAriaLabel(raw: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.replace(/\s+/g, ' ').trim();
  if (!trimmed) return null;
  if (/google\s+account/i.test(trimmed)) return 'Google Account';
  const scrubbed = sanitizeDiagnosticText(trimmed);
  return scrubbed.length > 50 ? `${scrubbed.slice(0, 47)}...` : scrubbed;
}

/**
 * Returns a trimmed class list string stripped of volatile Angular `_ngcontent-*`/`_nghost-*` tokens.
 */
export function sanitizeElementClasses(el: Element | null, maxLen = 60): string {
  if (!el) return '';
  const raw = el.getAttribute('class') || '';
  if (!raw) return '';
  const tokens = raw
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0 && !NG_VOLATILE_CLASS_RE.test(t));
  if (tokens.length === 0) return '';
  const joined = sanitizeDiagnosticText(tokens.join(' ')).trim();
  if (joined.length <= maxLen) return joined;
  return `${joined.slice(0, Math.max(0, maxLen - 3)).trimEnd()}...`;
}

/**
 * Formats an element as compact `tag.cls1.cls2` stripping volatile Angular classes.
 */
export function formatCompactElementTag(el: Element | null, maxClasses = 2): string {
  if (!el) return 'none';
  const tag = el.tagName.toLowerCase();
  const raw = el.getAttribute('class') || '';
  const classes = raw
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0 && !NG_VOLATILE_CLASS_RE.test(t))
    .slice(0, maxClasses)
    .map((t) => (t.length > 32 ? `${t.slice(0, 29)}...` : t));
  return classes.length > 0 ? `${tag}.${classes.join('.')}` : tag;
}

function readSingleIconLigature(iconNode: Element): string | null {
  const candidates = [
    iconNode.getAttribute('fonticon'),
    iconNode.getAttribute('svgicon'),
    iconNode.textContent,
  ];
  for (const raw of candidates) {
    if (!raw) continue;
    const cleaned = raw.trim();
    if (ICON_LIGATURE_RE.test(cleaned)) {
      return cleaned;
    }
  }
  return null;
}

/**
 * Extracts icon ligatures ONLY from known Material / Google icon elements.
 * NEVER reads arbitrary element textContent.
 */
export function extractIconLigaturesFromElement(el: Element, includeSelf = true): string[] {
  const icons: string[] = [];
  const pushIfValid = (node: Element) => {
    const ligature = readSingleIconLigature(node);
    if (ligature && !icons.includes(ligature)) {
      icons.push(ligature);
    }
  };

  if (includeSelf && el.matches(ICON_ELEMENT_SELECTOR)) {
    pushIfValid(el);
  }
  const iconNodes = el.querySelectorAll(ICON_ELEMENT_SELECTOR);
  for (const iconNode of iconNodes) {
    pushIfValid(iconNode);
  }
  return icons;
}

function capTrace(raw: string, maxLen = MAX_PROBE_TRACE_CHARS): string {
  const cleaned = sanitizeDiagnosticText(raw).replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, Math.max(0, maxLen - 3)).trimEnd()}...`;
}

function uniqueElements(items: Array<Element | null | undefined>): Element[] {
  const seen = new Set<Element>();
  const out: Element[] = [];
  for (const item of items) {
    if (!item || seen.has(item) || isOwnNode(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

function collectControlDescriptors(roots: Element[], maxItems: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];

  for (const root of roots) {
    if (isOwnNode(root)) continue;
    const controls = root.querySelectorAll(
      'button, [role="button"], [role="combobox"], [role="switch"]'
    );
    for (const ctrl of controls) {
      if (isOwnNode(ctrl)) continue;
      if (ctrl.closest('ms-code-block, pre, ms-thought-chunk')) continue;

      const tag = ctrl.tagName.toLowerCase();
      const role = ctrl.getAttribute('role')?.trim();
      const aria = sanitizeControlAriaLabel(ctrl.getAttribute('aria-label'));
      const icons = extractIconLigaturesFromElement(ctrl, true);

      if (!aria && icons.length === 0 && !role) continue;

      const parts: string[] = [tag];
      if (role && role !== 'button') parts.push(`role=${role}`);
      if (aria) parts.push(`aria="${aria}"`);
      if (icons.length > 0) parts.push(`icon=${icons.join(',')}`);
      const desc = parts.join(' ');
      if (!seen.has(desc)) {
        seen.add(desc);
        out.push(desc);
        if (out.length >= maxItems) return out;
      }
    }
  }

  return out;
}

function collectTurnButtonDescriptors(roots: Element[], maxItems = 12): string[] {
  const seenDescs = new Set<string>();
  const out: string[] = [];

  const scanPass = (skipThoughtChunk: boolean): void => {
    const excludedSelector = skipThoughtChunk
      ? 'ms-code-block, pre, ms-thought-chunk'
      : 'ms-code-block, pre';

    for (const root of roots) {
      if (isOwnNode(root)) continue;
      const controls = root.querySelectorAll('button, [role="button"]');
      for (const ctrl of controls) {
        if (isOwnNode(ctrl)) continue;
        if (ctrl.closest(excludedSelector)) continue;

        const tag = ctrl.tagName.toLowerCase();
        const role = ctrl.getAttribute('role')?.trim();
        const aria = sanitizeControlAriaLabel(ctrl.getAttribute('aria-label'));
        const icons = extractIconLigaturesFromElement(ctrl, true);
        const cls = sanitizeElementClasses(ctrl, 48);
        const parentDesc = formatCompactElementTag(ctrl.parentElement);
        const grandParentDesc = formatCompactElementTag(ctrl.parentElement?.parentElement ?? null);

        const parts: string[] = [tag];
        if (role && role !== 'button') parts.push(`role=${role}`);
        if (aria) parts.push(`aria="${aria}"`);
        if (icons.length > 0) parts.push(`icon=${icons.join(',')}`);
        if (cls) parts.push(`cls="${cls}"`);
        parts.push(`in=${parentDesc} > ${grandParentDesc}`);

        const desc = parts.join(' ');
        if (!seenDescs.has(desc)) {
          seenDescs.add(desc);
          out.push(desc);
          if (out.length >= maxItems) return;
        }
      }
    }
  };

  scanPass(true);
  if (out.length === 0) {
    scanPass(false);
  }
  return out;
}

interface TurnStructuralStats {
  total: number;
  rendered: number;
  withButtons: number;
  modelTurns: number;
  turnOptionsCount: number;
  activityStepsCount: number;
  lastModelTurn: Element | null;
  lastTurnWithButtons: Element | null;
  lastModelRole: string;
  lastModelCls: string;
  lastModelChildTags: string[];
}

function findModelTurnsInDoc(doc: Document, allTurns: Element[]): Element[] {
  if (doc === document) {
    return findModelTurns();
  }
  return allTurns.filter((t) =>
    Boolean(
      t.querySelector('[data-turn-role="Model"], .chat-turn-container.model, .model-prompt-container') ||
        (t.getAttribute('data-turn-role') || '').toLowerCase() === 'model'
    )
  );
}

function collectTurnStats(doc: Document): TurnStructuralStats {
  const allTurns = Array.from(doc.querySelectorAll('ms-chat-turn')).filter((el) => !isOwnNode(el));
  const rendered = allTurns.filter((t) => t.childElementCount > 0).length;
  const turnsWithButtons = allTurns.filter((t) =>
    Array.from(t.querySelectorAll('button')).some((b) => !isOwnNode(b))
  );
  const turnOptionsCount = Array.from(doc.querySelectorAll('ms-chat-turn-options')).filter(
    (el) => !isOwnNode(el)
  ).length;
  const activityStepsCount = Array.from(doc.querySelectorAll('ms-agent-activity-steps')).filter(
    (el) => !isOwnNode(el)
  ).length;

  const modelTurns = findModelTurnsInDoc(doc, allTurns);
  const lastModelTurn = modelTurns.length > 0 ? modelTurns[modelTurns.length - 1] : null;
  const lastTurnWithButtons =
    turnsWithButtons.length > 0 ? turnsWithButtons[turnsWithButtons.length - 1] : null;

  const roleHolder = lastModelTurn
    ? lastModelTurn.hasAttribute('data-turn-role')
      ? lastModelTurn
      : lastModelTurn.querySelector('[data-turn-role]')
    : null;
  const lastModelRole = sanitizeDiagnosticText(roleHolder?.getAttribute('data-turn-role') || '').trim() || 'none';
  const lastModelCls =
    sanitizeElementClasses(lastModelTurn, 60) ||
    sanitizeElementClasses(roleHolder, 60) ||
    'none';
  const lastModelChildTags = lastModelTurn
    ? Array.from(lastModelTurn.children)
        .filter((c) => !isOwnNode(c))
        .slice(0, 6)
        .map((c) => formatCompactElementTag(c))
    : [];

  return {
    total: allTurns.length,
    rendered,
    withButtons: turnsWithButtons.length,
    modelTurns: modelTurns.length,
    turnOptionsCount,
    activityStepsCount,
    lastModelTurn,
    lastTurnWithButtons,
    lastModelRole,
    lastModelCls,
    lastModelChildTags,
  };
}

/**
 * Collects a strictly structure-only snapshot of AI Studio's live DOM for diagnostics.
 * NEVER captures chat message prose, user prompts, textarea/input values, chat titles,
 * emails, or real prompt IDs.
 */
export function collectSanitizedDomHints(
  doc: Document = document,
  pathnameOverride?: string
): string {
  const route = getSanitizedRoutePattern(
    pathnameOverride ?? doc.defaultView?.location?.pathname
  );

  // 1. Count mounted ms-* custom element tag names via TreeWalker (skips Powerpack's own
  //    subtree via FILTER_REJECT in O(1) without calling closest() or querySelectorAll('*'))
  const tagCounts = new Map<string, number>();
  const walkRoot = doc.body || doc.documentElement;
  if (walkRoot && typeof doc.createTreeWalker === 'function' && typeof NodeFilter !== 'undefined') {
    const walker = doc.createTreeWalker(walkRoot, NodeFilter.SHOW_ELEMENT, {
      acceptNode(node: Node): number {
        const el = node as Element;
        if (el.id === 'aispp-shadow-host' || el.getAttribute('data-aispp-root') === '1') {
          return NodeFilter.FILTER_REJECT;
        }
        return el.tagName.startsWith('MS-') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
      },
    });
    let current = walker.nextNode() as Element | null;
    while (current) {
      const tag = current.tagName.toLowerCase();
      tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
      current = walker.nextNode() as Element | null;
    }
  }

  const sortedTags = Array.from(tagCounts.entries())
    .sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : a[0].localeCompare(b[0])))
    .slice(0, 30);

  // 2. Collect control metadata (tag, role, sanitized aria-label, Material icon ligatures)
  const headerRoots = Array.from(
    doc.querySelectorAll('ms-prompt-header, ms-header, header, .prompt-header')
  ).filter((el) => !isOwnNode(el));

  const composerRoots = Array.from(
    doc.querySelectorAll('ms-prompt-box, ms-prompt-input-wrapper, ms-chunk-input, footer')
  ).filter((el) => !isOwnNode(el));

  const turnStats = collectTurnStats(doc);
  const footerRoots = uniqueElements([turnStats.lastModelTurn, turnStats.lastTurnWithButtons]);
  let footerControls = collectTurnButtonDescriptors(footerRoots, 12);
  if (footerControls.length === 0 && turnStats.turnOptionsCount > 0) {
    const optionsEls = Array.from(doc.querySelectorAll('ms-chat-turn-options')).filter(
      (el) => !isOwnNode(el)
    );
    if (optionsEls.length > 0) {
      footerControls = collectTurnButtonDescriptors([optionsEls[optionsEls.length - 1]], 12);
    }
  }

  const headerControls = collectControlDescriptors(headerRoots, 12);
  const composerControls = collectControlDescriptors(composerRoots, 12);
  const rightPanelInfo = getRightPanelVisibilityInfo(doc);

  const footerSummary =
    footerControls.length > 0
      ? footerControls.join(' | ')
      : turnStats.total > 0
        ? `no-buttons (turns=${turnStats.total} rendered=${turnStats.rendered} options=${turnStats.turnOptionsCount} activitySteps=${turnStats.activityStepsCount} lastModelChildren=${turnStats.lastModelChildTags.join(',') || 'none'})`
        : 'none';

  const lines: string[] = [
    `route: ${route}`,
    `right-panel: open=${rightPanelInfo.open} panels=${rightPanelInfo.panels}`,
    `ms-elements (${tagCounts.size} distinct): ${
      sortedTags.length > 0
        ? sortedTags.map(([tag, count]) => `${tag} (${count})`).join(', ')
        : 'none'
    }`,
    `header-controls: ${headerControls.length > 0 ? headerControls.join(' | ') : 'none'}`,
    `composer-controls: ${composerControls.length > 0 ? composerControls.join(' | ') : 'none'}`,
    `turn-stats: total=${turnStats.total} rendered=${turnStats.rendered} withButtons=${turnStats.withButtons} modelTurns=${turnStats.modelTurns} options=${turnStats.turnOptionsCount} activitySteps=${turnStats.activityStepsCount} lastModelRole=${turnStats.lastModelRole} lastModelCls="${turnStats.lastModelCls}"`,
    `turn-footer-controls: ${footerSummary}`,
  ];

  return sanitizeDiagnosticText(lines.join('\n'));
}

function isSidebarCollapsed(doc: Document): boolean {
  const navNodes = Array.from(
    doc.querySelectorAll<HTMLElement>('nav, aside, ms-navbar, mat-sidenav, [role="navigation"]')
  ).filter((el) => !isOwnNode(el));

  if (navNodes.length === 0) return false;

  // If every navigation container is explicitly hidden/collapsed, treat sidebar as collapsed
  return navNodes.every((el) => {
    if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return true;
    if (el.getAttribute('aria-expanded') === 'false') return true;
    if (el.style.display === 'none' || el.style.visibility === 'hidden') return true;
    if (el.classList.contains('collapsed')) return true;
    if (el.tagName === 'MAT-SIDENAV' && !el.classList.contains('mat-drawer-opened')) {
      const style = doc.defaultView?.getComputedStyle?.(el);
      if (style && (style.visibility === 'hidden' || style.display === 'none')) return true;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.width < 48;
  });
}

function hasReadableTitleElement(doc: Document): boolean {
  const titleEl =
    doc.querySelector<HTMLInputElement>('ms-prompt-header input') ||
    doc.querySelector<HTMLElement>('[data-test-id="prompt-title"]') ||
    doc.querySelector<HTMLElement>('ms-prompt-header h1, header h1, h1');
  if (!titleEl || isOwnNode(titleEl)) return false;
  const raw =
    'value' in titleEl
      ? String((titleEl as HTMLInputElement).value || '')
      : String(titleEl.textContent || '');
  return raw.trim().length > 0;
}

/**
 * Registers all route-aware Google AI Studio DOM contract probes on the core HealthMonitor.
 * Returns a single disposer that cleanly unregisters all probes.
 */
export function registerAiStudioHealthProbes(
  health: HealthMonitorApi,
  options: AiStudioHealthProbeOptions = {}
): () => void {
  const doc = options.doc ?? document;
  const getPathname =
    options.getPathname ?? (() => doc.defaultView?.location?.pathname ?? location.pathname);
  const getHref = options.getHref ?? (() => doc.defaultView?.location?.href ?? location.href);

  const isOnPromptRoute = () => isPromptPagePath(getPathname());
  const isActiveChatWithTurns = () =>
    Boolean(getPromptIdFromLocation(getHref())) &&
    getChatTurnCount(doc) > 0 &&
    !isGenerating();

  const disposers: Array<() => void> = [];

  // 1. Playground Core Controls (/prompts/*)
  disposers.push(
    health.registerCheck({
      id: 'dom:prompt-input',
      name: 'Prompt Input Textarea',
      category: 'dom',
      applies: isOnPromptRoute,
      run: () => {
        const el = findPromptTextarea();
        if (el) {
          const parentMs = el.closest('*')?.parentElement?.tagName.toLowerCase();
          return {
            status: 'ok',
            details: `Matched <${el.tagName.toLowerCase()}>${parentMs?.startsWith('ms-') ? ` inside <${parentMs}>` : ''}`,
          };
        }
        const rawInputNodes = Array.from(
          doc.querySelectorAll('textarea, [contenteditable="true"]')
        ).filter((n) => !isOwnNode(n));
        const inputTrace = rawInputNodes
          .slice(0, 4)
          .map(
            (n) =>
              `${formatCompactElementTag(n)} in=${formatCompactElementTag(n.parentElement)} > ${formatCompactElementTag(n.parentElement?.parentElement ?? null)}`
          )
          .join(' ; ');
        const composerTags = Array.from(
          doc.querySelectorAll('ms-prompt-box, ms-prompt-input-wrapper, ms-chunk-input, footer')
        )
          .filter((n) => !isOwnNode(n))
          .slice(0, 4)
          .map((n) => formatCompactElementTag(n))
          .join(',');
        return {
          status: 'error',
          details: 'Prompt textarea selector did not match any composer input',
          hint: `Found ${rawInputNodes.length} raw textarea/contenteditable node(s) on route ${getSanitizedRoutePattern(getPathname())}`,
          trace: capTrace(
            `route=${getSanitizedRoutePattern(getPathname())} composers=${composerTags || 'none'} rawInputs(${rawInputNodes.length})=${inputTrace || 'none'}`
          ),
        };
      },
    })
  );

  disposers.push(
    health.registerCheck({
      id: 'dom:run-button',
      name: 'Run / Stop Button',
      category: 'dom',
      applies: isOnPromptRoute,
      run: () => {
        const btn = findRunButton();
        if (btn) {
          return {
            status: 'ok',
            details: 'Matched Run/Stop button control',
          };
        }
        const composerRoots = Array.from(
          doc.querySelectorAll('ms-prompt-box, ms-prompt-input-wrapper, footer')
        ).filter((el) => !isOwnNode(el));
        const hints = collectControlDescriptors(composerRoots, 6);
        const btnTrace = collectTurnButtonDescriptors(composerRoots, 8);
        return {
          status: 'error',
          details: 'Run/Stop button selector did not match',
          hint: hints.length > 0 ? `Composer controls: ${hints.join(' | ')}` : 'No composer buttons detected',
          trace: capTrace(
            `composerRoots=${composerRoots.map((r) => formatCompactElementTag(r)).join(',') || 'none'} | btns=${btnTrace.join(' ; ') || 'none'}`
          ),
        };
      },
    })
  );

  disposers.push(
    health.registerCheck({
      id: 'dom:model-selector',
      name: 'Model Selector Control',
      category: 'dom',
      applies: isOnPromptRoute,
      run: () => {
        const ctrl = findModelSelectorControl();
        const detectedModel = readModelForMeter('unknown');
        if (ctrl && detectedModel !== 'unknown') {
          return {
            status: 'ok',
            details: `Matched model selector (${detectedModel})`,
          };
        }
        if (detectedModel !== 'unknown') {
          return {
            status: 'ok',
            details: `Model readable (${detectedModel}); selector control collapsed or indirect`,
          };
        }
        if (ctrl) {
          return {
            status: 'warn',
            details: 'Model selector control matched, but active model ID could not be parsed',
            hint: `Control tag: <${ctrl.tagName.toLowerCase()}>`,
            trace: capTrace(
              `ctrl=${formatCompactElementTag(ctrl)} in=${formatCompactElementTag(ctrl.parentElement)} > ${formatCompactElementTag(ctrl.parentElement?.parentElement ?? null)}`
            ),
          };
        }
        const hasPanel = Boolean(findRunSettingsPanel());
        const rightPanel = getRightPanelVisibilityInfo(doc);
        return {
          status: 'warn',
          details: hasPanel
            ? 'Run Settings panel is mounted, but model selector control did not match'
            : 'Model selector not found (Run Settings panel may be collapsed or selector drifted)',
          trace: capTrace(
            `hasPanel=${hasPanel} rightPanelOpen=${rightPanel.open} panels=${rightPanel.panels}`
          ),
        };
      },
    })
  );

  disposers.push(
    health.registerCheck({
      id: 'dom:sidebar-nav',
      name: 'Sidebar Navigation',
      category: 'dom',
      applies: isOnPromptRoute,
      run: () => {
        const sidebar = findLeftSidebar();
        if (!sidebar || isSidebarCollapsed(doc)) {
          if (findCollapsedNavMenuToggle(doc)) {
            return {
              status: 'ok',
              details: 'Left sidebar is collapsed (navigation menu button present)',
            };
          }
          if (isZenModeActive(doc)) {
            return {
              status: 'ok',
              details: 'Left sidebar is collapsed (Zen Mode active)',
            };
          }
          if (isSidebarCollapsed(doc)) {
            return {
              status: 'ok',
              details: 'Left sidebar is collapsed',
            };
          }
          const navHosts = Array.from(
            doc.querySelectorAll('nav, aside, ms-navbar, mat-sidenav, ms-header, header')
          )
            .filter((el) => !isOwnNode(el))
            .slice(0, 6)
            .map((el) => formatCompactElementTag(el));
          return {
            status: 'warn',
            details: 'Left sidebar container did not match expected navigation selectors',
            trace: capTrace(`navHosts=${navHosts.join(',') || 'none'}`),
          };
        }
        const navItems = Array.from(
          new Set<HTMLElement>([
            ...getSidebarItemCandidates(sidebar),
            ...Array.from(
              sidebar.querySelectorAll<HTMLElement>(`a[href]:not(.${OVERLAY_LINK_CLASS})`)
            ),
          ])
        ).filter((el) => !isOwnNode(el));

        const recognizedLabels = new Set<string>();
        for (const item of navItems) {
          const label = normalizeNavLabelForMatch(getCleanSidebarLabel(item));
          if (label && KNOWN_NAV_LABELS.has(label)) {
            recognizedLabels.add(label);
          }
        }

        if (navItems.length > 0) {
          return {
            status: 'ok',
            details: `Matched sidebar with ${navItems.length} item(s) (${recognizedLabels.size} recognized nav label${recognizedLabels.size === 1 ? '' : 's'})`,
          };
        }
        return {
          status: 'warn',
          details: 'Sidebar container found, but 0 navigation items matched',
          trace: capTrace(
            `sidebar=${formatCompactElementTag(sidebar)} childCount=${sidebar.childElementCount} children=${Array.from(sidebar.children)
              .slice(0, 5)
              .map((c) => formatCompactElementTag(c))
              .join(',') || 'none'}`
          ),
        };
      },
    })
  );

  // 2. Active Chat Turn Contracts (/prompts/<realId>, >=1 rendered turn, not generating)
  disposers.push(
    health.registerCheck({
      id: 'dom:model-turns',
      name: 'Model Turn Elements',
      category: 'dom',
      applies: isActiveChatWithTurns,
      run: () => {
        const modelTurns = findModelTurns();
        if (modelTurns.length > 0) {
          return {
            status: 'ok',
            details: `Matched ${modelTurns.length} model turn element(s)`,
          };
        }
        const totalTurns = getChatTurnCount(doc);
        const userTurns = findUserTurns().length;
        const turnStats = collectTurnStats(doc);
        const roles = Array.from(
          new Set(
            Array.from(doc.querySelectorAll('ms-chat-turn [data-turn-role], ms-chat-turn[data-turn-role]'))
              .filter((el) => !isOwnNode(el))
              .map((el) => sanitizeDiagnosticText(el.getAttribute('data-turn-role') || '').trim())
              .filter(Boolean)
          )
        ).slice(0, 6);
        const trace = capTrace(
          `turns=${turnStats.total} rendered=${turnStats.rendered} withBtn=${turnStats.withButtons} user=${userTurns} roles=${roles.join(',') || 'none'} opts=${turnStats.turnOptionsCount} steps=${turnStats.activityStepsCount}`
        );
        if (totalTurns > userTurns) {
          return {
            status: 'error',
            details: `Found ${totalTurns} chat turn(s) (${userTurns} user) but 0 matched model turn selectors`,
            trace,
          };
        }
        return {
          status: 'warn',
          details: `Found ${totalTurns} turn(s), all classified as user turns (0 model turns matched)`,
          trace,
        };
      },
    })
  );

  disposers.push(
    health.registerCheck({
      id: 'dom:turn-footer',
      name: 'Model Turn Action Footer',
      category: 'dom',
      applies: () => isActiveChatWithTurns() && findModelTurns().length > 0,
      run: () => {
        const turns = findModelTurns();
        let withFooter = 0;
        let renderedCount = 0;
        let latestCompletedTurn: Element | null = null;

        for (const turn of turns) {
          const isRendered =
            turn.childElementCount > 0 || (turn.textContent || '').trim().length > 0;
          if (isRendered) {
            renderedCount++;
          }
          const hasFooter = hasCompletedModelTurnFooter(turn);
          if (hasFooter) {
            withFooter++;
            latestCompletedTurn = turn;
          } else if (!inspectTurnError(turn)?.isError) {
            latestCompletedTurn = turn;
          }
        }

        if (!latestCompletedTurn) {
          return {
            status: 'ok',
            details: `All ${turns.length} model turn(s) are error turns (no completion footer expected)`,
          };
        }

        const latestHasFooter = hasCompletedModelTurnFooter(latestCompletedTurn);
        if (latestHasFooter && withFooter > 0) {
          return {
            status: 'ok',
            details:
              withFooter < turns.length
                ? `Latest completed model turn exposes expected action footer (${withFooter}/${turns.length} mounted in viewport)`
                : `Latest completed model turn exposes expected action footer (${withFooter}/${turns.length} mounted)`,
          };
        }

        if (withFooter > 0) {
          return {
            status: 'ok',
            details: `${withFooter}/${turns.length} model turn(s) expose action footer (agent-step / multi-chunk turns skip footers)`,
          };
        }

        if (renderedCount === 0) {
          return {
            status: 'ok',
            details: `0/${turns.length} model turn(s) rendered in viewport (no footer expected yet)`,
          };
        }

        const turnStats = collectTurnStats(doc);
        const traceRoots = uniqueElements([latestCompletedTurn, turnStats.lastTurnWithButtons]);
        const footerHints = collectControlDescriptors([latestCompletedTurn], 8);
        const turnBtnDescs = collectTurnButtonDescriptors(traceRoots, 12);
        const btnSummary =
          turnBtnDescs.length > 0
            ? turnBtnDescs.join(' ; ')
            : `none (children=${turnStats.lastModelChildTags.join(',') || 'none'})`;
        const trace = capTrace(
          `turns=${turnStats.total} rendered=${turnStats.rendered} withBtn=${turnStats.withButtons} model=${turnStats.modelTurns} opts=${turnStats.turnOptionsCount} steps=${turnStats.activityStepsCount} lastRole=${turnStats.lastModelRole} lastCls="${turnStats.lastModelCls}" | btns=${btnSummary}`
        );
        return {
          status: 'warn',
          details: `0/${turns.length} model turn(s) expose expected action footer (div.turn-action-strip / copy / more_vert / rerun / thumb_up)`,
          hint:
            footerHints.length > 0
              ? `Last turn controls: ${footerHints.join(' | ')}`
              : turnBtnDescs.length > 0
                ? `Detected buttons: ${turnBtnDescs.slice(0, 4).join(' | ')}`
                : 'No div.turn-action-strip or action buttons (copy / more_vert / rerun) found inside model turns',
          trace,
        };
      },
    })
  );

  disposers.push(
    health.registerCheck({
      id: 'dom:chat-title-and-tokens',
      name: 'Chat Title & Token Counter',
      category: 'dom',
      applies: isActiveChatWithTurns,
      run: () => {
        const hasTitle = hasReadableTitleElement(doc);
        const tokenStatus = getHeaderTokenCounterStatus(doc);

        if (hasTitle && tokenStatus.found && !tokenStatus.loading) {
          return {
            status: 'ok',
            details: 'Chat title element and header token counter are readable',
          };
        }
        if (hasTitle && tokenStatus.found && tokenStatus.loading) {
          return {
            status: 'ok',
            details: 'Chat title matched; header token counter is currently recalculating',
          };
        }
        if (hasTitle && isRunSettingsPanelCollapsed(doc)) {
          return {
            status: 'ok',
            details: 'Chat title matched (token counter panel collapsed)',
          };
        }
        const rightPanel = getRightPanelVisibilityInfo(doc);
        const headerTags = Array.from(
          doc.querySelectorAll('ms-prompt-header, ms-header, ms-token-status, ms-token-count')
        )
          .filter((el) => !isOwnNode(el))
          .slice(0, 6)
          .map((el) => formatCompactElementTag(el));
        const trace = capTrace(
          `hasTitle=${hasTitle} tokenFound=${tokenStatus.found} tokenLoading=${tokenStatus.loading} rightPanelOpen=${rightPanel.open} panels=${rightPanel.panels} nodes=${headerTags.join(',') || 'none'}`
        );
        if (hasTitle || tokenStatus.found) {
          return {
            status: 'warn',
            details: hasTitle
              ? 'Chat title element matched, but token counter was not found'
              : 'Token counter readable, but chat title element did not match',
            trace,
          };
        }
        return {
          status: 'warn',
          details: 'Neither chat title element nor token counter matched',
          trace,
        };
      },
    })
  );

  return () => {
    for (const dispose of disposers) {
      dispose();
    }
  };
}
