import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  WIDE_CHAT_ATTR,
  ZEN_HIDE_ATTR,
  aistudioAdapter,
  applyZenModeTargets,
  clearWideChatContainers,
  clearZenModeTargets,
  tagWideChatContainers,
} from '../../src/adapters/aistudio';
import { EventBus } from '../../src/core/event-bus';
import { PluginManager } from '../../src/core/plugin-manager';
import { StorageManager, type StorageBackend } from '../../src/core/storage';
import type { MainBridgeClient, ShadowUiHost } from '../../src/core/types';
import {
  WIDE_CHAT_STYLE_ID,
  buildWideChatCss,
  plugin as wideChatPlugin,
} from '../../src/plugins/wide-chat';

function createMemoryBackend(): StorageBackend {
  const store = new Map<string, unknown>();
  const listeners = new Set<
    (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>) => void
  >();

  return {
    async get(keys) {
      const out: Record<string, unknown> = {};
      if (keys === null) {
        for (const [k, v] of store.entries()) out[k] = v;
        return out;
      }
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) {
        if (store.has(k)) out[k] = store.get(k);
      }
      return out;
    },
    async set(items) {
      const changes: Record<string, { oldValue?: unknown; newValue?: unknown }> = {};
      for (const [k, v] of Object.entries(items)) {
        changes[k] = { oldValue: store.get(k), newValue: v };
        store.set(k, v);
      }
      for (const fn of listeners) fn(changes);
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      const changes: Record<string, { oldValue?: unknown; newValue?: unknown }> = {};
      for (const k of list) {
        if (store.has(k)) {
          changes[k] = { oldValue: store.get(k), newValue: undefined };
          store.delete(k);
        }
      }
      for (const fn of listeners) fn(changes);
    },
    addChangeListener(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
}

function createMockUi(): ShadowUiHost {
  return {
    toast: vi.fn(),
    mountFloatingPanel: vi.fn(),
    unmountFloatingPanel: vi.fn(),
    registerToolbarButton: vi.fn(),
    unregisterToolbarButton: vi.fn(),
    registerQuickAction: vi.fn(),
    unregisterQuickAction: vi.fn(),
    setPillBadge: vi.fn(),
    mountDialog: vi.fn(),
    unmountDialog: vi.fn(),
    addStyleSheet: vi.fn(),
    removeStyleSheet: vi.fn(),
    openSettingsDrawer: vi.fn(),
    closeSettingsDrawer: vi.fn(),
    resetLauncherPosition: vi.fn(async () => {}),
    isOwnNode: (node) =>
      node instanceof Element && Boolean(node.closest('#aispp-shadow-host, [data-aispp-root="1"]')),
  };
}

const mockBridge: MainBridgeClient = {
  setFlag: vi.fn(),
  setFlags: vi.fn(),
  requestStats: vi.fn(),
};

function buildMockAiStudioLayout(): {
  outerShell: HTMLDivElement;
  mainEl: HTMLElement;
  leftNav: HTMLElement;
  runSettings: HTMLElement;
  centerPane: HTMLDivElement;
  turnWrapper: HTMLDivElement;
  turnInner: HTMLDivElement;
  promptWrapper: HTMLDivElement;
} {
  const outerShell = document.createElement('div');
  outerShell.className = 'app-shell';
  outerShell.style.maxWidth = '1100px';

  const leftNav = document.createElement('nav');
  leftNav.className = 'left-sidebar';
  leftNav.style.maxWidth = '280px';
  leftNav.textContent = 'Playground History';

  const mainEl = document.createElement('main');
  mainEl.style.maxWidth = '1024px';

  const centerPane = document.createElement('div');
  centerPane.className = 'center-pane';

  const autoscroll = document.createElement('ms-autoscroll-container');
  const turnWrapper = document.createElement('div');
  turnWrapper.className = 'thread-column';
  turnWrapper.style.maxWidth = '840px';

  const chatTurn = document.createElement('ms-chat-turn');
  const turnInner = document.createElement('div');
  turnInner.className = 'chat-turn-container model';
  turnInner.setAttribute('data-turn-role', 'Model');
  turnInner.style.maxWidth = '768px';
  turnInner.textContent = 'Sample model reply content';

  chatTurn.appendChild(turnInner);
  turnWrapper.appendChild(chatTurn);
  autoscroll.appendChild(turnWrapper);

  const promptWrapper = document.createElement('div');
  promptWrapper.className = 'composer-column';
  promptWrapper.style.maxWidth = '840px';

  const promptBox = document.createElement('ms-prompt-input-wrapper');
  const textarea = document.createElement('textarea');
  textarea.setAttribute('placeholder', 'Type something');
  promptBox.appendChild(textarea);
  promptWrapper.appendChild(promptBox);

  centerPane.append(autoscroll, promptWrapper);
  mainEl.appendChild(centerPane);

  const runSettings = document.createElement('ms-run-settings');
  runSettings.style.maxWidth = '500px';
  runSettings.textContent = 'Run settings Thinking level Tools';

  outerShell.append(leftNav, mainEl, runSettings);
  document.body.appendChild(outerShell);

  return {
    outerShell,
    mainEl,
    leftNav,
    runSettings,
    centerPane,
    turnWrapper,
    turnInner,
    promptWrapper,
  };
}

describe('Wide Chat layout discovery and plugin', () => {
  afterEach(() => {
    vi.useRealTimers();
    clearWideChatContainers(document);
    clearZenModeTargets(document);
    document.getElementById(WIDE_CHAT_STYLE_ID)?.remove();
    document.body.innerHTML = '';
  });

  it('tags constrained max-width wrappers as turn/prompt while refusing to tag <main> or sidebar shells', () => {
    const {
      outerShell,
      mainEl,
      leftNav,
      runSettings,
      centerPane,
      turnWrapper,
      turnInner,
      promptWrapper,
    } = buildMockAiStudioLayout();

    const cleanup = tagWideChatContainers(document);

    expect(turnInner.getAttribute(WIDE_CHAT_ATTR)).toBe('turn');
    expect(turnWrapper.getAttribute(WIDE_CHAT_ATTR)).toBe('turn');
    expect(promptWrapper.getAttribute(WIDE_CHAT_ATTR)).toBe('prompt');

    // Must never tag <main>, sidebars, run-settings, or shells wrapping them
    expect(mainEl.hasAttribute(WIDE_CHAT_ATTR)).toBe(false);
    expect(outerShell.hasAttribute(WIDE_CHAT_ATTR)).toBe(false);
    expect(leftNav.hasAttribute(WIDE_CHAT_ATTR)).toBe(false);
    expect(runSettings.hasAttribute(WIDE_CHAT_ATTR)).toBe(false);
    expect(centerPane.hasAttribute(WIDE_CHAT_ATTR)).toBe(false);

    cleanup();
    expect(document.querySelectorAll(`[${WIDE_CHAT_ATTR}]`)).toHaveLength(0);
  });

  it('refuses to tag a non-semantic div shell containing an <aside> or <ms-run-settings>', () => {
    const shell = document.createElement('div');
    shell.style.maxWidth = '960px';

    const aside = document.createElement('aside');
    aside.textContent = 'Navigation';

    const threadCol = document.createElement('div');
    threadCol.style.maxWidth = '780px';
    const turn = document.createElement('ms-chat-turn');
    turn.textContent = 'Hello';
    threadCol.appendChild(turn);

    shell.append(aside, threadCol);
    document.body.appendChild(shell);

    tagWideChatContainers(document);

    expect(threadCol.getAttribute(WIDE_CHAT_ATTR)).toBe('turn');
    expect(shell.hasAttribute(WIDE_CHAT_ATTR)).toBe(false);
  });

  it('updates live CSS variables and rules cleanly when settings change', async () => {
    buildMockAiStudioLayout();

    const storage = new StorageManager(createMemoryBackend());
    const bus = new EventBus();
    const ui = createMockUi();
    const manager = new PluginManager({
      bus,
      bridge: mockBridge,
      storage,
      ui,
      adapter: aistudioAdapter,
    });

    manager.register(wideChatPlugin);
    await manager.boot();

    const styleEl = document.getElementById(WIDE_CHAT_STYLE_ID) as HTMLStyleElement | null;
    expect(styleEl).toBeTruthy();
    expect(styleEl?.textContent).toContain('--aispp-wide-pct: 90;');
    expect(styleEl?.textContent).toContain('--aispp-wide-text-scale: 1;');
    expect(styleEl?.textContent).toContain('[data-aispp-wide-chat="prompt"]');
    expect(styleEl?.textContent).not.toContain('font-size: calc(1rem * var(--aispp-wide-text-scale))');

    // Update chatWidthPercent, disable widenPromptBox, and enable textScalePercent
    await manager.updatePluginSettings('wide-chat', {
      chatWidthPercent: 84,
      widenPromptBox: false,
      textScalePercent: 115,
    });

    expect(styleEl?.textContent).toContain('--aispp-wide-pct: 84;');
    expect(styleEl?.textContent).toContain('--aispp-wide-text-scale: 1.15;');
    expect(styleEl?.textContent).not.toContain('[data-aispp-wide-chat="prompt"]');
    expect(styleEl?.textContent).toContain('font-size: calc(1rem * var(--aispp-wide-text-scale))');

    // Pure CSS generator clamps out-of-range settings safely
    const clampedCss = buildWideChatCss({
      chatWidthPercent: 200,
      widenPromptBox: true,
      textScalePercent: 50,
    });
    expect(clampedCss).toContain('--aispp-wide-pct: 98;');
    expect(clampedCss).toContain('--aispp-wide-text-scale: 0.90;');

    await manager.disposeAll();
    storage.dispose();
  });

  it('removes injected <style> and strips all data-aispp-wide-chat attributes on disable and re-tags on re-enable', async () => {
    const { turnWrapper, promptWrapper } = buildMockAiStudioLayout();

    const storage = new StorageManager(createMemoryBackend());
    const bus = new EventBus();
    const ui = createMockUi();
    const manager = new PluginManager({
      bus,
      bridge: mockBridge,
      storage,
      ui,
      adapter: aistudioAdapter,
    });

    manager.register(wideChatPlugin);
    await manager.boot();

    expect(document.getElementById(WIDE_CHAT_STYLE_ID)).toBeTruthy();
    expect(turnWrapper.getAttribute(WIDE_CHAT_ATTR)).toBe('turn');
    expect(promptWrapper.getAttribute(WIDE_CHAT_ATTR)).toBe('prompt');

    // Disable plugin live
    await manager.setEnabled('wide-chat', false);
    expect(document.getElementById(WIDE_CHAT_STYLE_ID)).toBeNull();
    expect(document.querySelectorAll(`[${WIDE_CHAT_ATTR}]`)).toHaveLength(0);

    // Re-enable plugin live
    await manager.setEnabled('wide-chat', true);
    expect(document.getElementById(WIDE_CHAT_STYLE_ID)).toBeTruthy();
    expect(turnWrapper.getAttribute(WIDE_CHAT_ATTR)).toBe('turn');
    expect(promptWrapper.getAttribute(WIDE_CHAT_ATTR)).toBe('prompt');

    // Full unload cleans everything up again
    await manager.disposeAll();
    expect(document.getElementById(WIDE_CHAT_STYLE_ID)).toBeNull();
    expect(document.querySelectorAll(`[${WIDE_CHAT_ATTR}]`)).toHaveLength(0);
    storage.dispose();
  });

  it('re-tags newly mounted turns on route:change and DOM mutations', async () => {
    vi.useFakeTimers();
    const { centerPane } = buildMockAiStudioLayout();

    const storage = new StorageManager(createMemoryBackend());
    const bus = new EventBus();
    const ui = createMockUi();
    const manager = new PluginManager({
      bus,
      bridge: mockBridge,
      storage,
      ui,
      adapter: aistudioAdapter,
    });

    manager.register(wideChatPlugin);
    await manager.boot();

    // Mount a brand-new constrained turn wrapper dynamically
    const lateWrapper = document.createElement('div');
    lateWrapper.style.maxWidth = '800px';
    const lateTurn = document.createElement('ms-chat-turn');
    lateTurn.textContent = 'Streamed reply';
    lateWrapper.appendChild(lateTurn);
    centerPane.appendChild(lateWrapper);

    // Trigger route change
    bus.emit('route:change', {
      url: 'https://aistudio.google.com/prompts/prompt_sample_02',
      pathname: '/prompts/prompt_sample_02',
      search: '',
      prevUrl: 'https://aistudio.google.com/prompts/new_chat',
      prevPathname: '/prompts/new_chat',
      source: 'pushState',
    });

    expect(lateWrapper.getAttribute(WIDE_CHAT_ATTR)).toBe('turn');

    await manager.disposeAll();
    storage.dispose();
  });

  it('tags left and right sidebar shells in Zen Mode without touching <main>, chat turns, or prompt header', () => {
    const { outerShell, mainEl, leftNav, runSettings, centerPane, turnWrapper, promptWrapper } =
      buildMockAiStudioLayout();

    const promptHeader = document.createElement('ms-prompt-header');
    promptHeader.textContent = 'Sample Prompt Title';
    mainEl.prepend(promptHeader);

    const rightSlidingShell = document.createElement('ms-sliding-right-panel');
    runSettings.replaceWith(rightSlidingShell);
    rightSlidingShell.appendChild(runSettings);

    const taggedCount = applyZenModeTargets(document);
    expect(taggedCount).toBe(2);
    expect(leftNav.getAttribute(ZEN_HIDE_ATTR)).toBe('true');
    expect(rightSlidingShell.getAttribute(ZEN_HIDE_ATTR)).toBe('true');

    // Never tag outer shell, <main>, header, center pane, turns, or prompt box
    expect(outerShell.hasAttribute(ZEN_HIDE_ATTR)).toBe(false);
    expect(mainEl.hasAttribute(ZEN_HIDE_ATTR)).toBe(false);
    expect(promptHeader.hasAttribute(ZEN_HIDE_ATTR)).toBe(false);
    expect(centerPane.hasAttribute(ZEN_HIDE_ATTR)).toBe(false);
    expect(turnWrapper.hasAttribute(ZEN_HIDE_ATTR)).toBe(false);
    expect(promptWrapper.hasAttribute(ZEN_HIDE_ATTR)).toBe(false);

    clearZenModeTargets(document);
    expect(document.querySelectorAll(`[${ZEN_HIDE_ATTR}]`)).toHaveLength(0);
  });

  it('toggles Zen Mode via Alt+Z, shows pill badge, and cleans up completely on exit and plugin disable', async () => {
    const { leftNav, runSettings, mainEl, turnWrapper } = buildMockAiStudioLayout();

    const storage = new StorageManager(createMemoryBackend());
    const bus = new EventBus();
    const ui = createMockUi();
    const manager = new PluginManager({
      bus,
      bridge: mockBridge,
      storage,
      ui,
      adapter: aistudioAdapter,
    });

    manager.register(wideChatPlugin);
    await manager.boot();

    expect(ui.registerQuickAction).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'wide-chat:toggle-zen-mode',
        label: 'Toggle Zen Mode',
        icon: '🧘',
        shortcut: 'Alt+Z',
        group: 'view',
      })
    );

    // Enter Zen Mode via Alt+Z
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', altKey: true, cancelable: true })
    );

    const styleEl = document.getElementById(WIDE_CHAT_STYLE_ID) as HTMLStyleElement | null;
    expect(styleEl?.textContent).toContain(`[${ZEN_HIDE_ATTR}="true"]`);
    expect(leftNav.getAttribute(ZEN_HIDE_ATTR)).toBe('true');
    expect(runSettings.getAttribute(ZEN_HIDE_ATTR)).toBe('true');
    expect(mainEl.hasAttribute(ZEN_HIDE_ATTR)).toBe(false);
    expect(turnWrapper.getAttribute(WIDE_CHAT_ATTR)).toBe('turn');
    expect(ui.setPillBadge).toHaveBeenCalledWith(
      'wide-chat:zen-mode',
      expect.objectContaining({
        text: 'Zen · Alt+Z',
        tone: 'neutral',
      })
    );

    // Exit Zen Mode via Alt+Z
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', altKey: true, cancelable: true })
    );
    expect(document.querySelectorAll(`[${ZEN_HIDE_ATTR}]`)).toHaveLength(0);
    expect(styleEl?.textContent).not.toContain(`[${ZEN_HIDE_ATTR}="true"]`);
    expect(ui.setPillBadge).toHaveBeenLastCalledWith('wide-chat:zen-mode', null);

    // Enter Zen Mode again and disable plugin live -> full cleanup
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', altKey: true, cancelable: true })
    );
    expect(leftNav.getAttribute(ZEN_HIDE_ATTR)).toBe('true');

    await manager.setEnabled('wide-chat', false);
    expect(document.querySelectorAll(`[${ZEN_HIDE_ATTR}]`)).toHaveLength(0);
    expect(document.getElementById(WIDE_CHAT_STYLE_ID)).toBeNull();
    expect(ui.setPillBadge).toHaveBeenLastCalledWith('wide-chat:zen-mode', null);

    await manager.disposeAll();
    storage.dispose();
  });
});
