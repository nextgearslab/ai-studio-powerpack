import { describe, expect, it, vi } from 'vitest';
import {
  extractMarkdownFromRpcPayload,
  extractResponseMarkdown,
  hasCodeBlockCopyButton,
  unwrapSingleFencedBlock,
} from '../../src/adapters/aistudio';
import { getLastResponseMarkdown } from '../../src/adapters/aistudio/actions';
import { EventBus } from '../../src/core/event-bus';
import { PluginManager } from '../../src/core/plugin-manager';
import { StorageManager, type StorageBackend } from '../../src/core/storage';
import type { MainBridgeClient, PowerpackPlugin, ShadowUiHost } from '../../src/core/types';
import { plugin as handoffPlugin } from '../../src/plugins/handoff-workflow';
import {
  DEFAULT_HANDOFF_SETTINGS,
  MAX_HANDOFF_HISTORY,
  MIN_HANDOFF_LENGTH,
  PENDING_HANDOFF_KEY,
  PENDING_HANDOFF_TTL_MS,
  appendHandoffHistory,
  consumePendingHandoff,
  isPendingHandoffValid,
  loadHandoffHistory,
  validateHandoffBrief,
  type HandoffWorkflowSettings,
  type PendingHandoff,
} from '../../src/plugins/handoff-workflow/state';
import {
  CODING_HANDOFF_TEMPLATE,
  HANDOFF_CLOSING_LINE,
  UNIVERSAL_HANDOFF_TEMPLATE,
  buildHandoffPrompt,
} from '../../src/plugins/handoff-workflow/templates';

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

describe('handoff-workflow prompt builder', () => {
  it('builds Universal template with all required sections and closing line', () => {
    const prompt = buildHandoffPrompt({ templateId: 'universal' });
    expect(prompt).toBe(UNIVERSAL_HANDOFF_TEMPLATE);
    expect(prompt).toContain('single fenced `markdown` code block');
    expect(prompt).toContain('1. Goal');
    expect(prompt).toContain('2. Current State');
    expect(prompt).toContain('3. Key Context & Hard Rules');
    expect(prompt).toContain('4. Dead Ends / Known Issues');
    expect(prompt).toContain('5. Exact Next Step');
    expect(prompt).toContain('## 6. Working Style & Collaboration Preferences (CRITICAL)');
    expect(prompt).toContain('## 7. Relevant Artifacts');
    expect(prompt).toContain("collaboration/prompting preferences");
    expect(prompt).toContain('smaller pending ideas/follow-ups');
    expect(prompt.endsWith(HANDOFF_CLOSING_LINE)).toBe(true);
  });

  it('builds Coding / Repo template emphasizing repo paths, invariants, tests, and git status', () => {
    const prompt = buildHandoffPrompt({ templateId: 'coding' });
    expect(prompt).toBe(CODING_HANDOFF_TEMPLATE);
    expect(prompt).toContain('repo file paths');
    expect(prompt).toContain('Architecture invariants');
    expect(prompt).toContain('git status');
    expect(prompt).toContain('verified test outcomes');
    expect(prompt).toContain('## 6. Working Style & Collaboration Preferences (CRITICAL)');
    expect(prompt).toContain('## 7. Relevant Artifacts');
    expect(prompt).toContain("collaboration/prompting preferences");
    expect(prompt).toContain('smaller pending ideas/follow-ups');
    expect(prompt.endsWith(HANDOFF_CLOSING_LINE)).toBe(true);
  });

  it('uses Custom template when set and falls back to Universal when empty', () => {
    const custom = 'Summarize only API contracts and open bugs.';
    expect(
      buildHandoffPrompt({ templateId: 'custom', customTemplate: `  ${custom}  ` })
    ).toBe(custom);

    expect(
      buildHandoffPrompt({ templateId: 'custom', customTemplate: '   ' })
    ).toBe(UNIVERSAL_HANDOFF_TEMPLATE);
  });

  it('leaves template untouched for empty note and appends Additional Focus section when filled', () => {
    expect(buildHandoffPrompt({ templateId: 'universal', customNote: '   \n  ' })).toBe(
      UNIVERSAL_HANDOFF_TEMPLATE
    );

    const withNote = buildHandoffPrompt({
      templateId: 'coding',
      customNote: 'Highlight the Trusted Types CSP rules.',
    });
    expect(withNote).toBe(
      `${CODING_HANDOFF_TEMPLATE}\n\nAdditional Focus / Instructions:\nHighlight the Trusted Types CSP rules.`
    );
  });
});

describe('handoff-workflow clean response extraction', () => {
  it('strips Thought blocks, button labels, icons, and timestamps from DOM turns', () => {
    const turn = document.createElement('ms-chat-turn');
    turn.setAttribute('data-turn-role', 'Model');

    const role = document.createElement('div');
    role.className = 'role-label';
    role.textContent = 'Model';

    const thought = document.createElement('ms-thought-chunk');
    thought.textContent = 'Internal chain of thought to exclude';

    const ts = document.createElement('div');
    ts.className = 'timestamp';
    ts.textContent = '4:09 PM';

    const codeWrap = document.createElement('ms-code-block');
    const codeHeader = document.createElement('div');
    codeHeader.className = 'code-block-header';
    const langSpan = document.createElement('span');
    langSpan.textContent = 'markdown';
    const copyBtn = document.createElement('button');
    const icon = document.createElement('mat-icon');
    icon.textContent = 'content_copy';
    copyBtn.appendChild(icon);
    const dlBtn = document.createElement('button');
    dlBtn.textContent = 'download';
    codeHeader.append(langSpan, copyBtn, dlBtn);

    const pre = document.createElement('pre');
    const code = document.createElement('code');
    code.className = 'language-markdown';
    code.textContent = [
      '## 1. Goal',
      'Ship handoff workflow.',
      '',
      '```ts',
      'export const ok = true;',
      '```',
      '',
      HANDOFF_CLOSING_LINE,
    ].join('\n');
    pre.appendChild(code);
    codeWrap.append(codeHeader, pre);

    const footer = document.createElement('div');
    footer.className = 'turn-footer';
    const textBadge = document.createElement('span');
    textBadge.textContent = 'Text';
    const footerCopy = document.createElement('button');
    footerCopy.textContent = 'content_copy';
    footer.append(textBadge, footerCopy);

    turn.append(role, thought, ts, codeWrap, footer);

    const extracted = extractResponseMarkdown(turn);
    expect(extracted).not.toContain('Internal chain of thought');
    expect(extracted).not.toContain('content_copy');
    expect(extracted).not.toContain('download');
    expect(extracted).not.toContain('4:09 PM');
    expect(extracted).not.toMatch(/^Text$/m);
    expect(extracted).toContain('## 1. Goal');
    expect(extracted).toContain('```ts\nexport const ok = true;\n```');
    expect(extracted).toContain(HANDOFF_CLOSING_LINE);
  });

  it('unwraps a single outer fenced markdown/text/plain block and keeps multiple or code blocks intact', () => {
    const mdWrapped = '```markdown\n## 1. Goal\nResume work\n```';
    expect(unwrapSingleFencedBlock(mdWrapped)).toBe('## 1. Goal\nResume work');

    const textWrapped = '```text\nLine 1\nLine 2\n```';
    expect(unwrapSingleFencedBlock(textWrapped)).toBe('Line 1\nLine 2');

    const plainWrapped = '```\nPlain handoff\n```';
    expect(unwrapSingleFencedBlock(plainWrapped)).toBe('Plain handoff');

    const nestedFourBackticks = [
      '````markdown',
      '## 1. Goal',
      'Check snippet:',
      '```ts',
      'const x = 1;',
      '```',
      '````',
    ].join('\n');
    expect(unwrapSingleFencedBlock(nestedFourBackticks)).toBe(
      ['## 1. Goal', 'Check snippet:', '```ts', 'const x = 1;', '```'].join('\n')
    );

    const nestedThreeBackticks = [
      '```markdown',
      '## 1. Goal',
      '```ts',
      'const y = 2;',
      '```',
      'Done.',
      '```',
    ].join('\n');
    expect(unwrapSingleFencedBlock(nestedThreeBackticks)).toBe(
      ['## 1. Goal', '```ts', 'const y = 2;', '```', 'Done.'].join('\n')
    );

    const twoBlocks = '```markdown\nFirst\n```\n\nBetween\n\n```markdown\nSecond\n```';
    expect(unwrapSingleFencedBlock(twoBlocks)).toBe(twoBlocks);

    const codeOnly = '```typescript\nconst a = 1;\n```';
    expect(unwrapSingleFencedBlock(codeOnly)).toBe(codeOnly);
  });

  it('extracts raw markdown from REST and protobuf-array RPC payloads while skipping thoughts', () => {
    const restSse = [
      'data: {"candidates":[{"content":{"parts":[{"text":"hidden thought","thought":true}]}}]}',
      'data: {"candidates":[{"content":{"parts":[{"text":"```markdown\\n## 1. Goal\\n"}]}}]}',
      'data: {"candidates":[{"content":{"parts":[{"text":"Keep exact markdown\\n```"}]}}]}',
    ].join('\n');

    expect(extractMarkdownFromRpcPayload(restSse)).toBe('## 1. Goal\nKeep exact markdown');

    const protoPayload = `)]}'\n${JSON.stringify([
      [[null, 'internal reasoning', true]],
      [[null, '```markdown\n']],
      [[null, '## 1. Goal\nFrom RPC\n```']],
    ])}`;

    expect(extractMarkdownFromRpcPayload(protoPayload)).toBe('## 1. Goal\nFrom RPC');
  });

  it('prefers valid raw RPC markdown over flattened DOM text in getLastResponseMarkdown', () => {
    document.body.textContent = '';
    const turn = document.createElement('ms-chat-turn');
    turn.setAttribute('data-turn-role', 'Model');
    const p = document.createElement('p');
    p.textContent = 'Flattened DOM text with missing nuance.';
    turn.appendChild(p);
    document.body.appendChild(turn);

    const preferred = '```markdown\n## 1. Goal\nRaw RPC markdown with exact formatting.\n```';
    expect(getLastResponseMarkdown({ preferredRawMarkdown: preferred })).toBe(
      '## 1. Goal\nRaw RPC markdown with exact formatting.'
    );
    expect(getLastResponseMarkdown()).toBe('Flattened DOM text with missing nuance.');
  });

  it('extracts live AI Studio ms-code-block wrapped in mat-expansion-panel and ignores footer timestamp', () => {
    const briefBody = [
      '## 1. Goal',
      'Fix response extraction so the handoff brief inside the collapsible Markdown card is preserved verbatim.',
      '',
      '## 2. Current State',
      'Updated src/adapters/aistudio/extraction.ts to keep mat-expansion-panel code cards intact.',
      '',
      HANDOFF_CLOSING_LINE,
    ].join('\n');

    const turn = document.createElement('ms-chat-turn');
    turn.setAttribute('data-turn-role', 'Model');

    // Collapsible Thought panel (must be stripped)
    const thoughtPanel = document.createElement('mat-expansion-panel');
    const thoughtHeader = document.createElement('mat-expansion-panel-header');
    thoughtHeader.textContent = 'Thoughts';
    const thoughtBody = document.createElement('div');
    const thoughtPre = document.createElement('pre');
    thoughtPre.textContent = 'Internal chain of thought code sample';
    thoughtBody.appendChild(thoughtPre);
    thoughtPanel.append(thoughtHeader, thoughtBody);

    // AI Studio <> Markdown code-block card wrapped in mat-expansion-panel (must be preserved!)
    const codeBlock = document.createElement('ms-code-block');
    const codePanel = document.createElement('mat-expansion-panel');
    const codeHeader = document.createElement('mat-expansion-panel-header');
    const codeLabel = document.createElement('span');
    codeLabel.textContent = 'Markdown';
    const dlBtn = document.createElement('button');
    dlBtn.setAttribute('aria-label', 'Download');
    dlBtn.textContent = 'download';
    const copyBtn = document.createElement('button');
    copyBtn.setAttribute('aria-label', 'Copy code');
    copyBtn.textContent = 'content_copy';
    const collapseBtn = document.createElement('button');
    collapseBtn.setAttribute('aria-label', 'Collapse');
    collapseBtn.textContent = 'expand_less';
    codeHeader.append(codeLabel, dlBtn, copyBtn, collapseBtn);

    const codeContent = document.createElement('div');
    codeContent.className = 'mat-expansion-panel-content';
    const pre = document.createElement('pre');
    const code = document.createElement('code');
    code.textContent = briefBody;
    pre.appendChild(code);
    codeContent.appendChild(pre);
    codePanel.append(codeHeader, codeContent);
    codeBlock.appendChild(codePanel);

    // Footer with timestamp + duration (must NEVER be extracted as the response)
    const footer = document.createElement('div');
    footer.className = 'model-turn-footer';
    const ts = document.createElement('span');
    ts.textContent = '4:19 PM-42.2s';
    const thumbUp = document.createElement('button');
    thumbUp.textContent = 'thumb_up';
    footer.append(ts, thumbUp);

    turn.append(thoughtPanel, codeBlock, footer);

    expect(hasCodeBlockCopyButton(turn)).toBe(true);
    const extracted = extractResponseMarkdown(turn);
    expect(extracted).toBe(briefBody);
    expect(extracted).not.toContain('4:19 PM');
    expect(extracted).not.toContain('42.2s');
    expect(extracted).not.toContain('Internal chain of thought');
    expect(extracted).not.toContain('content_copy');
    expect(extracted).not.toMatch(/^Markdown$/m);
  });

  it('returns empty string for timestamp-footer-only turns and prefers valid RPC over footer DOM', () => {
    document.body.textContent = '';
    const turn = document.createElement('ms-chat-turn');
    turn.setAttribute('data-turn-role', 'Model');
    const ts = document.createElement('div');
    ts.textContent = '4:19 PM-42.2s';
    turn.appendChild(ts);
    document.body.appendChild(turn);

    expect(extractResponseMarkdown(turn)).toBe('');
    expect(getLastResponseMarkdown()).toBe('');

    const rawRpc = '```markdown\n## 1. Goal\nRecovered from raw RPC stream.\n```';
    expect(getLastResponseMarkdown({ preferredRawMarkdown: rawRpc })).toBe(
      '## 1. Goal\nRecovered from raw RPC stream.'
    );
  });
});

describe('handoff-workflow sanity guard', () => {
  it('rejects empty, timestamp/duration-only, and suspiciously short extracts', () => {
    expect(validateHandoffBrief('')).toEqual({ ok: false, reason: 'empty' });
    expect(validateHandoffBrief('4:19 PM-42.2s')).toEqual({ ok: false, reason: 'timestamp' });
    expect(validateHandoffBrief('4:19 PM · 42.2s')).toEqual({ ok: false, reason: 'timestamp' });
    expect(validateHandoffBrief('Markdown')).toEqual({ ok: false, reason: 'timestamp' });
    expect(validateHandoffBrief('Too short to be a handoff brief.')).toEqual({
      ok: false,
      reason: 'too_short',
    });

    const validBrief = 'A'.repeat(MIN_HANDOFF_LENGTH);
    expect(validateHandoffBrief(validBrief)).toEqual({ ok: true });
  });

  it('aborts navigation and keeps a dismissible error panel when extraction returns footer-only text', async () => {
    const storage = new StorageManager(createMemoryBackend());
    const bus = new EventBus();
    const mountedPanels = new Map<string, HTMLElement>();
    const mountedDialogs = new Map<string, HTMLDialogElement>();
    const registeredQuickActions: Array<{ id: string; label: string; onClick: () => void | Promise<void> }> = [];
    const toastSpy = vi.fn();
    const navigateSpy = vi.fn(async () => true);

    const ui: ShadowUiHost = {
      toast: toastSpy,
      mountFloatingPanel: vi.fn((id, el) => {
        mountedPanels.set(id, el);
      }),
      unmountFloatingPanel: vi.fn((id) => {
        mountedPanels.delete(id);
      }),
      registerToolbarButton: vi.fn(),
      unregisterToolbarButton: vi.fn(),
      registerQuickAction: vi.fn((def) => {
        registeredQuickActions.push(def);
      }),
      unregisterQuickAction: vi.fn(),
      mountDialog: vi.fn((id, el) => {
        Object.assign(el, {
          showModal: () => {
            el.setAttribute('open', '');
          },
          close: () => {
            el.removeAttribute('open');
          },
        });
        mountedDialogs.set(id, el);
      }),
      unmountDialog: vi.fn((id) => {
        mountedDialogs.delete(id);
      }),
      addStyleSheet: vi.fn(),
      removeStyleSheet: vi.fn(),
      openSettingsDrawer: vi.fn(),
      closeSettingsDrawer: vi.fn(),
      resetLauncherPosition: vi.fn(async () => {}),
      isOwnNode: () => false,
    };

    const bridge: MainBridgeClient = {
      setFlag: vi.fn(),
      setFlags: vi.fn(),
      requestStats: vi.fn(),
    };

    const manager = new PluginManager({
      bus,
      bridge,
      storage,
      ui,
      adapter: {
        selectors: {
          getCurrentChatTitle: () => 'Test Chat',
          isNewChatPath: () => false,
          extractMarkdownFromRpcPayload: () => '',
          hasCodeBlockCopyButton: () => true,
        } as never,
        actions: {
          setPromptText: vi.fn(async () => true),
          submitPrompt: vi.fn(async () => true),
          waitForStreamComplete: vi.fn(async () => ({ completed: true, turnEl: null, text: '' })),
          getLastResponseMarkdown: vi.fn(() => '4:19 PM-42.2s'),
          getModelTurns: vi.fn(() => []),
          navigateToNewChat: navigateSpy,
        } as never,
      },
    });

    manager.register(handoffPlugin);
    await manager.boot();

    const quickAction = registeredQuickActions.find((a) => a.label === 'Continue in New Chat');
    expect(quickAction).toBeDefined();
    await quickAction!.onClick();

    // Wait a microtask for dialog to mount, then click primary "Continue in New Chat" button
    await Promise.resolve();
    await Promise.resolve();
    const dialog = Array.from(mountedDialogs.values())[0];
    expect(dialog).toBeDefined();
    const submitBtn = Array.from(dialog.querySelectorAll('button')).find(
      (b) => b.textContent === 'Continue in New Chat'
    );
    expect(submitBtn).toBeDefined();
    submitBtn!.click();

    // Wait for step 3's 600ms RPC grace window + guard failure
    await new Promise((r) => setTimeout(r, 800));

    expect(navigateSpy).not.toHaveBeenCalled();
    const scoped = storage.createScoped<HandoffWorkflowSettings>(
      'handoff-workflow',
      DEFAULT_HANDOFF_SETTINGS
    );
    expect(await scoped.getData(PENDING_HANDOFF_KEY, null)).toBeNull();
    expect(toastSpy).toHaveBeenCalledWith(
      'Could not extract handoff brief — please copy it manually',
      expect.objectContaining({ level: 'error' })
    );

    const progressPanel = mountedPanels.get('handoff-workflow:progress');
    expect(progressPanel).toBeDefined();
    const dismissBtn = Array.from(progressPanel!.querySelectorAll('button')).find(
      (b) => b.textContent === 'Dismiss'
    );
    expect(dismissBtn).toBeDefined();
    dismissBtn!.click();
    expect(mountedPanels.has('handoff-workflow:progress')).toBe(false);

    await manager.disposeAll();
  });
});

describe('pendingHandoff TTL, consume-once, and history capping', () => {
  it('validates TTL boundaries and rejects malformed entries', () => {
    const now = 1_000_000;
    const valid: PendingHandoff = {
      text: 'Brief text',
      autoSend: false,
      createdAt: now - PENDING_HANDOFF_TTL_MS,
      sourceTitle: 'Source Chat',
    };
    expect(isPendingHandoffValid(valid, now)).toBe(true);
    expect(isPendingHandoffValid({ ...valid, createdAt: now - PENDING_HANDOFF_TTL_MS - 1 }, now)).toBe(false);
    expect(isPendingHandoffValid({ ...valid, text: '   ' }, now)).toBe(false);
    expect(isPendingHandoffValid(null, now)).toBe(false);
  });

  it('consumes a valid pendingHandoff strictly once even under concurrent calls', async () => {
    const manager = new StorageManager(createMemoryBackend());
    const scoped = manager.createScoped<HandoffWorkflowSettings>(
      'handoff-workflow',
      DEFAULT_HANDOFF_SETTINGS
    );
    const now = 5_000_000;
    const pending: PendingHandoff = {
      text: '## 1. Goal\nContinue work',
      autoSend: true,
      createdAt: now - 10_000,
      sourceTitle: 'Build Feature X',
    };

    await scoped.setData(PENDING_HANDOFF_KEY, pending);

    const [first, second] = await Promise.all([
      consumePendingHandoff(scoped, now),
      consumePendingHandoff(scoped, now),
    ]);

    const nonNull = [first, second].filter(Boolean);
    expect(nonNull).toHaveLength(1);
    expect(nonNull[0]).toEqual(pending);
    expect(await scoped.getData(PENDING_HANDOFF_KEY, null)).toBeNull();
  });

  it('returns null and clears expired pendingHandoff entries', async () => {
    const manager = new StorageManager(createMemoryBackend());
    const scoped = manager.createScoped<HandoffWorkflowSettings>(
      'handoff-workflow',
      DEFAULT_HANDOFF_SETTINGS
    );
    const now = 5_000_000;
    await scoped.setData(PENDING_HANDOFF_KEY, {
      text: 'Stale brief',
      autoSend: false,
      createdAt: now - PENDING_HANDOFF_TTL_MS - 5_000,
      sourceTitle: 'Old Chat',
    } satisfies PendingHandoff);

    const result = await consumePendingHandoff(scoped, now);
    expect(result).toBeNull();
    expect(await scoped.getData(PENDING_HANDOFF_KEY, null)).toBeNull();
  });

  it('caps saved handoff history at the last 5 entries newest-first', async () => {
    const manager = new StorageManager(createMemoryBackend());
    const scoped = manager.createScoped<HandoffWorkflowSettings>(
      'handoff-workflow',
      DEFAULT_HANDOFF_SETTINGS
    );

    for (let i = 1; i <= 7; i++) {
      await appendHandoffHistory(scoped, {
        id: `hf_${i}`,
        text: `Brief ${i}`,
        createdAt: i * 1000,
        sourceTitle: `Chat ${i}`,
        templateId: 'universal',
      });
    }

    const history = await loadHandoffHistory(scoped);
    expect(history).toHaveLength(MAX_HANDOFF_HISTORY);
    expect(history.map((h) => h.id)).toEqual(['hf_7', 'hf_6', 'hf_5', 'hf_4', 'hf_3']);
  });
});

describe('PluginManager quick-action auto-cleanup', () => {
  it('registers namespaced quick action and unregisters it on plugin disable', async () => {
    const storage = new StorageManager(createMemoryBackend());
    const bus = new EventBus();
    const ui: ShadowUiHost = {
      toast: vi.fn(),
      mountFloatingPanel: vi.fn(),
      unmountFloatingPanel: vi.fn(),
      registerToolbarButton: vi.fn(),
      unregisterToolbarButton: vi.fn(),
      registerQuickAction: vi.fn(),
      unregisterQuickAction: vi.fn(),
      mountDialog: vi.fn(),
      unmountDialog: vi.fn(),
      addStyleSheet: vi.fn(),
      removeStyleSheet: vi.fn(),
      openSettingsDrawer: vi.fn(),
      closeSettingsDrawer: vi.fn(),
      resetLauncherPosition: vi.fn(async () => {}),
      isOwnNode: () => false,
    };
    const bridge: MainBridgeClient = {
      setFlag: vi.fn(),
      setFlags: vi.fn(),
      requestStats: vi.fn(),
    };

    const manager = new PluginManager({
      bus,
      bridge,
      storage,
      ui,
      adapter: {
        selectors: {} as never,
        actions: {} as never,
      },
    });

    const p: PowerpackPlugin = {
      id: 'sample-plugin',
      name: 'Sample',
      description: 'Quick action test',
      defaultEnabled: true,
      defaultSettings: {},
      settingsSchema: [],
      init(ctx) {
        ctx.ui.registerQuickAction({
          id: 'run',
          label: 'Run Sample',
          onClick: () => {},
        });
      },
      dispose() {},
    };

    manager.register(p);
    await manager.boot();
    expect(ui.registerQuickAction).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'sample-plugin:run', label: 'Run Sample' })
    );

    await manager.setEnabled('sample-plugin', false);
    expect(ui.unregisterQuickAction).toHaveBeenCalledWith('sample-plugin:run');
  });
});
