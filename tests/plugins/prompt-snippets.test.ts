import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BUILTIN_AI_STUDIO_MODELS,
  aistudioAdapter,
  replacePromptRange,
} from '../../src/adapters/aistudio';
import { EventBus } from '../../src/core/event-bus';
import { PluginManager } from '../../src/core/plugin-manager';
import { StorageManager, type StorageBackend } from '../../src/core/storage';
import type { MainBridgeClient, ShadowUiHost } from '../../src/core/types';
import { plugin as promptSnippetsPlugin } from '../../src/plugins/prompt-snippets';
import {
  DEFAULT_SNIPPETS,
  detectSlashCommand,
  detectSlashTrigger,
  expandSnippetContent,
  filterSlashCommands,
  filterSlashModels,
  filterSnippets,
  normalizeTrigger,
  stripSlashRange,
  type PromptSnippet,
} from '../../src/plugins/prompt-snippets/logic';

function createMemoryBackend(): StorageBackend {
  const store = new Map<string, unknown>();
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
      for (const [k, v] of Object.entries(items)) store.set(k, v);
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) store.delete(k);
    },
    addChangeListener: () => () => {},
  };
}

function createMockUi(): ShadowUiHost & {
  panels: Map<string, HTMLElement>;
  dialogs: Map<string, HTMLDialogElement>;
  quickActions: Map<string, { label: string; onClick: () => void | Promise<void> }>;
} {
  const panels = new Map<string, HTMLElement>();
  const dialogs = new Map<string, HTMLDialogElement>();
  const quickActions = new Map<string, { label: string; onClick: () => void | Promise<void> }>();
  return {
    panels,
    dialogs,
    quickActions,
    toast: vi.fn(),
    mountFloatingPanel: vi.fn((id, el) => {
      panels.set(id, el);
    }),
    unmountFloatingPanel: vi.fn((id) => {
      panels.delete(id);
    }),
    registerToolbarButton: vi.fn(),
    unregisterToolbarButton: vi.fn(),
    registerQuickAction: vi.fn((def) => {
      quickActions.set(def.id, def);
    }),
    unregisterQuickAction: vi.fn((id) => {
      quickActions.delete(id);
    }),
    setPillBadge: vi.fn(),
    mountDialog: vi.fn((id, el) => {
      dialogs.set(id, el);
    }),
    unmountDialog: vi.fn((id) => {
      dialogs.delete(id);
    }),
    addStyleSheet: vi.fn(),
    removeStyleSheet: vi.fn(),
    openSettingsDrawer: vi.fn(),
    closeSettingsDrawer: vi.fn(),
    resetLauncherPosition: vi.fn(async () => {}),
    isOwnNode: () => false,
  };
}

describe('Prompt Snippets pure logic', () => {
  it('detectSlashCommand triggers at start and after whitespace/newline, never in URLs or paths', () => {
    expect(detectSlashCommand('/', 1)).toEqual({ query: '', start: 0, end: 1 });
    expect(detectSlashCommand('/fix', 4)).toEqual({ query: 'fix', start: 0, end: 4 });
    expect(detectSlashCommand('hello /rev', 10)).toEqual({ query: 'rev', start: 6, end: 10 });
    expect(detectSlashCommand('hello\n/rev', 10)).toEqual({ query: 'rev', start: 6, end: 10 });
    expect(detectSlashCommand('hello\t/bug_fix-2', 16)).toEqual({
      query: 'bug_fix-2',
      start: 6,
      end: 16,
    });
    expect(detectSlashCommand('/fix more', 4)).toEqual({ query: 'fix', start: 0, end: 4 });

    // Must strictly return null for URLs, file paths, mid-word slashes, and trailing spaces
    expect(detectSlashCommand('https://a.com/fix', 17)).toBeNull();
    expect(detectSlashCommand('http://example.org/test', 23)).toBeNull();
    expect(detectSlashCommand('src/core/a', 10)).toBeNull();
    expect(detectSlashCommand('src/core/health.ts', 8)).toBeNull();
    expect(detectSlashCommand('foo/bar', 7)).toBeNull();
    expect(detectSlashCommand('//comment', 9)).toBeNull();
    expect(detectSlashCommand('/fix ', 5)).toBeNull();
    expect(detectSlashCommand('/src/core', 4)).toBeNull();
  });

  it('filterSnippets ranks trigger exact & prefix matches above substring & title matches', () => {
    const list: PromptSnippet[] = [
      { id: '1', trigger: 'my-review', title: 'Custom Review', content: 'A', updatedAt: 1 },
      { id: '2', trigger: 'rev', title: 'Short Rev', content: 'B', updatedAt: 1 },
      { id: '3', trigger: 'review', title: 'Code Review', content: 'C', updatedAt: 1 },
      { id: '4', trigger: 'audit', title: 'Review Security', content: 'D', updatedAt: 1 },
    ];

    const results = filterSnippets(list, 'REV');
    expect(results.map((s) => s.trigger)).toEqual(['rev', 'review', 'my-review', 'audit']);
    expect(filterSnippets(list, '')).toHaveLength(4);
  });

  it('expandSnippetContent resolves {{cursor}} offset and defaults to end when absent', () => {
    const withCursor = expandSnippetContent('Review this:\n\n{{cursor}}\nThanks');
    expect(withCursor.text).toBe('Review this:\n\n\nThanks');
    expect(withCursor.cursorOffset).toBe('Review this:\n\n'.length);

    const withoutCursor = expandSnippetContent('Be concise.');
    expect(withoutCursor.text).toBe('Be concise.');
    expect(withoutCursor.cursorOffset).toBe('Be concise.'.length);
  });

  it('normalizeTrigger strips slashes, spaces, case, and invalid characters', () => {
    expect(normalizeTrigger('  /Bug Fix!  ')).toBe('bug-fix');
    expect(normalizeTrigger('///CODE_Review--2')).toBe('code_review-2');
    expect(normalizeTrigger('   /   ')).toBe('');
  });

  it('ships 4 generic default starter snippets', () => {
    expect(DEFAULT_SNIPPETS.map((s) => s.trigger)).toEqual([
      'concise',
      'bugfix',
      'review',
      'explain',
    ]);
  });

  it('detectSlashTrigger parses command mode, /model argument mode, mid-prompt triggers, and rejects URLs', () => {
    // Command / snippet mode
    expect(detectSlashTrigger('/m', 2)).toEqual({
      mode: 'command',
      query: 'm',
      start: 0,
      end: 2,
    });
    expect(detectSlashTrigger('/model', 6)).toEqual({
      mode: 'command',
      query: 'model',
      start: 0,
      end: 6,
    });

    // Model argument mode (empty, filtered, multi-token, mid-prompt, after newline)
    expect(detectSlashTrigger('/model ', 7)).toEqual({
      mode: 'model',
      command: 'model',
      query: '',
      start: 0,
      end: 7,
    });
    expect(detectSlashTrigger('/model hel', 10)).toEqual({
      mode: 'model',
      command: 'model',
      query: 'hel',
      start: 0,
      end: 10,
    });
    expect(detectSlashTrigger('/model 2.5 flash', 16)).toEqual({
      mode: 'model',
      command: 'model',
      query: '2.5 flash',
      start: 0,
      end: 16,
    });
    expect(detectSlashTrigger('hello /model neon', 17)).toEqual({
      mode: 'model',
      command: 'model',
      query: 'neon',
      start: 6,
      end: 17,
    });
    expect(detectSlashTrigger('explain this\n/model 3.8', 23)).toEqual({
      mode: 'model',
      command: 'model',
      query: '3.8',
      start: 13,
      end: 23,
    });

    // Non-triggers: URLs, paths, newline breaks, other words
    expect(detectSlashTrigger('https://a.com/model', 19)).toBeNull();
    expect(detectSlashTrigger('https://a.com/model neon', 24)).toBeNull();
    expect(detectSlashTrigger('path/to/model neon', 18)).toBeNull();
    expect(detectSlashTrigger('/model\nhel', 10)).toBeNull();
    expect(detectSlashTrigger('/models neon', 12)).toBeNull();
  });

  it('filterSlashCommands includes /model built-in action alongside snippets', () => {
    const all = filterSlashCommands(DEFAULT_SNIPPETS, '');
    expect(all[0]).toMatchObject({ kind: 'action', action: { trigger: 'model', badge: 'Action' } });
    expect(all).toHaveLength(1 + DEFAULT_SNIPPETS.length);

    const onlyModel = filterSlashCommands(DEFAULT_SNIPPETS, 'm');
    expect(onlyModel).toHaveLength(1);
    expect(onlyModel[0]).toMatchObject({ kind: 'action', action: { trigger: 'model' } });

    const onlyBug = filterSlashCommands(DEFAULT_SNIPPETS, 'bug');
    expect(onlyBug).toHaveLength(1);
    expect(onlyBug[0]).toMatchObject({ kind: 'snippet', snippet: { trigger: 'bugfix' } });
  });

  it('filterSlashModels ranks fuzzy queries cleanly, flags active model, and handles no-match', () => {
    const models = BUILTIN_AI_STUDIO_MODELS;

    const hel = filterSlashModels(models, 'hel', 'gemini-4-neon');
    expect(hel[0]?.id).toBe('gemini-helium');
    expect(hel[0]?.active).toBe(false);

    const neon = filterSlashModels(models, 'neon', 'gemini-4-neon');
    expect(neon[0]?.id).toBe('gemini-4-neon');
    expect(neon[0]?.active).toBe(true);

    const hyd = filterSlashModels(models, 'hyd', 'unknown');
    expect(hyd[0]?.id).toBe('gemini-4-hydrogen');

    const car = filterSlashModels(models, 'car', 'unknown');
    expect(car[0]?.id).toBe('gemini-4-carbon');

    const flash38 = filterSlashModels(models, '3.8', 'unknown');
    expect(flash38[0]?.id).toBe('gemini-3.8-flash');

    const v25 = filterSlashModels(models, '2.5', 'gemini-2.5-flash');
    expect(v25.map((m) => m.id)).toEqual([
      'gemini-2.5-pro',
      'gemini-2.5-flash',
      'gemini-2.5-flash-lite',
    ]);
    expect(v25.find((m) => m.id === 'gemini-2.5-flash')?.active).toBe(true);
    expect(v25.find((m) => m.id === 'gemini-2.5-pro')?.active).toBe(false);

    const multi = filterSlashModels(models, '2.5 flash', 'unknown');
    expect(multi[0]?.id).toBe('gemini-2.5-flash');

    // Empty query returns full list with active model clearly flagged (including alias normalization)
    const empty = filterSlashModels(models, '', 'gemini-neon');
    expect(empty.length).toBe(models.length);
    expect(empty.filter((m) => m.active).map((m) => m.id)).toEqual(['gemini-4-neon']);

    // No match returns []
    expect(filterSlashModels(models, 'zzz-nonexistent', 'gemini-4-neon')).toEqual([]);
  });

  it('stripSlashRange removes only the matched span, cleans stray spaces, and computes exact caret', () => {
    expect(stripSlashRange('/model hel', 0, 10)).toEqual({ text: '', caret: 0 });
    expect(stripSlashRange('explain this /model hel', 13, 23)).toEqual({
      text: 'explain this',
      caret: 12,
    });
    expect(stripSlashRange('explain /model hel this', 8, 18)).toEqual({
      text: 'explain this',
      caret: 8,
    });
    expect(stripSlashRange('/model hel explain this', 0, 10)).toEqual({
      text: 'explain this',
      caret: 0,
    });
    expect(stripSlashRange('line 1\n/model hel', 7, 17)).toEqual({
      text: 'line 1\n',
      caret: 7,
    });
    expect(stripSlashRange('line 1 /model hel\nline 2', 7, 17)).toEqual({
      text: 'line 1\nline 2',
      caret: 6,
    });
  });
});

describe('Adapter replacePromptRange & Prompt Snippets integration', () => {
  let manager: PluginManager | null = null;
  let ui: ReturnType<typeof createMockUi>;

  beforeEach(() => {
    document.body.textContent = '';
    ui = createMockUi();
  });

  afterEach(async () => {
    if (manager) {
      await manager.setEnabled('prompt-snippets', false);
      manager = null;
    }
    document.body.textContent = '';
  });

  function mountPromptTextarea(): HTMLTextAreaElement {
    const box = document.createElement('ms-prompt-box');
    const ta = document.createElement('textarea');
    ta.setAttribute('placeholder', 'Type something');
    ta.getBoundingClientRect = () =>
      ({
        left: 100,
        top: 600,
        right: 700,
        bottom: 680,
        width: 600,
        height: 80,
      }) as DOMRect;
    box.appendChild(ta);
    document.body.appendChild(box);
    return ta;
  }

  it('replacePromptRange updates textarea via native setter, fires input/change, and sets caret', () => {
    const ta = mountPromptTextarea();
    ta.value = 'Hello /bug world';
    const onInput = vi.fn();
    const onChange = vi.fn();
    ta.addEventListener('input', onInput);
    ta.addEventListener('change', onChange);

    const ok = replacePromptRange(ta, 6, 10, 'Fix: [here]', 5);
    expect(ok).toBe(true);
    expect(ta.value).toBe('Hello Fix: [here] world');
    expect(ta.selectionStart).toBe(11);
    expect(ta.selectionEnd).toBe(11);
    expect(onInput).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('opens slash-command popover on /bug, inserts on Tab with cursor placement, and cleans up on dispose', async () => {
    const ta = mountPromptTextarea();
    const bus = new EventBus();
    const storage = new StorageManager(createMemoryBackend());
    const bridge: MainBridgeClient = {
      setFlag: vi.fn(),
      setFlags: vi.fn(),
      requestStats: vi.fn(),
    };

    manager = new PluginManager({ bus, bridge, storage, ui, adapter: aistudioAdapter });
    manager.register(promptSnippetsPlugin);
    await manager.boot();

    expect(promptSnippetsPlugin.dataPortability).toBe('portable');
    expect(ui.quickActions.has('prompt-snippets:manage-prompt-snippets')).toBe(true);

    const popover = ui.panels.get('prompt-snippets:snippet-popover');
    expect(popover).toBeDefined();
    expect(popover?.hidden).toBe(true);

    // Type "/bug" into prompt box
    ta.value = '/bug';
    ta.selectionStart = 4;
    ta.selectionEnd = 4;
    ta.dispatchEvent(new Event('input', { bubbles: true }));

    expect(popover?.hidden).toBe(false);
    expect(popover?.textContent).toContain('/bugfix');

    // Press Tab to insert the active snippet
    const tabEv = new KeyboardEvent('keydown', {
      key: 'Tab',
      bubbles: true,
      cancelable: true,
    });
    ta.dispatchEvent(tabEv);

    expect(tabEv.defaultPrevented).toBe(true);
    expect(popover?.hidden).toBe(true);
    expect(ta.value).toContain('Find the root cause of this bug');
    expect(ta.value).not.toContain('{{cursor}}');
    expect(ta.selectionStart).toBe(ta.value.length);

    // URL slash should NOT open popover
    ta.value = 'https://example.com/bug';
    ta.selectionStart = ta.value.length;
    ta.selectionEnd = ta.value.length;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    expect(popover?.hidden).toBe(true);

    await manager.setEnabled('prompt-snippets', false);
    expect(ui.panels.size).toBe(0);
    expect(ui.dialogs.size).toBe(0);
    expect(ui.quickActions.size).toBe(0);
  });

  it('expands /model into model picker without closing popup, switches model on Enter/Tab, and handles no-match', async () => {
    const ta = mountPromptTextarea();
    const bus = new EventBus();
    const storage = new StorageManager(createMemoryBackend());
    const bridge: MainBridgeClient = {
      setFlag: vi.fn(),
      setFlags: vi.fn(),
      requestStats: vi.fn(),
    };

    const switchSpy = vi.fn(async (target: { id: string; label: string }) => ({
      ok: true,
      modelLabel: target.label,
      alreadyActive: target.id === 'gemini-4-neon',
    }));

    const adapter = {
      selectors: {
        ...aistudioAdapter.selectors,
        readModelForMeter: vi.fn(() => 'gemini-4-neon'),
      },
      actions: {
        ...aistudioAdapter.actions,
        getAvailableModels: vi.fn(() => [...BUILTIN_AI_STUDIO_MODELS]),
        switchModelByQuery: switchSpy,
      },
    };

    manager = new PluginManager({ bus, bridge, storage, ui, adapter });
    manager.register(promptSnippetsPlugin);
    await manager.boot();

    const popover = ui.panels.get('prompt-snippets:snippet-popover');
    expect(popover).toBeDefined();

    // 1. Type "/m" -> shows /model with Action badge
    ta.value = '/m';
    ta.selectionStart = 2;
    ta.selectionEnd = 2;
    ta.dispatchEvent(new Event('input', { bubbles: true }));

    expect(popover?.hidden).toBe(false);
    expect(popover?.textContent).toContain('/model');
    expect(popover?.textContent).toContain('Action');

    // 2. Press Tab on /model -> expands to "/model " and stays open in Model Picker mode
    const expandEv = new KeyboardEvent('keydown', {
      key: 'Tab',
      bubbles: true,
      cancelable: true,
    });
    ta.dispatchEvent(expandEv);

    expect(expandEv.defaultPrevented).toBe(true);
    expect(ta.value).toBe('/model ');
    expect(ta.selectionStart).toBe(7);
    expect(popover?.hidden).toBe(false);
    expect(popover?.textContent).toContain('Gemini 4 Neon');
    expect(popover?.textContent).toContain('Active');
    expect(popover?.textContent).toContain('switch model');

    // 3. Type "hel" mid-prompt -> filters to Gemini Helium; Enter strips token & calls switchModelByQuery
    ta.value = 'explain this /model hel';
    ta.selectionStart = ta.value.length;
    ta.selectionEnd = ta.value.length;
    ta.dispatchEvent(new Event('input', { bubbles: true }));

    expect(popover?.hidden).toBe(false);
    expect(popover?.textContent).toContain('Gemini Helium');
    expect(popover?.textContent).toContain('gemini-helium');

    const selectEv = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    });
    ta.dispatchEvent(selectEv);

    expect(selectEv.defaultPrevented).toBe(true);
    expect(popover?.hidden).toBe(true);
    expect(ta.value).toBe('explain this');
    expect(ta.selectionStart).toBe(12);

    // Wait for async switchModelByQuery microtask
    await vi.waitFor(() => {
      expect(switchSpy).toHaveBeenCalledWith({
        id: 'gemini-helium',
        label: 'Gemini Helium',
      });
      expect(ui.toast).toHaveBeenCalledWith(
        'Switched to Gemini Helium',
        expect.objectContaining({ level: 'info' })
      );
    });

    // 4. Selecting already-active model displays "Already using ..." toast
    ta.value = '/model neon';
    ta.selectionStart = ta.value.length;
    ta.selectionEnd = ta.value.length;
    ta.dispatchEvent(new Event('input', { bubbles: true }));

    const alreadyEv = new KeyboardEvent('keydown', {
      key: 'Tab',
      bubbles: true,
      cancelable: true,
    });
    ta.dispatchEvent(alreadyEv);

    expect(alreadyEv.defaultPrevented).toBe(true);
    expect(ta.value).toBe('');
    await vi.waitFor(() => {
      expect(ui.toast).toHaveBeenCalledWith(
        'Already using Gemini 4 Neon',
        expect.objectContaining({ level: 'info' })
      );
    });

    // 5. No-match query keeps popup open with "No matching models" and blocks Enter submission
    ta.value = '/model zzznotarealmodel';
    ta.selectionStart = ta.value.length;
    ta.selectionEnd = ta.value.length;
    ta.dispatchEvent(new Event('input', { bubbles: true }));

    expect(popover?.hidden).toBe(false);
    expect(popover?.textContent).toContain('No matching models');

    const blockedEnter = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    });
    ta.dispatchEvent(blockedEnter);
    expect(blockedEnter.defaultPrevented).toBe(true);
  });
});
