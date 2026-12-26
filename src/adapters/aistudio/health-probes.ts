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
const MATERIAL_ICON_SELECTOR =
  'mat-icon, .material-symbols-outlined, .material-symbols-rounded, .material-icons';
const ICON_LIGATURE_RE = /^[a-z][a-z0-9_]{1,39}$/;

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

function isOwnNode(el: Element | null): boolean {
  if (!el) return false;
  return Boolean(el.closest(OWN_UI_SELECTOR));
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

function sanitizeControlAriaLabel(raw: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.replace(/\s+/g, ' ').trim();
  if (!trimmed) return null;
  if (/google\s+account/i.test(trimmed)) return 'Google Account';
  const scrubbed = sanitizeDiagnosticText(trimmed);
  return scrubbed.length > 50 ? `${scrubbed.slice(0, 47)}...` : scrubbed;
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

      const icons: string[] = [];
      const iconNodes = ctrl.querySelectorAll(MATERIAL_ICON_SELECTOR);
      for (const iconNode of iconNodes) {
        const ligature = (iconNode.textContent || '').trim();
        if (ICON_LIGATURE_RE.test(ligature) && !icons.includes(ligature)) {
          icons.push(ligature);
        }
      }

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

  const modelTurns = doc === document ? findModelTurns() : Array.from(doc.querySelectorAll('ms-chat-turn'));
  const lastModelTurn = modelTurns.length > 0 ? modelTurns[modelTurns.length - 1] : null;
  const footerRoots = lastModelTurn ? [lastModelTurn] : [];

  const headerControls = collectControlDescriptors(headerRoots, 12);
  const composerControls = collectControlDescriptors(composerRoots, 12);
  const footerControls = collectControlDescriptors(footerRoots, 12);
  const rightPanelInfo = getRightPanelVisibilityInfo(doc);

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
    `turn-footer-controls: ${footerControls.length > 0 ? footerControls.join(' | ') : 'none'}`,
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
        const rawInputs = doc.querySelectorAll('textarea, [contenteditable="true"]').length;
        return {
          status: 'error',
          details: 'Prompt textarea selector did not match any composer input',
          hint: `Found ${rawInputs} raw textarea/contenteditable node(s) on route ${getSanitizedRoutePattern(getPathname())}`,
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
        return {
          status: 'error',
          details: 'Run/Stop button selector did not match',
          hint: hints.length > 0 ? `Composer controls: ${hints.join(' | ')}` : 'No composer buttons detected',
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
          };
        }
        const hasPanel = Boolean(findRunSettingsPanel());
        return {
          status: 'warn',
          details: hasPanel
            ? 'Run Settings panel is mounted, but model selector control did not match'
            : 'Model selector not found (Run Settings panel may be collapsed or selector drifted)',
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
          return {
            status: 'warn',
            details: 'Left sidebar container did not match expected navigation selectors',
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
        if (totalTurns > userTurns) {
          return {
            status: 'error',
            details: `Found ${totalTurns} chat turn(s) (${userTurns} user) but 0 matched model turn selectors`,
          };
        }
        return {
          status: 'warn',
          details: `Found ${totalTurns} turn(s), all classified as user turns (0 model turns matched)`,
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
        let latestCompletedTurn: Element | null = null;

        for (const turn of turns) {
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

        const footerHints = collectControlDescriptors([latestCompletedTurn], 8);
        return {
          status: 'warn',
          details:
            withFooter === 0
              ? `0/${turns.length} model turn(s) expose expected bottom action footer (thumb_up / thumb_down / more_vert / content_copy)`
              : `Latest completed model turn is missing its bottom action footer (${withFooter}/${turns.length} older turn(s) mounted)`,
          hint:
            footerHints.length > 0
              ? `Last turn controls: ${footerHints.join(' | ')}`
              : 'No action buttons found inside last model turn',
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
        if (hasTitle || tokenStatus.found) {
          return {
            status: 'warn',
            details: hasTitle
              ? 'Chat title element matched, but token counter was not found'
              : 'Token counter readable, but chat title element did not match',
          };
        }
        return {
          status: 'warn',
          details: 'Neither chat title element nor token counter matched',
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
