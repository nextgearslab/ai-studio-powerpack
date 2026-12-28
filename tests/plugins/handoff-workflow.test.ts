import { describe, expect, it, vi } from 'vitest';
import {
  aistudioAdapter,
  extractMarkdownFromRpcPayload,
  extractResponseMarkdown,
  hasCodeBlockCopyButton,
  hasCompletedModelTurnFooter,
  unwrapSingleFencedBlock,
} from '../../src/adapters/aistudio';
import {
  getLastResponseMarkdown,
  waitForStreamComplete,
} from '../../src/adapters/aistudio/actions';
import { EventBus } from '../../src/core/event-bus';
import { PluginManager } from '../../src/core/plugin-manager';
import { StorageManager, type StorageBackend } from '../../src/core/storage';
import type { MainBridgeClient, PowerpackPlugin, ShadowUiHost } from '../../src/core/types';
import { plugin as handoffPlugin } from '../../src/plugins/handoff-workflow';
import {
  DEFAULT_HANDOFF_SETTINGS,
  DEFAULT_RENAME_PREFIX,
  DRAFT_GUARD_SETTLE_MS,
  MAX_HANDOFF_HISTORY,
  MIN_HANDOFF_LENGTH,
  PENDING_HANDOFF_KEY,
  PENDING_HANDOFF_TTL_MS,
  POST_EXTRACT_VERIFY_MS,
  RENAME_SAVE_WAIT_TIMEOUT_MS,
  SAVE_SETTLE_MS,
  SAVE_WAIT_TIMEOUT_MS,
  STREAM_FOOTER_FALLBACK_MS,
  STREAM_SETTLE_MS,
  appendHandoffHistory,
  consumePendingHandoff,
  isPendingHandoffValid,
  loadHandoffHistory,
  resetTemplateOverride,
  resolveEffectiveRenamePrefix,
  saveTemplateOverride,
  validateHandoffBrief,
  type HandoffWorkflowSettings,
  type PendingHandoff,
} from '../../src/plugins/handoff-workflow/state';
import { HANDOFF_WORKFLOW_CSS } from '../../src/plugins/handoff-workflow/styles';
import {
  CODING_HANDOFF_TEMPLATE,
  HANDOFF_CLOSING_LINE,
  UNIVERSAL_HANDOFF_TEMPLATE,
  buildHandoffPrompt,
  getFactoryTemplate,
  hasTemplateOverride,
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
  it('builds Universal Full-Chat Memory Transfer template with anti-recency-bias rule and all 6 sections', () => {
    const prompt = buildHandoffPrompt({ templateId: 'universal' });
    expect(prompt).toBe(UNIVERSAL_HANDOFF_TEMPLATE);
    expect(prompt).toContain('Full-Chat Memory Transfer');
    expect(prompt).toContain('FOUR backticks');
    expect(prompt).toContain('````markdown ... ````');
    expect(prompt).toContain('MUST use 3 backticks');
    expect(prompt).toContain('Fight recency bias');
    expect(prompt).toContain('early, middle, and late turns');
    expect(prompt).toContain('confirmed facts from unverified items');
    expect(prompt).toContain('## 1. Overall Scope & Topics Covered');
    expect(prompt).toContain('## 2. Complete Context & Chronological/Topical Memory');
    expect(prompt).toContain('## 3. Working Style & User Preferences (CRITICAL)');
    expect(prompt).toContain('Do NOT compress these into a single bullet');
    expect(prompt).toContain('## 4. Open Threads, Parked Ideas & Known Gotchas');
    expect(prompt).toContain('## 5. Where We Left Off Right Now');
    expect(prompt).toContain('## 6. Verbatim Reference Details');
    expect(prompt.endsWith(HANDOFF_CLOSING_LINE)).toBe(true);
    expect(HANDOFF_CLOSING_LINE).toContain('reflecting the full scope and where we left off');
  });

  it('builds Coding / Repo Full-Chat Memory Transfer emphasizing repo paths, commits, invariants, tests, and IDE habits', () => {
    const prompt = buildHandoffPrompt({ templateId: 'coding' });
    expect(prompt).toBe(CODING_HANDOFF_TEMPLATE);
    expect(prompt).toContain('Full-Chat Memory Transfer');
    expect(prompt).toContain('FOUR backticks');
    expect(prompt).toContain('````markdown ... ````');
    expect(prompt).toContain('MUST use 3 backticks');
    expect(prompt).toContain('Fight recency bias');
    expect(prompt).toContain('repo file paths');
    expect(prompt).toContain('commits/branches');
    expect(prompt).toContain('architecture invariants');
    expect(prompt).toContain('verified test counts');
    expect(prompt).toContain('IDE workflow habits');
    expect(prompt).toContain('## 1. Overall Scope & Topics Covered');
    expect(prompt).toContain('## 2. Complete Context & Chronological/Topical Memory');
    expect(prompt).toContain('## 3. Working Style & User Preferences (CRITICAL)');
    expect(prompt).toContain('## 4. Open Threads, Parked Ideas & Known Gotchas');
    expect(prompt).toContain('## 5. Where We Left Off Right Now');
    expect(prompt).toContain('## 6. Verbatim Reference Details');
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

  it('prefers one-off unsaved overrideText and still appends optional customNote', () => {
    const oneOff = 'Custom one-off prompt just for this run.';
    expect(
      buildHandoffPrompt({
        templateId: 'coding',
        overrideText: `  ${oneOff}  `,
        templateOverrides: { coding: 'Saved coding override.' },
        customNote: 'Preserve exact error codes.',
      })
    ).toBe(`${oneOff}\n\nAdditional Focus / Instructions:\nPreserve exact error codes.`);
  });

  it('persists, resolves, migrates, and resets per-template overrides cleanly', async () => {
    const manager = new StorageManager(createMemoryBackend());
    const scoped = manager.createScoped<HandoffWorkflowSettings>(
      'handoff-workflow',
      DEFAULT_HANDOFF_SETTINGS
    );

    // Seed legacy customTemplate to verify smooth migration/coexistence
    await scoped.setSettings({ customTemplate: 'Legacy custom prompt' });
    let settings = await scoped.getSettings();
    expect(hasTemplateOverride('custom', settings.customTemplate, settings.templateOverrides)).toBe(
      true
    );
    expect(
      buildHandoffPrompt({
        templateId: 'custom',
        customTemplate: settings.customTemplate,
        templateOverrides: settings.templateOverrides,
      })
    ).toBe('Legacy custom prompt');

    // Save override for universal & coding
    settings = await saveTemplateOverride(scoped, 'universal', 'My Universal Memory Prompt');
    expect(settings.templateOverrides.universal).toBe('My Universal Memory Prompt');
    expect(settings.templateOverrides.custom).toBe('Legacy custom prompt');
    expect(
      hasTemplateOverride('universal', settings.customTemplate, settings.templateOverrides)
    ).toBe(true);
    expect(
      buildHandoffPrompt({
        templateId: 'universal',
        customTemplate: settings.customTemplate,
        templateOverrides: settings.templateOverrides,
      })
    ).toBe('My Universal Memory Prompt');

    settings = await saveTemplateOverride(scoped, 'coding', 'My Coding Memory Prompt');
    expect(settings.templateOverrides.coding).toBe('My Coding Memory Prompt');
    expect(
      buildHandoffPrompt({
        templateId: 'coding',
        customTemplate: settings.customTemplate,
        templateOverrides: settings.templateOverrides,
      })
    ).toBe('My Coding Memory Prompt');

    // Reset universal back to factory default without affecting coding or custom
    settings = await resetTemplateOverride(scoped, 'universal');
    expect(settings.templateOverrides.universal).toBeUndefined();
    expect(
      hasTemplateOverride('universal', settings.customTemplate, settings.templateOverrides)
    ).toBe(false);
    expect(
      buildHandoffPrompt({
        templateId: 'universal',
        customTemplate: settings.customTemplate,
        templateOverrides: settings.templateOverrides,
      })
    ).toBe(getFactoryTemplate('universal'));
    expect(settings.templateOverrides.coding).toBe('My Coding Memory Prompt');

    // Reset custom clears both templateOverrides.custom and legacy customTemplate
    settings = await resetTemplateOverride(scoped, 'custom');
    expect(settings.templateOverrides.custom).toBeUndefined();
    expect(settings.customTemplate).toBe('');
    expect(hasTemplateOverride('custom', settings.customTemplate, settings.templateOverrides)).toBe(
      false
    );
  });
});

describe('handoff-workflow inline prompt editor modal', () => {
  it('switches tabs, saves/resets overrides, and sends unsaved one-off edits with custom note', async () => {
    const storage = new StorageManager(createMemoryBackend());
    const bus = new EventBus();
    const mountedDialogs = new Map<string, HTMLDialogElement>();
    const registeredQuickActions: Array<{ id: string; label: string; onClick: () => void | Promise<void> }> = [];
    const setPromptSpy = vi.fn(async () => true);

    const ui: ShadowUiHost = {
      toast: vi.fn(),
      mountFloatingPanel: vi.fn(),
      unmountFloatingPanel: vi.fn(),
      registerToolbarButton: vi.fn(),
      unregisterToolbarButton: vi.fn(),
      registerQuickAction: vi.fn((def) => registeredQuickActions.push(def)),
      unregisterQuickAction: vi.fn(),
      setPillBadge: vi.fn(),
      mountDialog: vi.fn((id, el) => {
        Object.assign(el, {
          showModal: () => el.setAttribute('open', ''),
          close: () => el.removeAttribute('open'),
        });
        mountedDialogs.set(id, el);
      }),
      unmountDialog: vi.fn((id) => mountedDialogs.delete(id)),
      addStyleSheet: vi.fn(),
      removeStyleSheet: vi.fn(),
      openSettingsDrawer: vi.fn(),
      closeSettingsDrawer: vi.fn(),
      resetLauncherPosition: vi.fn(async () => {}),
      isOwnNode: () => false,
    };

    const manager = new PluginManager({
      bus,
      bridge: { setFlag: vi.fn(), setFlags: vi.fn(), requestStats: vi.fn() },
      storage,
      ui,
      adapter: {
        selectors: {
          getCurrentChatTitle: () => 'Editor Test Chat',
          isNewChatPath: () => false,
          extractMarkdownFromRpcPayload: () => '',
          hasCodeBlockCopyButton: () => false,
        } as never,
        actions: {
          setPromptText: setPromptSpy,
          submitPrompt: vi.fn(async () => false),
          waitForStreamComplete: vi.fn(),
          getLastResponseMarkdown: vi.fn(() => ''),
          getModelTurns: vi.fn(() => []),
          navigateToNewChat: vi.fn(async () => false),
        } as never,
      },
    });

    manager.register(handoffPlugin);
    await manager.boot();

    try {
      await registeredQuickActions.find((a) => a.label === 'Continue in New Chat')!.onClick();
      await new Promise((r) => setTimeout(r, 0));
      const dialog = Array.from(mountedDialogs.values())[0];
      expect(dialog).toBeDefined();

      const editor = dialog.querySelector('textarea.aispp-handoff-prompt-editor') as HTMLTextAreaElement;
      const noteEl = dialog.querySelector('textarea.aispp-handoff-note') as HTMLTextAreaElement;
      const statusEl = dialog.querySelector('.aispp-handoff-editor-status') as HTMLDivElement;
      const buttons = Array.from(dialog.querySelectorAll('button'));
      const saveBtn = buttons.find((b) => b.textContent === 'Save Override') as HTMLButtonElement;
      const resetBtn = buttons.find((b) => b.textContent === 'Reset to Default') as HTMLButtonElement;
      const codingTab = buttons.find((b) => b.textContent === 'Coding / Repo') as HTMLButtonElement;
      const universalTab = buttons.find((b) => b.textContent === 'Universal') as HTMLButtonElement;
      const submitBtn = buttons.find((b) => b.textContent === 'Continue in New Chat') as HTMLButtonElement;

      // Initial state: Universal factory default, Reset & Save disabled
      expect(editor.value).toBe(UNIVERSAL_HANDOFF_TEMPLATE);
      expect(saveBtn.disabled).toBe(true);
      expect(resetBtn.disabled).toBe(true);

      // Switch tab to Coding / Repo updates editor
      codingTab.click();
      expect(editor.value).toBe(CODING_HANDOFF_TEMPLATE);

      // Edit without saving -> unsaved hint + Save/Reset enabled
      editor.value = 'Edited Coding Prompt Override';
      editor.dispatchEvent(new Event('input'));
      expect(statusEl.textContent).toBe('Unsaved edit (used for this run)');
      expect(saveBtn.disabled).toBe(false);
      expect(resetBtn.disabled).toBe(false);

      // Save Override persists coding override
      saveBtn.click();
      await new Promise((r) => setTimeout(r, 20));
      const scoped = storage.createScoped<HandoffWorkflowSettings>(
        'handoff-workflow',
        DEFAULT_HANDOFF_SETTINGS
      );
      expect((await scoped.getSettings()).templateOverrides.coding).toBe(
        'Edited Coding Prompt Override'
      );
      expect(saveBtn.disabled).toBe(true);
      expect(resetBtn.disabled).toBe(false);

      // Switch to Universal and back to Coding -> persisted override is loaded
      universalTab.click();
      expect(editor.value).toBe(UNIVERSAL_HANDOFF_TEMPLATE);
      codingTab.click();
      expect(editor.value).toBe('Edited Coding Prompt Override');

      // Make a one-off unsaved edit + Custom Note, then submit
      editor.value = 'One-off Coding Run Prompt';
      editor.dispatchEvent(new Event('input'));
      noteEl.value = 'Keep exact test counts.';
      submitBtn.click();
      await new Promise((r) => setTimeout(r, 20));

      expect(setPromptSpy).toHaveBeenCalledWith(
        'One-off Coding Run Prompt\n\nAdditional Focus / Instructions:\nKeep exact test counts.'
      );
      // Persisted override must remain untouched by the unsaved run edit
      expect((await scoped.getSettings()).templateOverrides.coding).toBe(
        'Edited Coding Prompt Override'
      );

      // Reset to Default clears coding override and disables Reset button
      await registeredQuickActions.find((a) => a.label === 'Continue in New Chat')!.onClick();
      await new Promise((r) => setTimeout(r, 0));
      codingTab.click();
      resetBtn.click();
      await new Promise((r) => setTimeout(r, 20));
      expect((await scoped.getSettings()).templateOverrides.coding).toBeUndefined();
      expect(editor.value).toBe(CODING_HANDOFF_TEMPLATE);
      expect(resetBtn.disabled).toBe(true);
    } finally {
      await manager.disposeAll();
    }
  });

  it('persists autoSend toggle with dynamic subtitle and last-selected template tab across reloads', async () => {
    const backend = createMemoryBackend();
    const createHarness = () => {
      const storage = new StorageManager(backend);
      const bus = new EventBus();
      const mountedDialogs = new Map<string, HTMLDialogElement>();
      const registeredQuickActions: Array<{
        id: string;
        label: string;
        onClick: () => void | Promise<void>;
      }> = [];

      const ui: ShadowUiHost = {
        toast: vi.fn(),
        mountFloatingPanel: vi.fn(),
        unmountFloatingPanel: vi.fn(),
        registerToolbarButton: vi.fn(),
        unregisterToolbarButton: vi.fn(),
        registerQuickAction: vi.fn((def) => registeredQuickActions.push(def)),
        unregisterQuickAction: vi.fn(),
        setPillBadge: vi.fn(),
        mountDialog: vi.fn((id, el) => {
          Object.assign(el, {
            showModal: () => el.setAttribute('open', ''),
            close: () => el.removeAttribute('open'),
          });
          mountedDialogs.set(id, el);
        }),
        unmountDialog: vi.fn((id) => mountedDialogs.delete(id)),
        addStyleSheet: vi.fn(),
        removeStyleSheet: vi.fn(),
        openSettingsDrawer: vi.fn(),
        closeSettingsDrawer: vi.fn(),
        resetLauncherPosition: vi.fn(async () => {}),
        isOwnNode: () => false,
      };

      const manager = new PluginManager({
        bus,
        bridge: { setFlag: vi.fn(), setFlags: vi.fn(), requestStats: vi.fn() },
        storage,
        ui,
        adapter: {
          selectors: {
            getCurrentChatTitle: () => 'Persist Test Chat',
            isNewChatPath: () => false,
            extractMarkdownFromRpcPayload: () => '',
            hasCodeBlockCopyButton: () => false,
          } as never,
          actions: {
            setPromptText: vi.fn(async () => true),
            submitPrompt: vi.fn(async () => false),
            waitForStreamComplete: vi.fn(),
            getLastResponseMarkdown: vi.fn(() => ''),
            getModelTurns: vi.fn(() => []),
            navigateToNewChat: vi.fn(async () => false),
          } as never,
        },
      });
      manager.register(handoffPlugin);
      return { storage, manager, mountedDialogs, registeredQuickActions };
    };

    // Session 1: toggle autoSend ON and switch template tab to Coding / Repo
    const s1 = createHarness();
    await s1.manager.boot();
    try {
      await s1.registeredQuickActions.find((a) => a.label === 'Continue in New Chat')!.onClick();
      await new Promise((r) => setTimeout(r, 0));
      const dialog = Array.from(s1.mountedDialogs.values())[0];
      const toggle = dialog.querySelector('input.aispp-switch') as HTMLInputElement;
      const toggleHint = dialog.querySelector(
        '.aispp-handoff-toggle-copy .aispp-handoff-hint'
      ) as HTMLDivElement;
      const codingTab = Array.from(dialog.querySelectorAll('button')).find(
        (b) => b.textContent === 'Coding / Repo'
      ) as HTMLButtonElement;

      expect(toggle.checked).toBe(false);
      expect(toggleHint.textContent).toBe('Off — paste only so you can review before sending.');

      toggle.checked = true;
      toggle.dispatchEvent(new Event('change'));
      expect(toggleHint.textContent).toBe('On — will automatically submit in the new chat.');

      codingTab.click();
      await new Promise((r) => setTimeout(r, 20));

      const scoped = s1.storage.createScoped<HandoffWorkflowSettings>(
        'handoff-workflow',
        DEFAULT_HANDOFF_SETTINGS
      );
      const saved = await scoped.getSettings();
      expect(saved.autoSend).toBe(true);
      expect(saved.defaultTemplate).toBe('coding');
    } finally {
      await s1.manager.disposeAll();
    }

    // Session 2: fresh boot reloads persisted autoSend + defaultTemplate into the modal
    const s2 = createHarness();
    await s2.manager.boot();
    try {
      await s2.registeredQuickActions.find((a) => a.label === 'Continue in New Chat')!.onClick();
      await new Promise((r) => setTimeout(r, 0));
      const dialog = Array.from(s2.mountedDialogs.values())[0];
      const toggle = dialog.querySelector('input.aispp-switch') as HTMLInputElement;
      const toggleHint = dialog.querySelector(
        '.aispp-handoff-toggle-copy .aispp-handoff-hint'
      ) as HTMLDivElement;
      const codingTab = Array.from(dialog.querySelectorAll('button')).find(
        (b) => b.textContent === 'Coding / Repo'
      ) as HTMLButtonElement;

      expect(toggle.checked).toBe(true);
      expect(toggleHint.textContent).toBe('On — will automatically submit in the new chat.');
      expect(codingTab.getAttribute('aria-checked')).toBe('true');

      // Toggle back OFF and verify persistence
      toggle.checked = false;
      toggle.dispatchEvent(new Event('change'));
      await new Promise((r) => setTimeout(r, 20));
      expect(toggleHint.textContent).toBe('Off — paste only so you can review before sending.');

      const scoped = s2.storage.createScoped<HandoffWorkflowSettings>(
        'handoff-workflow',
        DEFAULT_HANDOFF_SETTINGS
      );
      expect((await scoped.getSettings()).autoSend).toBe(false);
    } finally {
      await s2.manager.disposeAll();
    }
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

  it('unwraps 4-backtick outer fence containing nested 3-backtick bash code blocks without losing content', () => {
    const innerContent = [
      '## 1. Overall Scope & Topics Covered',
      'Full chat memory transfer brief.',
      '',
      '## 6. Verbatim Reference Details',
      '```bash',
      'npm run typecheck && npm run test && npm run build',
      '```',
      '',
      'More details after nested block:',
      '```',
      'plain nested block',
      '```',
      '',
      HANDOFF_CLOSING_LINE,
    ].join('\n');

    const fourTickWrapped = `\`\`\`\`markdown\n${innerContent}\n\`\`\`\``;
    expect(unwrapSingleFencedBlock(fourTickWrapped)).toBe(innerContent);
  });

  it('preserves full raw markdown when a broken 3-backtick fence closes early and text spills below', () => {
    const brokenEarlyClose = [
      '```markdown',
      '## 1. Overall Scope',
      'Initial section.',
      '```',
      '## 5. Where We Left Off Right Now',
      'This spilled prose MUST NOT be truncated!',
      '```bash',
      'git status',
      '```',
      HANDOFF_CLOSING_LINE,
    ].join('\n');

    expect(unwrapSingleFencedBlock(brokenEarlyClose)).toBe(brokenEarlyClose);

    const restPayload = JSON.stringify({
      candidates: [
        {
          content: {
            parts: [
              { text: 'hidden thought', thought: true },
              { text: brokenEarlyClose },
            ],
          },
        },
      ],
    });
    expect(extractMarkdownFromRpcPayload(restPayload)).toBe(brokenEarlyClose);

    const brokenWithNested = [
      '```markdown',
      '## 1. Scope',
      '```bash',
      'npm run test',
      '```',
      '```',
      '## 6. Spilled Reference Details',
      'Still intact below early closing fence.',
    ].join('\n');
    expect(unwrapSingleFencedBlock(brokenWithNested)).toBe(brokenWithNested);
  });

  it('extracts full DOM turn when ms-code-block is followed by sibling prose and extra code blocks', () => {
    const turn = document.createElement('ms-chat-turn');
    turn.setAttribute('data-turn-role', 'Model');

    const thought = document.createElement('ms-thought-chunk');
    thought.textContent = 'Thought reasoning to exclude';

    const firstBlock = document.createElement('ms-code-block');
    const firstHeader = document.createElement('div');
    firstHeader.className = 'code-block-header';
    const firstLang = document.createElement('span');
    firstLang.textContent = 'Markdown';
    const copyBtn = document.createElement('button');
    copyBtn.textContent = 'content_copy';
    firstHeader.append(firstLang, copyBtn);
    const firstPre = document.createElement('pre');
    const firstCode = document.createElement('code');
    firstCode.textContent = '## 1. Overall Scope\nFirst part inside broken card.';
    firstPre.appendChild(firstCode);
    firstBlock.append(firstHeader, firstPre);

    const spilledPara = document.createElement('p');
    spilledPara.textContent = '## 5. Where We Left Off\nSpilled prose below the first code block.';

    const secondBlock = document.createElement('ms-code-block');
    const secondPre = document.createElement('pre');
    const secondCode = document.createElement('code');
    secondCode.className = 'language-bash';
    secondCode.textContent = 'npm run typecheck';
    secondPre.appendChild(secondCode);
    secondBlock.appendChild(secondPre);

    const footer = document.createElement('div');
    footer.className = 'model-turn-footer';
    footer.textContent = '9:54 AM · 1m 12s';

    turn.append(thought, firstBlock, spilledPara, secondBlock, footer);

    const extracted = extractResponseMarkdown(turn);
    expect(extracted).toContain('## 1. Overall Scope');
    expect(extracted).toContain('First part inside broken card.');
    expect(extracted).toContain('Spilled prose below the first code block.');
    expect(extracted).toContain('```bash\nnpm run typecheck\n```');
    expect(extracted).not.toContain('Thought reasoning to exclude');
    expect(extracted).not.toContain('content_copy');
    expect(extracted).not.toContain('9:54 AM');
    expect(extracted).not.toContain('1m 12s');
  });

  it('ignores compound duration timestamp footers like 9:54 AM · 1m 12s', () => {
    const turn = document.createElement('ms-chat-turn');
    turn.setAttribute('data-turn-role', 'Model');
    const footer = document.createElement('div');
    footer.textContent = '9:54 AM · 1m 12s';
    turn.appendChild(footer);
    expect(extractResponseMarkdown(turn)).toBe('');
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
    expect(validateHandoffBrief('9:54 AM · 1m 12s')).toEqual({ ok: false, reason: 'timestamp' });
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
      setPillBadge: vi.fn(),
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

describe('handoff-workflow wait-for-save step', () => {
  function createSaveHarness(briefText: string) {
    const storage = new StorageManager(createMemoryBackend());
    const bus = new EventBus();
    const mountedPanels = new Map<string, HTMLElement>();
    const mountedDialogs = new Map<string, HTMLDialogElement>();
    const registeredQuickActions: Array<{
      id: string;
      label: string;
      onClick: () => void | Promise<void>;
    }> = [];
    const navigateSpy = vi.fn(async () => true);

    const ui: ShadowUiHost = {
      toast: vi.fn(),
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
      setPillBadge: vi.fn(),
      mountDialog: vi.fn((id, el) => {
        Object.assign(el, {
          showModal: () => el.setAttribute('open', ''),
          close: () => el.removeAttribute('open'),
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

    const manager = new PluginManager({
      bus,
      bridge: { setFlag: vi.fn(), setFlags: vi.fn(), requestStats: vi.fn() },
      storage,
      ui,
      adapter: {
        selectors: {
          getCurrentChatTitle: () => 'Save Wait Chat',
          isNewChatPath: () => false,
          extractMarkdownFromRpcPayload: () => briefText,
          hasCodeBlockCopyButton: () => true,
        } as never,
        actions: {
          setPromptText: vi.fn(async () => true),
          submitPrompt: vi.fn(async () => true),
          waitForStreamComplete: vi.fn(async () => {
            bus.emit('net:rpc-complete', {
              kind: 'generate',
              url: 'https://clients6.google.com/v1/GenerateContent',
              reqBodyText: '',
              status: 200,
              resText: 'mock',
              preDomTokens: null,
              preModel: null,
              chatId: 'chat-1',
              chatTitle: 'Save Wait Chat',
              transport: 'fetch',
            });
            return { completed: true, turnEl: null, text: '' };
          }),
          getLastResponseMarkdown: vi.fn(() => briefText),
          getModelTurns: vi.fn(() => []),
          navigateToNewChat: navigateSpy,
        } as never,
      },
    });

    manager.register(handoffPlugin);

    const startHandoff = async () => {
      await registeredQuickActions.find((a) => a.label === 'Continue in New Chat')!.onClick();
      await vi.advanceTimersByTimeAsync(0);
      const dialog = Array.from(mountedDialogs.values())[0];
      const submitBtn = Array.from(dialog.querySelectorAll('button')).find(
        (b) => b.textContent === 'Continue in New Chat'
      );
      submitBtn!.click();
      await vi.advanceTimersByTimeAsync(10);
    };

    return { storage, bus, manager, mountedPanels, navigateSpy, startHandoff };
  }

  it('waits for UpdatePrompt save event, settles briefly, then navigates', async () => {
    vi.useFakeTimers();
    const brief = 'B'.repeat(MIN_HANDOFF_LENGTH + 40);
    const h = createSaveHarness(brief);
    await h.manager.boot();

    try {
      await h.startHandoff();

      const panel = h.mountedPanels.get('handoff-workflow:progress');
      expect(panel).toBeDefined();
      expect(panel!.textContent).toContain('Waiting for chat to save…');
      const navNowBtn = Array.from(panel!.querySelectorAll('button')).find(
        (b) => b.textContent === 'Navigate Now'
      ) as HTMLButtonElement;
      expect(navNowBtn.hidden).toBe(false);
      expect(h.navigateSpy).not.toHaveBeenCalled();

      // Fire Drive autosave completion event
      h.bus.emit('net:rpc-complete', {
        kind: 'update_prompt',
        url: 'https://clients6.google.com/v1/UpdatePrompt',
        reqBodyText: '',
        status: 200,
        resText: '{}',
        preDomTokens: null,
        preModel: null,
        chatId: 'chat-1',
        chatTitle: 'Save Wait Chat',
        transport: 'fetch',
      });

      // Should wait the brief settle window before navigating
      await vi.advanceTimersByTimeAsync(SAVE_SETTLE_MS - 50);
      expect(h.navigateSpy).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(100);
      expect(h.navigateSpy).toHaveBeenCalledTimes(1);
    } finally {
      await h.manager.disposeAll();
      vi.useRealTimers();
    }
  });

  it('falls back to navigating after timeout if UpdatePrompt never fires', async () => {
    vi.useFakeTimers();
    const brief = 'C'.repeat(MIN_HANDOFF_LENGTH + 40);
    const h = createSaveHarness(brief);
    await h.manager.boot();

    try {
      await h.startHandoff();
      expect(h.navigateSpy).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(SAVE_WAIT_TIMEOUT_MS - 100);
      expect(h.navigateSpy).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(150);
      expect(h.navigateSpy).toHaveBeenCalledTimes(1);
    } finally {
      await h.manager.disposeAll();
      vi.useRealTimers();
    }
  });

  it('skips waiting when clicking Navigate Now and aborts cleanly on Cancel', async () => {
    vi.useFakeTimers();
    const brief = 'D'.repeat(MIN_HANDOFF_LENGTH + 40);

    // Sub-case 1: Navigate Now skips wait immediately
    const h1 = createSaveHarness(brief);
    await h1.manager.boot();
    try {
      await h1.startHandoff();
      const panel = h1.mountedPanels.get('handoff-workflow:progress')!;
      const navNowBtn = Array.from(panel.querySelectorAll('button')).find(
        (b) => b.textContent === 'Navigate Now'
      ) as HTMLButtonElement;
      navNowBtn.click();
      await vi.advanceTimersByTimeAsync(20);
      expect(h1.navigateSpy).toHaveBeenCalledTimes(1);
    } finally {
      await h1.manager.disposeAll();
    }

    // Sub-case 2: Cancel aborts save wait without navigating or persisting pendingHandoff
    const h2 = createSaveHarness(brief);
    await h2.manager.boot();
    try {
      await h2.startHandoff();
      const panel = h2.mountedPanels.get('handoff-workflow:progress')!;
      const cancelBtn = Array.from(panel.querySelectorAll('button')).find(
        (b) => b.textContent === 'Cancel'
      ) as HTMLButtonElement;
      cancelBtn.click();
      await vi.advanceTimersByTimeAsync(SAVE_WAIT_TIMEOUT_MS + 500);
      expect(h2.navigateSpy).not.toHaveBeenCalled();

      const scoped = h2.storage.createScoped<HandoffWorkflowSettings>(
        'handoff-workflow',
        DEFAULT_HANDOFF_SETTINGS
      );
      expect(await scoped.getData(PENDING_HANDOFF_KEY, null)).toBeNull();
    } finally {
      await h2.manager.disposeAll();
      vi.useRealTimers();
    }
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
      setPillBadge: vi.fn(),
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

describe('handoff-workflow quota limit-hit recovery, fallback picker, and live auto-send toggle', () => {
  function createRecoveryHarness(opts: {
    initialAutoSend?: boolean;
    availableModels?: Array<{ id: string; label: string }>;
    briefText?: string;
  }) {
    const storage = new StorageManager(createMemoryBackend());
    const bus = new EventBus();
    const mountedPanels = new Map<string, HTMLElement>();
    const mountedDialogs = new Map<string, HTMLDialogElement>();
    const registeredQuickActions: Array<{
      id: string;
      label: string;
      onClick: () => void | Promise<void>;
    }> = [];

    const brief = opts.briefText ?? 'H'.repeat(MIN_HANDOFF_LENGTH + 60);
    let currentModel = 'gemini-4-neon';
    let attemptCount = 0;

    const dismissQuotaModalSpy = vi.fn(async () => true);
    const switchModelSpy = vi.fn(async (target: string) => {
      currentModel = target;
      return true;
    });
    const rerunLastTurnSpy = vi.fn(async () => true);
    const navigateSpy = vi.fn(async () => true);
    const listAvailableModelsSpy = vi.fn(
      async () =>
        opts.availableModels ?? [
          { id: 'gemini-4-neon', label: 'Gemini 4 Neon' },
          { id: 'gemini-helium', label: 'Gemini Helium' },
          { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
        ]
    );

    const ui: ShadowUiHost = {
      toast: vi.fn(),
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
      setPillBadge: vi.fn(),
      mountDialog: vi.fn((id, el) => {
        Object.assign(el, {
          showModal: () => el.setAttribute('open', ''),
          close: () => el.removeAttribute('open'),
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

    const manager = new PluginManager({
      bus,
      bridge: { setFlag: vi.fn(), setFlags: vi.fn(), requestStats: vi.fn() },
      storage,
      ui,
      adapter: {
        selectors: {
          getCurrentChatTitle: () => 'Limit Recovery Chat',
          getCurrentChatId: () => 'chat-limit-1',
          isNewChatPath: () => false,
          readModelForMeter: () => currentModel,
          extractMarkdownFromRpcPayload: () => brief,
          hasCodeBlockCopyButton: () => true,
          findLockoutAlertSignals: () => [],
          inspectTurnError: () => null,
        } as never,
        actions: {
          setPromptText: vi.fn(async () => true),
          submitPrompt: vi.fn(async () => true),
          waitForStreamComplete: vi.fn(async ({ signal }: { signal?: AbortSignal } = {}) => {
            attemptCount++;
            if (attemptCount === 1) {
              // First attempt hits daily quota on gemini-4-neon while waiting
              return await new Promise<{ completed: boolean; turnEl: Element | null; text: string }>(
                (resolve) => {
                  const onAbort = () => resolve({ completed: false, turnEl: null, text: '' });
                  signal?.addEventListener('abort', onAbort, { once: true });
                  setTimeout(() => {
                    bus.emit('quota:limit-hit', {
                      modelId: 'gemini-4-neon',
                      kind: 'daily',
                      message:
                        'Quota exceeded: you have reached the daily limit of requests for this model (resets in 16 hours, 56 minutes).',
                      resetText: '16h 56m',
                      source: 'dom',
                      chatId: 'chat-limit-1',
                      ts: Date.now(),
                    });
                  }, 15);
                }
              );
            }
            // Second attempt on fallback model succeeds
            bus.emit('net:rpc-complete', {
              kind: 'generate',
              url: 'https://clients6.google.com/v1/GenerateContent',
              reqBodyText: '',
              status: 200,
              resText: 'mock',
              preDomTokens: null,
              preModel: currentModel,
              chatId: 'chat-limit-1',
              chatTitle: 'Limit Recovery Chat',
              transport: 'fetch',
            });
            return { completed: true, turnEl: null, text: brief };
          }),
          getLastResponseMarkdown: vi.fn(() => brief),
          getModelTurns: vi.fn(() => []),
          navigateToNewChat: navigateSpy,
          listAvailableModels: listAvailableModelsSpy,
          switchModel: switchModelSpy,
          dismissQuotaModal: dismissQuotaModalSpy,
          rerunLastTurn: rerunLastTurnSpy,
        } as never,
      },
    });

    manager.register(handoffPlugin);

    const startHandoff = async () => {
      if (opts.initialAutoSend !== undefined) {
        const scoped = storage.createScoped<HandoffWorkflowSettings>(
          'handoff-workflow',
          DEFAULT_HANDOFF_SETTINGS
        );
        await scoped.setSettings({ autoSend: opts.initialAutoSend });
      }
      await registeredQuickActions.find((a) => a.label === 'Continue in New Chat')!.onClick();
      await vi.advanceTimersByTimeAsync(0);
      const dialog = Array.from(mountedDialogs.values())[0];
      const submitBtn = Array.from(dialog.querySelectorAll('button')).find(
        (b) => b.textContent === 'Continue in New Chat'
      );
      submitBtn!.click();
      await vi.advanceTimersByTimeAsync(50);
    };

    return {
      storage,
      bus,
      ui,
      manager,
      mountedPanels,
      dismissQuotaModalSpy,
      switchModelSpy,
      rerunLastTurnSpy,
      navigateSpy,
      listAvailableModelsSpy,
      startHandoff,
    };
  }

  it('transitions to limit-hit (NOT Extraction failed), lets user pick fallback model and Switch & Retry to complete cleanly', async () => {
    vi.useFakeTimers();
    const h = createRecoveryHarness({ initialAutoSend: false });
    await h.manager.boot();

    try {
      await h.startHandoff();

      const panel = h.mountedPanels.get('handoff-workflow:progress');
      expect(panel).toBeDefined();
      expect(panel!.textContent).toContain('Daily limit hit on gemini-4-neon');
      expect(panel!.textContent).toContain('Resets in 16h 56m');
      expect(panel!.textContent).not.toContain('Extraction failed');
      expect(h.navigateSpy).not.toHaveBeenCalled();

      // Fallback dropdown excludes locked gemini-4-neon and offers gemini-helium + gemini-2.5-pro
      const select = panel!.querySelector(
        'select.aispp-handoff-fallback-select'
      ) as HTMLSelectElement;
      expect(select).not.toBeNull();
      const optionValues = Array.from(select.options).map((o) => o.value);
      expect(optionValues).not.toContain('gemini-4-neon');
      expect(optionValues).toEqual(['gemini-helium', 'gemini-2.5-pro']);

      // Choose gemini-helium and click Switch & Retry
      select.value = 'gemini-helium';
      const switchBtn = Array.from(panel!.querySelectorAll('button')).find(
        (b) => b.textContent === 'Switch & Retry'
      ) as HTMLButtonElement;
      expect(switchBtn).toBeDefined();
      switchBtn.click();

      await vi.advanceTimersByTimeAsync(50);

      expect(h.dismissQuotaModalSpy).toHaveBeenCalledTimes(1);
      expect(h.switchModelSpy).toHaveBeenCalledWith(
        'gemini-helium',
        expect.objectContaining({ signal: expect.any(AbortSignal) })
      );
      expect(h.rerunLastTurnSpy).toHaveBeenCalledTimes(1);

      // Should now be waiting for chat save (Step 4) after successful extraction on fallback model
      expect(panel!.textContent).toContain('Waiting for chat to save…');

      // Complete save wait -> navigates to new chat with pendingHandoff stored
      h.bus.emit('net:rpc-complete', {
        kind: 'update_prompt',
        url: 'https://clients6.google.com/v1/UpdatePrompt',
        reqBodyText: '',
        status: 200,
        resText: '{}',
        preDomTokens: null,
        preModel: 'gemini-helium',
        chatId: 'chat-limit-1',
        chatTitle: 'Limit Recovery Chat',
        transport: 'fetch',
      });
      await vi.advanceTimersByTimeAsync(SAVE_SETTLE_MS + 50);

      expect(h.navigateSpy).toHaveBeenCalledTimes(1);
      const scoped = h.storage.createScoped<HandoffWorkflowSettings>(
        'handoff-workflow',
        DEFAULT_HANDOFF_SETTINGS
      );
      const pending = await scoped.getData<PendingHandoff | null>(PENDING_HANDOFF_KEY, null);
      expect(pending).not.toBeNull();
      expect(pending?.autoSend).toBe(false);
    } finally {
      await h.manager.disposeAll();
      vi.useRealTimers();
    }
  });

  it('toggles Auto-send in new chat live mid-run during steps 1-4, updates pendingHandoff.autoSend, and persists setting', async () => {
    vi.useFakeTimers();
    const h = createRecoveryHarness({ initialAutoSend: false });
    await h.manager.boot();

    try {
      await h.startHandoff();
      const panel = h.mountedPanels.get('handoff-workflow:progress')!;

      const liveToggle = panel.querySelector(
        '#aispp-handoff-live-autosend'
      ) as HTMLInputElement;
      const liveStatus = panel.querySelector(
        '.aispp-handoff-live-toggle-status'
      ) as HTMLSpanElement;

      expect(liveToggle).not.toBeNull();
      expect(liveToggle.checked).toBe(false);
      expect(liveStatus.textContent).toBe('Will paste for review');

      // Flip live toggle ON mid-run (during limit-hit / before Step 5)
      liveToggle.checked = true;
      liveToggle.dispatchEvent(new Event('change'));
      await vi.advanceTimersByTimeAsync(20);

      expect(liveStatus.textContent).toBe('Will auto-send');

      // Persisted immediately as the new default preference
      const scoped = h.storage.createScoped<HandoffWorkflowSettings>(
        'handoff-workflow',
        DEFAULT_HANDOFF_SETTINGS
      );
      expect((await scoped.getSettings()).autoSend).toBe(true);

      // Resume via Switch & Retry and complete through Step 5
      const switchBtn = Array.from(panel.querySelectorAll('button')).find(
        (b) => b.textContent === 'Switch & Retry'
      ) as HTMLButtonElement;
      switchBtn.click();
      await vi.advanceTimersByTimeAsync(50);

      // Live toggle is still visible during Step 4 (Save Wait)
      const toggleRow = panel.querySelector('.aispp-handoff-live-toggle') as HTMLDivElement;
      expect(toggleRow.hidden).toBe(false);

      // Skip save wait via Navigate Now -> Step 5 writes pendingHandoff with autoSend: true
      const navNowBtn = Array.from(panel.querySelectorAll('button')).find(
        (b) => b.textContent === 'Navigate Now'
      ) as HTMLButtonElement;
      navNowBtn.click();
      await vi.advanceTimersByTimeAsync(50);

      const pending = await scoped.getData<PendingHandoff | null>(PENDING_HANDOFF_KEY, null);
      expect(pending).not.toBeNull();
      expect(pending?.autoSend).toBe(true);
    } finally {
      await h.manager.disposeAll();
      vi.useRealTimers();
    }
  });
});

describe('handoff-workflow optional rename current chat on handoff', () => {
  function createRenameHarness(opts: {
    renameCurrentChat?: boolean;
    renamePrefix?: string;
    briefText?: string;
    renameResult?:
      | { status: 'renamed'; previousTitle: string; newTitle: string }
      | { status: 'skipped'; reason: 'no-title-button' | 'already-prefixed' | 'empty-title' }
      | { status: 'failed'; reason: 'save-disabled' | 'dialog-timeout' };
    emitLimitHit?: boolean;
    backend?: StorageBackend;
  }) {
    const backend = opts.backend ?? createMemoryBackend();
    const storage = new StorageManager(backend);
    const bus = new EventBus();
    const mountedPanels = new Map<string, HTMLElement>();
    const mountedDialogs = new Map<string, HTMLDialogElement>();
    const registeredQuickActions: Array<{
      id: string;
      label: string;
      onClick: () => void | Promise<void>;
    }> = [];
    const brief = opts.briefText ?? 'R'.repeat(MIN_HANDOFF_LENGTH + 40);
    const toastSpy = vi.fn();
    const navigateSpy = vi.fn(async () => true);
    const renameSpy = vi.fn(async (prefix: string) => {
      return (
        opts.renameResult ?? {
          status: 'renamed' as const,
          previousTitle: 'Example Project Chat',
          newTitle: `${prefix}Example Project Chat`,
        }
      );
    });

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
      setPillBadge: vi.fn(),
      mountDialog: vi.fn((id, el) => {
        Object.assign(el, {
          showModal: () => el.setAttribute('open', ''),
          close: () => el.removeAttribute('open'),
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

    const manager = new PluginManager({
      bus,
      bridge: { setFlag: vi.fn(), setFlags: vi.fn(), requestStats: vi.fn() },
      storage,
      ui,
      adapter: {
        selectors: {
          getCurrentChatTitle: () => 'Example Project Chat',
          getCurrentChatId: () => 'chat-example-1',
          isNewChatPath: () => false,
          readModelForMeter: () => 'gemini-4-neon',
          extractMarkdownFromRpcPayload: () => brief,
          hasCodeBlockCopyButton: () => true,
          findLockoutAlertSignals: () => [],
          inspectTurnError: () => null,
        } as never,
        actions: {
          setPromptText: vi.fn(async () => true),
          submitPrompt: vi.fn(async () => true),
          waitForStreamComplete: vi.fn(async ({ signal }: { signal?: AbortSignal } = {}) => {
            if (opts.emitLimitHit) {
              return await new Promise<{ completed: boolean; turnEl: Element | null; text: string }>(
                (resolve) => {
                  signal?.addEventListener(
                    'abort',
                    () => resolve({ completed: false, turnEl: null, text: '' }),
                    { once: true }
                  );
                  setTimeout(() => {
                    bus.emit('quota:limit-hit', {
                      modelId: 'gemini-4-neon',
                      kind: 'daily',
                      message: 'Daily limit reached.',
                      source: 'dom',
                      chatId: 'chat-example-1',
                      ts: Date.now(),
                    });
                  }, 15);
                }
              );
            }
            bus.emit('net:rpc-complete', {
              kind: 'generate',
              url: 'https://clients6.google.com/v1/GenerateContent',
              reqBodyText: '',
              status: 200,
              resText: 'mock',
              preDomTokens: null,
              preModel: 'gemini-4-neon',
              chatId: 'chat-example-1',
              chatTitle: 'Example Project Chat',
              transport: 'fetch',
            });
            return { completed: true, turnEl: null, text: brief };
          }),
          getLastResponseMarkdown: vi.fn(() => brief),
          getModelTurns: vi.fn(() => []),
          navigateToNewChat: navigateSpy,
          renameCurrentChat: renameSpy,
          listAvailableModels: vi.fn(async () => [{ id: 'gemini-helium', label: 'Gemini Helium' }]),
        } as never,
      },
    });

    manager.register(handoffPlugin);

    const openModal = async () => {
      await registeredQuickActions.find((a) => a.label === 'Continue in New Chat')!.onClick();
      await vi.advanceTimersByTimeAsync(0);
      return Array.from(mountedDialogs.values())[0];
    };

    const seedSettings = async () => {
      const scoped = storage.createScoped<HandoffWorkflowSettings>(
        'handoff-workflow',
        DEFAULT_HANDOFF_SETTINGS
      );
      const partial: Partial<HandoffWorkflowSettings> = {};
      if (opts.renameCurrentChat !== undefined) partial.renameCurrentChat = opts.renameCurrentChat;
      if (opts.renamePrefix !== undefined) partial.renamePrefix = opts.renamePrefix;
      if (Object.keys(partial).length > 0) {
        await scoped.setSettings(partial);
      }
      return scoped;
    };

    const emitUpdatePrompt = () => {
      bus.emit('net:rpc-complete', {
        kind: 'update_prompt',
        url: 'https://clients6.google.com/v1/UpdatePrompt',
        reqBodyText: '',
        status: 200,
        resText: '{}',
        preDomTokens: null,
        preModel: null,
        chatId: 'chat-example-1',
        chatTitle: 'Example Project Chat',
        transport: 'fetch',
      });
    };

    return {
      backend,
      storage,
      bus,
      manager,
      mountedPanels,
      toastSpy,
      navigateSpy,
      renameSpy,
      openModal,
      seedSettings,
      emitUpdatePrompt,
    };
  }

  it('defaults renameCurrentChat to false and renamePrefix to "[TRANSFERRED] "', () => {
    expect(DEFAULT_HANDOFF_SETTINGS.renameCurrentChat).toBe(false);
    expect(DEFAULT_HANDOFF_SETTINGS.renamePrefix).toBe('[TRANSFERRED] ');
    expect(DEFAULT_RENAME_PREFIX).toBe('[TRANSFERRED] ');
    expect(resolveEffectiveRenamePrefix('')).toEqual({
      prefix: '[TRANSFERRED] ',
      usedFallback: true,
    });
    expect(resolveEffectiveRenamePrefix('[MOVED]   ')).toEqual({
      prefix: '[MOVED] ',
      usedFallback: false,
    });
  });

  it('does NOT call renameCurrentChat when disabled (default OFF)', async () => {
    vi.useFakeTimers();
    const h = createRenameHarness({});
    await h.manager.boot();

    try {
      const dialog = await h.openModal();
      const submitBtn = Array.from(dialog.querySelectorAll('button')).find(
        (b) => b.textContent === 'Continue in New Chat'
      )!;
      submitBtn.click();
      await vi.advanceTimersByTimeAsync(10);

      h.emitUpdatePrompt();
      await vi.advanceTimersByTimeAsync(SAVE_SETTLE_MS + 50);

      expect(h.renameSpy).not.toHaveBeenCalled();
      expect(h.navigateSpy).toHaveBeenCalledTimes(1);
    } finally {
      await h.manager.disposeAll();
      vi.useRealTimers();
    }
  });

  it('calls renameCurrentChat after handoff save wait when enabled and waits for rename UpdatePrompt', async () => {
    vi.useFakeTimers();
    const h = createRenameHarness({
      renameCurrentChat: true,
      renamePrefix: '[MOVED] ',
    });
    await h.manager.boot();

    try {
      await h.seedSettings();
      const dialog = await h.openModal();
      const submitBtn = Array.from(dialog.querySelectorAll('button')).find(
        (b) => b.textContent === 'Continue in New Chat'
      )!;
      submitBtn.click();
      await vi.advanceTimersByTimeAsync(10);

      // Step 4: handoff turn save completes
      h.emitUpdatePrompt();
      await vi.advanceTimersByTimeAsync(SAVE_SETTLE_MS + 20);

      expect(h.renameSpy).toHaveBeenCalledWith('[MOVED] ', expect.any(AbortSignal));
      expect(h.navigateSpy).not.toHaveBeenCalled();

      const panel = h.mountedPanels.get('handoff-workflow:progress');
      expect(panel?.textContent).toContain('Renaming current chat…');

      // Rename's own UpdatePrompt settles -> navigates
      h.emitUpdatePrompt();
      await vi.advanceTimersByTimeAsync(SAVE_SETTLE_MS - 50);
      expect(h.navigateSpy).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(100);
      expect(h.navigateSpy).toHaveBeenCalledTimes(1);
    } finally {
      await h.manager.disposeAll();
      vi.useRealTimers();
    }
  });

  it('does NOT rename on failed extraction or limit-hit run', async () => {
    vi.useFakeTimers();

    // Case 1: failed extraction
    const h1 = createRenameHarness({
      renameCurrentChat: true,
      briefText: '4:19 PM-42.2s',
    });
    await h1.manager.boot();
    try {
      await h1.seedSettings();
      const dialog = await h1.openModal();
      const submitBtn = Array.from(dialog.querySelectorAll('button')).find(
        (b) => b.textContent === 'Continue in New Chat'
      )!;
      submitBtn.click();
      await vi.advanceTimersByTimeAsync(900);
      expect(h1.renameSpy).not.toHaveBeenCalled();
      expect(h1.navigateSpy).not.toHaveBeenCalled();
    } finally {
      await h1.manager.disposeAll();
    }

    // Case 2: quota limit hit
    const h2 = createRenameHarness({
      renameCurrentChat: true,
      emitLimitHit: true,
    });
    await h2.manager.boot();
    try {
      await h2.seedSettings();
      const dialog = await h2.openModal();
      const submitBtn = Array.from(dialog.querySelectorAll('button')).find(
        (b) => b.textContent === 'Continue in New Chat'
      )!;
      submitBtn.click();
      await vi.advanceTimersByTimeAsync(50);
      expect(h2.renameSpy).not.toHaveBeenCalled();
      expect(h2.navigateSpy).not.toHaveBeenCalled();
    } finally {
      await h2.manager.disposeAll();
      vi.useRealTimers();
    }
  });

  it('continues handoff gracefully when rename fails or skips', async () => {
    vi.useFakeTimers();
    const h = createRenameHarness({
      renameCurrentChat: true,
      renameResult: { status: 'failed', reason: 'save-disabled' },
    });
    await h.manager.boot();

    try {
      const scoped = await h.seedSettings();
      const dialog = await h.openModal();
      const submitBtn = Array.from(dialog.querySelectorAll('button')).find(
        (b) => b.textContent === 'Continue in New Chat'
      )!;
      submitBtn.click();
      await vi.advanceTimersByTimeAsync(10);

      h.emitUpdatePrompt();
      await vi.advanceTimersByTimeAsync(SAVE_SETTLE_MS + 50);

      expect(h.renameSpy).toHaveBeenCalledTimes(1);
      expect(h.navigateSpy).toHaveBeenCalledTimes(1);
      expect(h.toastSpy).toHaveBeenCalledWith(
        'Could not rename current chat — continuing handoff',
        expect.objectContaining({ level: 'warn' })
      );
      expect(await scoped.getData(PENDING_HANDOFF_KEY, null)).not.toBeNull();
    } finally {
      await h.manager.disposeAll();
      vi.useRealTimers();
    }
  });

  it('persists modal toggle and custom prefix across reloads and falls back when cleared blank', async () => {
    vi.useFakeTimers();
    const backend = createMemoryBackend();

    const s1 = createRenameHarness({ backend });
    await s1.manager.boot();
    try {
      const dialog = await s1.openModal();
      const toggle = dialog.querySelector('#aispp-handoff-rename-current') as HTMLInputElement;
      const detail = dialog.querySelector('.aispp-handoff-rename-detail') as HTMLDivElement;
      const prefixInput = dialog.querySelector('#aispp-handoff-rename-prefix') as HTMLInputElement;
      const preview = dialog.querySelector('.aispp-handoff-rename-preview') as HTMLDivElement;

      expect(toggle.checked).toBe(false);
      expect(detail.hidden).toBe(true);
      expect(prefixInput.value).toBe('[TRANSFERRED] ');
      expect(preview.textContent).toBe('Preview: [TRANSFERRED] Current Chat');

      // Toggle ON shows inline prefix input
      toggle.checked = true;
      toggle.dispatchEvent(new Event('change'));
      expect(detail.hidden).toBe(false);

      // Edit prefix updates preview and persists on change
      prefixInput.value = '[MOVED] ';
      prefixInput.dispatchEvent(new Event('input'));
      expect(preview.textContent).toBe('Preview: [MOVED] Current Chat');
      prefixInput.dispatchEvent(new Event('change'));
      await vi.advanceTimersByTimeAsync(20);

      const scoped = s1.storage.createScoped<HandoffWorkflowSettings>(
        'handoff-workflow',
        DEFAULT_HANDOFF_SETTINGS
      );
      expect(await scoped.getSettings()).toMatchObject({
        renameCurrentChat: true,
        renamePrefix: '[MOVED] ',
      });

      // Clearing blank warns while typing, falls back cleanly on blur
      prefixInput.value = '   ';
      prefixInput.dispatchEvent(new Event('input'));
      expect(preview.textContent).toContain('Blank prefix');
      prefixInput.dispatchEvent(new Event('blur'));
      await vi.advanceTimersByTimeAsync(20);
      expect(prefixInput.value).toBe('[TRANSFERRED] ');
      expect((await scoped.getSettings()).renamePrefix).toBe('[TRANSFERRED] ');

      // Set custom prefix again to verify reload persistence
      prefixInput.value = '[DONE] ';
      prefixInput.dispatchEvent(new Event('change'));
      await vi.advanceTimersByTimeAsync(20);
    } finally {
      await s1.manager.disposeAll();
    }

    const s2 = createRenameHarness({ backend });
    await s2.manager.boot();
    try {
      const dialog = await s2.openModal();
      const toggle = dialog.querySelector('#aispp-handoff-rename-current') as HTMLInputElement;
      const detail = dialog.querySelector('.aispp-handoff-rename-detail') as HTMLDivElement;
      const prefixInput = dialog.querySelector('#aispp-handoff-rename-prefix') as HTMLInputElement;
      const preview = dialog.querySelector('.aispp-handoff-rename-preview') as HTMLDivElement;

      expect(toggle.checked).toBe(true);
      expect(detail.hidden).toBe(false);
      expect(prefixInput.value).toBe('[DONE] ');
      expect(preview.textContent).toBe('Preview: [DONE] Current Chat');
    } finally {
      await s2.manager.disposeAll();
      vi.useRealTimers();
    }
  });

  it('respects Navigate Now skip during Step 4 and still navigates without waiting for rename', async () => {
    vi.useFakeTimers();
    const h = createRenameHarness({ renameCurrentChat: true });
    await h.manager.boot();

    try {
      await h.seedSettings();
      const dialog = await h.openModal();
      const submitBtn = Array.from(dialog.querySelectorAll('button')).find(
        (b) => b.textContent === 'Continue in New Chat'
      )!;
      submitBtn.click();
      await vi.advanceTimersByTimeAsync(10);

      const panel = h.mountedPanels.get('handoff-workflow:progress')!;
      const navNowBtn = Array.from(panel.querySelectorAll('button')).find(
        (b) => b.textContent === 'Navigate Now'
      ) as HTMLButtonElement;
      navNowBtn.click();
      await vi.advanceTimersByTimeAsync(RENAME_SAVE_WAIT_TIMEOUT_MS + 50);

      expect(h.renameSpy).not.toHaveBeenCalled();
      expect(h.navigateSpy).toHaveBeenCalledTimes(1);
    } finally {
      await h.manager.disposeAll();
      vi.useRealTimers();
    }
  });
});

describe('handoff-workflow multi-signal stream completion, extraction & injection integrity', () => {
  function mountRunButton(generating: boolean): HTMLButtonElement {
    const runWrap = document.createElement('ms-run-button');
    const btn = document.createElement('button');
    btn.className = generating ? 'run-button stoppable' : 'run-button';
    btn.setAttribute('aria-label', generating ? 'Stop' : 'Run');
    btn.textContent = generating ? 'Stop' : 'Run';
    // Ensure jsdom visibility checks see non-zero dimensions
    btn.getBoundingClientRect = () =>
      ({ width: 80, height: 36, top: 0, left: 0, right: 80, bottom: 36, x: 0, y: 0, toJSON: () => {} }) as DOMRect;
    runWrap.appendChild(btn);
    document.body.appendChild(runWrap);
    return btn;
  }

  function setRunButtonState(btn: HTMLButtonElement, generating: boolean): void {
    btn.className = generating ? 'run-button stoppable' : 'run-button';
    btn.setAttribute('aria-label', generating ? 'Stop' : 'Run');
    btn.textContent = generating ? 'Stop' : 'Run';
  }

  function appendCompletedFooter(turn: HTMLElement): HTMLElement {
    const footer = document.createElement('div');
    footer.className = 'model-turn-footer';
    const thumbUp = document.createElement('button');
    thumbUp.setAttribute('aria-label', 'Good response');
    thumbUp.textContent = 'thumb_up';
    const thumbDown = document.createElement('button');
    thumbDown.setAttribute('aria-label', 'Bad response');
    thumbDown.textContent = 'thumb_down';
    const moreBtn = document.createElement('button');
    moreBtn.setAttribute('aria-label', 'More options');
    moreBtn.textContent = 'more_vert';
    footer.append(thumbUp, thumbDown, moreBtn);
    turn.appendChild(footer);
    return footer;
  }

  function buildFullSixSectionBrief(): string {
    return [
      '## 1. Overall Scope & Topics Covered',
      'Migrated configuration rules and verified multi-stage pipeline behavior across all modules.',
      '',
      '## 2. Complete Context & Chronological/Topical Memory',
      'We started with schema validation, then refined the ruleset matcher and verified edge cases.',
      '',
      '## 3. Working Style & User Preferences (CRITICAL)',
      '- Prefer direct, minimal patches with full regression coverage.',
      '- Keep DOM selectors isolated inside the adapter boundary.',
      '',
      '## 4. Open Threads, Parked Ideas & Known Gotchas',
      '- Watch for transient network retries on large payloads.',
      '',
      '## 5. Where We Left Off Right Now',
      'All six sections are complete and ready to resume in the new chat.',
      '',
      '## 6. Verbatim Reference Details',
      '```bash',
      'npm run typecheck && npm run test && npm run build',
      '```',
      '',
      HANDOFF_CLOSING_LINE,
    ].join('\n');
  }

  it('does NOT resolve on brief isGenerating() flicker, growing mid-stream text, thought-only turns, or missing footer; resolves cleanly once footer mounts and text holds stable', async () => {
    vi.useFakeTimers();
    document.body.textContent = '';

    try {
      // Pre-existing model turn before handoff prompt is submitted
      const oldTurn = document.createElement('ms-chat-turn');
      oldTurn.setAttribute('data-turn-role', 'Model');
      const oldP = document.createElement('p');
      oldP.textContent = 'Earlier conversation answer.';
      oldTurn.appendChild(oldP);
      appendCompletedFooter(oldTurn);
      document.body.appendChild(oldTurn);

      const runBtn = mountRunButton(true);

      let resolved = false;
      const waitPromise = waitForStreamComplete({
        timeoutMs: 30_000,
        settleMs: STREAM_SETTLE_MS,
        footerFallbackMs: STREAM_FOOTER_FALLBACK_MS,
        pollIntervalMs: 100,
        initialTurnCount: 1,
        initialLastTurnEl: oldTurn,
      }).then((res) => {
        resolved = true;
        return res;
      });

      // 1. Only old turn exists while isGenerating flickers false for 2000ms -> MUST NOT resolve
      setRunButtonState(runBtn, false);
      await vi.advanceTimersByTimeAsync(2000);
      expect(resolved).toBe(false);

      // 2. New turn appears with ONLY ms-thought-chunk thinking text -> MUST NOT resolve
      const newTurn = document.createElement('ms-chat-turn');
      newTurn.setAttribute('data-turn-role', 'Model');
      const thought = document.createElement('ms-thought-chunk');
      thought.textContent = 'Planning all six sections of the brief...';
      newTurn.appendChild(thought);
      // Empty footer placeholder rendered during streaming must NOT count as completed footer
      const emptyFooter = document.createElement('div');
      emptyFooter.className = 'model-turn-footer';
      newTurn.appendChild(emptyFooter);
      document.body.appendChild(newTurn);

      expect(hasCompletedModelTurnFooter(newTurn)).toBe(false);
      await vi.advanceTimersByTimeAsync(2000);
      expect(resolved).toBe(false);

      // 3. Partial mid-word reply starts streaming inside ms-code-block (with a code-block copy button)
      setRunButtonState(runBtn, true);
      const codeBlock = document.createElement('ms-code-block');
      const codeHeader = document.createElement('div');
      codeHeader.className = 'code-block-header';
      const codeCopyBtn = document.createElement('button');
      codeCopyBtn.setAttribute('aria-label', 'Copy code');
      codeCopyBtn.textContent = 'content_copy';
      codeHeader.appendChild(codeCopyBtn);
      const pre = document.createElement('pre');
      const code = document.createElement('code');
      code.textContent = '## 1. Overall Scope & Topics Covered\nRefining ruleset ma';
      pre.appendChild(code);
      codeBlock.append(codeHeader, pre);
      newTurn.insertBefore(codeBlock, emptyFooter);

      // Code block's own copy button must NEVER satisfy completed turn footer check
      expect(hasCompletedModelTurnFooter(newTurn)).toBe(false);

      // 4. Brief isGenerating() flicker false for 900ms while text is partial -> MUST NOT resolve
      setRunButtonState(runBtn, false);
      await vi.advanceTimersByTimeAsync(900);
      expect(resolved).toBe(false);

      // 5. Text keeps growing every 800ms even while isGenerating() stays false -> resets stability timer every time!
      for (let i = 0; i < 4; i++) {
        code.textContent += ` chunk-${i}`;
        await vi.advanceTimersByTimeAsync(800);
        expect(resolved).toBe(false);
      }

      // 6. Full 6-section brief arrives, isGenerating() is false, footer STILL not mounted yet
      const fullBrief = buildFullSixSectionBrief();
      code.textContent = fullBrief;
      await vi.advanceTimersByTimeAsync(STREAM_SETTLE_MS + 300);
      // Without footer, 1800ms is below the 5000ms footer fallback -> MUST NOT resolve yet
      expect(resolved).toBe(false);

      // 7. Even 1 char growth right before footer mounts resets the 1500ms stability hold
      code.textContent = fullBrief.slice(0, -1);
      await vi.advanceTimersByTimeAsync(100);
      code.textContent = fullBrief;
      emptyFooter.remove();
      appendCompletedFooter(newTurn);
      expect(hasCompletedModelTurnFooter(newTurn)).toBe(true);

      // Must hold for the full 1500ms after the last text change
      await vi.advanceTimersByTimeAsync(STREAM_SETTLE_MS - 300);
      expect(resolved).toBe(false);

      await vi.advanceTimersByTimeAsync(500);
      expect(resolved).toBe(true);

      const res = await waitPromise;
      expect(res.completed).toBe(true);
      expect(res.turnEl).toBe(newTurn);
      expect(res.text).toBe(fullBrief);
      expect(res.text).toContain(HANDOFF_CLOSING_LINE);
    } finally {
      vi.useRealTimers();
    }
  });

  it('uses the 5000ms fallback when footer DOM is absent and text remains 100% stable', async () => {
    vi.useFakeTimers();
    document.body.textContent = '';

    try {
      mountRunButton(false);
      let resolved = false;
      const waitPromise = waitForStreamComplete({
        timeoutMs: 20_000,
        settleMs: STREAM_SETTLE_MS,
        footerFallbackMs: STREAM_FOOTER_FALLBACK_MS,
        pollIntervalMs: 100,
        initialTurnCount: 0,
        initialLastTurnEl: null,
      }).then((res) => {
        resolved = true;
        return res;
      });

      const fullBrief = buildFullSixSectionBrief();
      const newTurn = document.createElement('ms-chat-turn');
      newTurn.setAttribute('data-turn-role', 'Model');
      const pre = document.createElement('pre');
      const code = document.createElement('code');
      code.textContent = fullBrief;
      pre.appendChild(code);
      newTurn.appendChild(pre);
      document.body.appendChild(newTurn);

      // Not resolved at 1500ms or 4600ms without footer
      await vi.advanceTimersByTimeAsync(STREAM_FOOTER_FALLBACK_MS - 400);
      expect(resolved).toBe(false);

      // Resolves once continuous idle + unchanged text crosses 5000ms fallback
      await vi.advanceTimersByTimeAsync(600);
      expect(resolved).toBe(true);
      const res = await waitPromise;
      expect(res.completed).toBe(true);
      expect(res.text).toBe(fullBrief);
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores early UpdatePrompt during active streaming and extracts the full 6-section brief only after completion', async () => {
    vi.useFakeTimers();
    document.body.textContent = '';

    const storage = new StorageManager(createMemoryBackend());
    const bus = new EventBus();
    const mountedPanels = new Map<string, HTMLElement>();
    const mountedDialogs = new Map<string, HTMLDialogElement>();
    const registeredQuickActions: Array<{
      id: string;
      label: string;
      onClick: () => void | Promise<void>;
    }> = [];
    const navigateSpy = vi.fn(async () => true);

    const runBtn = mountRunButton(false);

    const ui: ShadowUiHost = {
      toast: vi.fn(),
      mountFloatingPanel: vi.fn((id, el) => mountedPanels.set(id, el)),
      unmountFloatingPanel: vi.fn((id) => mountedPanels.delete(id)),
      registerToolbarButton: vi.fn(),
      unregisterToolbarButton: vi.fn(),
      registerQuickAction: vi.fn((def) => registeredQuickActions.push(def)),
      unregisterQuickAction: vi.fn(),
      setPillBadge: vi.fn(),
      mountDialog: vi.fn((id, el) => {
        Object.assign(el, {
          showModal: () => el.setAttribute('open', ''),
          close: () => el.removeAttribute('open'),
        });
        mountedDialogs.set(id, el);
      }),
      unmountDialog: vi.fn((id) => mountedDialogs.delete(id)),
      addStyleSheet: vi.fn(),
      removeStyleSheet: vi.fn(),
      openSettingsDrawer: vi.fn(),
      closeSettingsDrawer: vi.fn(),
      resetLauncherPosition: vi.fn(async () => {}),
      isOwnNode: () => false,
    };

    const manager = new PluginManager({
      bus,
      bridge: { setFlag: vi.fn(), setFlags: vi.fn(), requestStats: vi.fn() },
      storage,
      ui,
      adapter: {
        selectors: {
          ...aistudioAdapter.selectors,
          getCurrentChatTitle: () => 'Long Context Chat',
          getCurrentChatId: () => 'chat-long-1',
          isNewChatPath: () => false,
          readModelForMeter: () => 'gemini-4-neon',
          findLockoutAlertSignals: () => [],
        },
        actions: {
          ...aistudioAdapter.actions,
          setPromptText: vi.fn(async () => true),
          submitPrompt: vi.fn(async () => {
            setRunButtonState(runBtn, true);
            return true;
          }),
          navigateToNewChat: navigateSpy,
        },
      },
    });

    manager.register(handoffPlugin);
    await manager.boot();

    try {
      await registeredQuickActions.find((a) => a.label === 'Continue in New Chat')!.onClick();
      await vi.advanceTimersByTimeAsync(0);
      const dialog = Array.from(mountedDialogs.values())[0];
      const submitBtn = Array.from(dialog.querySelectorAll('button')).find(
        (b) => b.textContent === 'Continue in New Chat'
      )!;
      submitBtn.click();
      await vi.advanceTimersByTimeAsync(100);

      // Early UpdatePrompt autosave fires right after user prompt submit during active streaming
      bus.emit('net:rpc-complete', {
        kind: 'update_prompt',
        url: 'https://clients6.google.com/v1/UpdatePrompt',
        reqBodyText: '',
        status: 200,
        resText: '{}',
        preDomTokens: null,
        preModel: 'gemini-4-neon',
        chatId: 'chat-long-1',
        chatTitle: 'Long Context Chat',
        transport: 'fetch',
      });

      // Stream partial truncated text ("ruleset ma") while still generating
      const newTurn = document.createElement('ms-chat-turn');
      newTurn.setAttribute('data-turn-role', 'Model');
      const codeBlock = document.createElement('ms-code-block');
      const pre = document.createElement('pre');
      const code = document.createElement('code');
      code.textContent = '## 1. Overall Scope & Topics Covered\nPartial stream cutting off at ruleset ma';
      pre.appendChild(code);
      codeBlock.appendChild(pre);
      newTurn.appendChild(codeBlock);
      document.body.appendChild(newTurn);

      // Even if another early UpdatePrompt fires mid-stream, workflow MUST stay in Step 2
      await vi.advanceTimersByTimeAsync(1000);
      bus.emit('net:rpc-complete', {
        kind: 'update_prompt',
        url: 'https://clients6.google.com/v1/UpdatePrompt',
        reqBodyText: '',
        status: 200,
        resText: '{}',
        preDomTokens: null,
        preModel: 'gemini-4-neon',
        chatId: 'chat-long-1',
        chatTitle: 'Long Context Chat',
        transport: 'fetch',
      });
      await vi.advanceTimersByTimeAsync(1000);
      expect(navigateSpy).not.toHaveBeenCalled();

      const scoped = storage.createScoped<HandoffWorkflowSettings>(
        'handoff-workflow',
        DEFAULT_HANDOFF_SETTINGS
      );
      expect(await scoped.getData(PENDING_HANDOFF_KEY, null)).toBeNull();

      // Now full 6-section brief completes, Stop -> Run, and bottom action footer mounts
      const fullBrief = buildFullSixSectionBrief();
      code.textContent = fullBrief;
      setRunButtonState(runBtn, false);
      appendCompletedFooter(newTurn);

      // Wait through 1500ms stability hold + 600ms RPC grace + 400ms final re-check
      await vi.advanceTimersByTimeAsync(STREAM_SETTLE_MS + 600 + POST_EXTRACT_VERIFY_MS + 500);

      // Must STILL wait in Step 4 for a post-generation UpdatePrompt (early UpdatePrompts were ignored!)
      const panel = mountedPanels.get('handoff-workflow:progress');
      expect(panel?.textContent).toContain('Waiting for chat to save…');
      expect(navigateSpy).not.toHaveBeenCalled();

      // Post-generation UpdatePrompt completes -> settles -> navigates with FULL brief
      bus.emit('net:rpc-complete', {
        kind: 'update_prompt',
        url: 'https://clients6.google.com/v1/UpdatePrompt',
        reqBodyText: '',
        status: 200,
        resText: '{}',
        preDomTokens: null,
        preModel: 'gemini-4-neon',
        chatId: 'chat-long-1',
        chatTitle: 'Long Context Chat',
        transport: 'fetch',
      });
      await vi.advanceTimersByTimeAsync(SAVE_SETTLE_MS + 100);

      expect(navigateSpy).toHaveBeenCalledTimes(1);
      const pending = await scoped.getData<PendingHandoff | null>(PENDING_HANDOFF_KEY, null);
      expect(pending).not.toBeNull();
      expect(pending?.text).toBe(fullBrief);
      expect(pending?.text).toContain('## 6. Verbatim Reference Details');
      expect(pending?.text).toContain(HANDOFF_CLOSING_LINE);
    } finally {
      await manager.disposeAll();
      vi.useRealTimers();
    }
  });

  it('re-waits and re-extracts when post-extraction 400ms check detects mid-stream text growth', async () => {
    vi.useFakeTimers();
    document.body.textContent = '';

    const storage = new StorageManager(createMemoryBackend());
    const bus = new EventBus();
    const mountedDialogs = new Map<string, HTMLDialogElement>();
    const registeredQuickActions: Array<{
      id: string;
      label: string;
      onClick: () => void | Promise<void>;
    }> = [];
    const navigateSpy = vi.fn(async () => true);

    const partialBrief =
      '## 1. Overall Scope & Topics Covered\nThis partial extract is longer than eighty characters but cuts off at ruleset ma';
    const fullBrief = buildFullSixSectionBrief();

    const turn = document.createElement('ms-chat-turn');
    turn.setAttribute('data-turn-role', 'Model');
    const pre = document.createElement('pre');
    const code = document.createElement('code');
    code.textContent = partialBrief;
    pre.appendChild(code);
    turn.appendChild(pre);
    document.body.appendChild(turn);

    let waitCalls = 0;
    let scheduledGrowth = false;
    const waitSpy = vi.fn(async () => {
      waitCalls++;
      return { completed: true, turnEl: turn, text: code.textContent || '' };
    });

    const ui: ShadowUiHost = {
      toast: vi.fn(),
      mountFloatingPanel: vi.fn(),
      unmountFloatingPanel: vi.fn(),
      registerToolbarButton: vi.fn(),
      unregisterToolbarButton: vi.fn(),
      registerQuickAction: vi.fn((def) => registeredQuickActions.push(def)),
      unregisterQuickAction: vi.fn(),
      setPillBadge: vi.fn(),
      mountDialog: vi.fn((id, el) => {
        Object.assign(el, {
          showModal: () => el.setAttribute('open', ''),
          close: () => el.removeAttribute('open'),
        });
        mountedDialogs.set(id, el);
      }),
      unmountDialog: vi.fn((id) => mountedDialogs.delete(id)),
      addStyleSheet: vi.fn(),
      removeStyleSheet: vi.fn(),
      openSettingsDrawer: vi.fn(),
      closeSettingsDrawer: vi.fn(),
      resetLauncherPosition: vi.fn(async () => {}),
      isOwnNode: () => false,
    };

    const manager = new PluginManager({
      bus,
      bridge: { setFlag: vi.fn(), setFlags: vi.fn(), requestStats: vi.fn() },
      storage,
      ui,
      adapter: {
        selectors: {
          ...aistudioAdapter.selectors,
          getCurrentChatTitle: () => 'Re-extract Test Chat',
          getCurrentChatId: () => 'chat-reextract-1',
          isNewChatPath: () => false,
          isGenerating: () => false,
          findLockoutAlertSignals: () => [],
        },
        actions: {
          ...aistudioAdapter.actions,
          setPromptText: vi.fn(async () => true),
          submitPrompt: vi.fn(async () => true),
          waitForStreamComplete: waitSpy,
          getModelTurns: () => [turn],
          getLastResponseMarkdown: () => {
            const md = extractResponseMarkdown(turn);
            if (!scheduledGrowth) {
              scheduledGrowth = true;
              // Simulate text growing right inside the 400ms post-extraction re-check window
              setTimeout(() => {
                code.textContent = fullBrief;
              }, 150);
            }
            return md;
          },
          navigateToNewChat: navigateSpy,
        },
      },
    });

    manager.register(handoffPlugin);
    await manager.boot();

    try {
      await registeredQuickActions.find((a) => a.label === 'Continue in New Chat')!.onClick();
      await vi.advanceTimersByTimeAsync(0);
      const dialog = Array.from(mountedDialogs.values())[0];
      const submitBtn = Array.from(dialog.querySelectorAll('button')).find(
        (b) => b.textContent === 'Continue in New Chat'
      )!;
      submitBtn.click();

      // Advance past first 600ms RPC grace + 400ms verify (detects growth) + second cycle + save timeout
      await vi.advanceTimersByTimeAsync(600 + POST_EXTRACT_VERIFY_MS + 600 + POST_EXTRACT_VERIFY_MS + SAVE_WAIT_TIMEOUT_MS + 500);

      expect(waitSpy).toHaveBeenCalledTimes(2);
      expect(navigateSpy).toHaveBeenCalledTimes(1);
      const scoped = storage.createScoped<HandoffWorkflowSettings>(
        'handoff-workflow',
        DEFAULT_HANDOFF_SETTINGS
      );
      const pending = await scoped.getData<PendingHandoff | null>(PENDING_HANDOFF_KEY, null);
      expect(pending?.text).toBe(fullBrief);
      expect(pending?.text).toContain(HANDOFF_CLOSING_LINE);
    } finally {
      await manager.disposeAll();
      vi.useRealTimers();
    }
  });

  it('extracts full content of a collapsed long <> Markdown code block with nested 3-backtick fences and split code nodes', () => {
    const longDetails = Array.from(
      { length: 80 },
      (_, idx) => `- Verified item ${idx + 1}: rule matcher and parser state preserved.`
    ).join('\n');
    const fullBrief = [
      '## 1. Overall Scope & Topics Covered',
      longDetails,
      '',
      '## 6. Verbatim Reference Details',
      '```ts',
      'export function verifyIntegrity(len: number): boolean {',
      '  return len > 0;',
      '}',
      '```',
      '',
      HANDOFF_CLOSING_LINE,
    ].join('\n');

    const turn = document.createElement('ms-chat-turn');
    turn.setAttribute('data-turn-role', 'Model');

    const codeBlock = document.createElement('ms-code-block');
    const panel = document.createElement('mat-expansion-panel');
    const header = document.createElement('mat-expansion-panel-header');
    header.textContent = '<> Markdown';
    const content = document.createElement('div');
    content.className = 'mat-expansion-panel-content';
    content.setAttribute('aria-hidden', 'true');
    content.style.height = '0px';
    content.style.visibility = 'hidden';

    const pre = document.createElement('pre');
    // Split across two <code> nodes to verify zero partial-node truncation
    const splitIdx = Math.floor(fullBrief.length / 2);
    const codeA = document.createElement('code');
    codeA.textContent = fullBrief.slice(0, splitIdx);
    const codeB = document.createElement('code');
    codeB.textContent = fullBrief.slice(splitIdx);
    pre.append(codeA, codeB);
    content.appendChild(pre);
    panel.append(header, content);
    codeBlock.appendChild(panel);
    turn.appendChild(codeBlock);
    appendCompletedFooter(turn);

    const extracted = extractResponseMarkdown(turn);
    expect(extracted.length).toBe(fullBrief.length);
    expect(extracted).toBe(fullBrief);
    expect(extracted).toContain(HANDOFF_CLOSING_LINE);
  });

  it('verifies injected textarea length before auto-send, re-setting once if Angular hydration clips it, and blocks auto-send if still clipped', async () => {
    vi.useFakeTimers();
    const fullBrief = buildFullSixSectionBrief();

    const runInjectionCase = async (clipForever: boolean) => {
      document.body.textContent = '';
      const ta = document.createElement('textarea');
      ta.setAttribute('placeholder', 'Type something');
      document.body.appendChild(ta);

      let writeCount = 0;
      const setPromptSpy = vi.fn(async (text: string, opts?: { el?: HTMLElement | null }) => {
        writeCount++;
        const target = (opts?.el ?? ta) as HTMLTextAreaElement;
        if (writeCount === 1 || clipForever) {
          // Simulate Angular hydration clipping/truncating the textarea value
          target.value = text.slice(0, 120);
        } else {
          target.value = text;
        }
        return true;
      });
      const submitSpy = vi.fn(async () => true);
      const toastSpy = vi.fn();

      const storage = new StorageManager(createMemoryBackend());
      const scoped = storage.createScoped<HandoffWorkflowSettings>(
        'handoff-workflow',
        DEFAULT_HANDOFF_SETTINGS
      );
      await scoped.setData(PENDING_HANDOFF_KEY, {
        text: fullBrief,
        autoSend: true,
        createdAt: Date.now(),
        sourceTitle: 'Source Chat',
      } satisfies PendingHandoff);

      const ui: ShadowUiHost = {
        toast: toastSpy,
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
        isOwnNode: () => false,
      };

      const manager = new PluginManager({
        bus: new EventBus(),
        bridge: { setFlag: vi.fn(), setFlags: vi.fn(), requestStats: vi.fn() },
        storage,
        ui,
        adapter: {
          selectors: {
            ...aistudioAdapter.selectors,
            isNewChatPath: () => true,
            findPromptTextarea: () => ta,
          },
          actions: {
            ...aistudioAdapter.actions,
            waitForPromptTextarea: vi.fn(async () => ta),
            setPromptText: setPromptSpy,
            readPromptText: (el?: HTMLElement | null) =>
              ((el ?? ta) as HTMLTextAreaElement).value || '',
            submitPrompt: submitSpy,
          },
        },
      });

      manager.register(handoffPlugin);
      await manager.boot();
      try {
        await vi.advanceTimersByTimeAsync(DRAFT_GUARD_SETTLE_MS + 300);
        return { ta, setPromptSpy, submitSpy, toastSpy };
      } finally {
        await manager.disposeAll();
      }
    };

    try {
      // Case 1: First write clipped by hydration -> re-sets once -> full length verified -> auto-sends
      const recovered = await runInjectionCase(false);
      expect(recovered.setPromptSpy).toHaveBeenCalledTimes(2);
      expect(recovered.ta.value.length).toBe(fullBrief.length);
      expect(recovered.ta.value).toBe(fullBrief);
      expect(recovered.submitSpy).toHaveBeenCalledTimes(1);

      // Case 2: Still clipped after retry -> MUST NOT auto-send, warns user instead
      const clipped = await runInjectionCase(true);
      expect(clipped.setPromptSpy).toHaveBeenCalledTimes(2);
      expect(clipped.ta.value.length).toBe(120);
      expect(clipped.submitSpy).not.toHaveBeenCalled();
      expect(clipped.toastSpy).toHaveBeenCalledWith(
        expect.stringContaining('clipped'),
        expect.objectContaining({ level: 'warn' })
      );
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('handoff-workflow Continue in New Chat modal layout contract', () => {
  function extractCssRule(css: string, selector: string): string {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`, 'm');
    const match = css.match(re);
    expect(match, `Missing CSS rule for ${selector}`).not.toBeNull();
    return match![1];
  }

  it('locks flex-column shell, scrollable body, and flex-shrink: 0 on all direct sections', () => {
    const dialogRule = extractCssRule(HANDOFF_WORKFLOW_CSS, 'dialog.aispp-handoff-dialog');
    expect(dialogRule).toMatch(/flex-direction\s*:\s*column/);
    expect(dialogRule).toMatch(/overflow\s*:\s*hidden/);

    const openDialogRule = extractCssRule(HANDOFF_WORKFLOW_CSS, 'dialog.aispp-handoff-dialog[open]');
    expect(openDialogRule).toMatch(/display\s*:\s*flex/);

    expect(extractCssRule(HANDOFF_WORKFLOW_CSS, '.aispp-handoff-head')).toMatch(
      /flex-shrink\s*:\s*0/
    );
    expect(extractCssRule(HANDOFF_WORKFLOW_CSS, '.aispp-handoff-foot')).toMatch(
      /flex-shrink\s*:\s*0/
    );

    const bodyRule = extractCssRule(HANDOFF_WORKFLOW_CSS, '.aispp-handoff-body');
    expect(bodyRule).toMatch(/flex\s*:\s*1\s+1\s+auto/);
    expect(bodyRule).toMatch(/min-height\s*:\s*0/);
    expect(bodyRule).toMatch(/overflow-y\s*:\s*auto/);
    expect(bodyRule).toMatch(/scrollbar-width\s*:\s*thin/);
    expect(bodyRule).toMatch(/scrollbar-color\s*:/);

    const bodyChildrenRule = extractCssRule(HANDOFF_WORKFLOW_CSS, '.aispp-handoff-body > *');
    expect(bodyChildrenRule).toMatch(/flex-shrink\s*:\s*0/);

    for (const sel of [
      '.aispp-handoff-editor',
      '.aispp-handoff-prompt-editor',
      '.aispp-handoff-editor-bar',
      '.aispp-handoff-toggle-row',
      '.aispp-handoff-rename-card',
      '.aispp-handoff-history',
      '.aispp-handoff-history-item',
    ]) {
      expect(extractCssRule(HANDOFF_WORKFLOW_CSS, sel)).toMatch(/flex-shrink\s*:\s*0/);
    }
  });

  it('prevents clipping on Prompt Preview / Edit in collapsed and expanded states and avoids nested history scroll', () => {
    const editorRule = extractCssRule(HANDOFF_WORKFLOW_CSS, '.aispp-handoff-editor');
    expect(editorRule).not.toMatch(/overflow\s*:\s*hidden/);
    expect(editorRule).not.toMatch(/(?:^|;|\s)(?:max-)?height\s*:/);
    expect(editorRule).not.toMatch(/min-height\s*:\s*0/);
    expect(editorRule).not.toMatch(/margin[^:]*:\s*[^;]*-/);

    const summaryRule = extractCssRule(HANDOFF_WORKFLOW_CSS, '.aispp-handoff-editor-summary');
    expect(summaryRule).toMatch(/display\s*:\s*flex/);
    expect(summaryRule).toMatch(/border-radius\s*:/);

    const badgeRule = extractCssRule(HANDOFF_WORKFLOW_CSS, '.aispp-handoff-editor-badge');
    expect(badgeRule).toMatch(/flex-shrink\s*:\s*0/);
    expect(badgeRule).toMatch(/white-space\s*:\s*nowrap/);

    const panelRule = extractCssRule(HANDOFF_WORKFLOW_CSS, '.aispp-handoff-editor-panel');
    expect(panelRule).not.toMatch(/overflow\s*:\s*hidden/);
    expect(panelRule).not.toMatch(/(?:^|;|\s)(?:max-)?height\s*:/);

    const historyHeadRule = extractCssRule(HANDOFF_WORKFLOW_CSS, '.aispp-handoff-history-head');
    expect(historyHeadRule).toMatch(/justify-content\s*:\s*space-between/);
    expect(historyHeadRule).toMatch(/gap\s*:\s*\d+px/);

    expect(extractCssRule(HANDOFF_WORKFLOW_CSS, '.aispp-handoff-history-head .aispp-btn')).toMatch(
      /flex-shrink\s*:\s*0/
    );

    const historyListRule = extractCssRule(HANDOFF_WORKFLOW_CSS, '.aispp-handoff-history-list');
    expect(historyListRule).not.toMatch(/overflow-y\s*:\s*auto/);
    expect(historyListRule).not.toMatch(/max-height\s*:/);
  });

  it('mounts modal DOM sections in clean scroll order with collapsible Prompt Preview / Edit structure', async () => {
    const storage = new StorageManager(createMemoryBackend());
    const mountedDialogs = new Map<string, HTMLDialogElement>();
    const registeredQuickActions: Array<{
      id: string;
      label: string;
      onClick: () => void | Promise<void>;
    }> = [];

    const ui: ShadowUiHost = {
      toast: vi.fn(),
      mountFloatingPanel: vi.fn(),
      unmountFloatingPanel: vi.fn(),
      registerToolbarButton: vi.fn(),
      unregisterToolbarButton: vi.fn(),
      registerQuickAction: vi.fn((def) => registeredQuickActions.push(def)),
      unregisterQuickAction: vi.fn(),
      setPillBadge: vi.fn(),
      mountDialog: vi.fn((id, el) => {
        Object.assign(el, {
          showModal: () => el.setAttribute('open', ''),
          close: () => el.removeAttribute('open'),
        });
        mountedDialogs.set(id, el);
      }),
      unmountDialog: vi.fn((id) => mountedDialogs.delete(id)),
      addStyleSheet: vi.fn(),
      removeStyleSheet: vi.fn(),
      openSettingsDrawer: vi.fn(),
      closeSettingsDrawer: vi.fn(),
      resetLauncherPosition: vi.fn(async () => {}),
      isOwnNode: () => false,
    };

    const manager = new PluginManager({
      bus: new EventBus(),
      bridge: { setFlag: vi.fn(), setFlags: vi.fn(), requestStats: vi.fn() },
      storage,
      ui,
      adapter: {
        selectors: {
          getCurrentChatTitle: () => 'Layout Test Chat',
          isNewChatPath: () => false,
          extractMarkdownFromRpcPayload: () => '',
          hasCodeBlockCopyButton: () => false,
        } as never,
        actions: {
          setPromptText: vi.fn(async () => true),
          submitPrompt: vi.fn(async () => false),
          waitForStreamComplete: vi.fn(),
          getLastResponseMarkdown: vi.fn(() => ''),
          getModelTurns: vi.fn(() => []),
          navigateToNewChat: vi.fn(async () => false),
        } as never,
      },
    });

    manager.register(handoffPlugin);
    await manager.boot();

    try {
      await registeredQuickActions.find((a) => a.label === 'Continue in New Chat')!.onClick();
      await new Promise((r) => setTimeout(r, 0));
      const dialog = Array.from(mountedDialogs.values())[0];
      expect(dialog).toBeDefined();

      expect(Array.from(dialog.children).map((el) => el.className)).toEqual([
        'aispp-handoff-head',
        'aispp-handoff-body',
        'aispp-handoff-foot',
      ]);

      const body = dialog.querySelector('.aispp-handoff-body') as HTMLDivElement;
      const sections = Array.from(body.children);
      expect(sections).toHaveLength(6);

      const editorDetails = sections[1] as HTMLDetailsElement;
      expect(editorDetails.tagName).toBe('DETAILS');
      expect(editorDetails.className).toBe('aispp-handoff-editor');
      expect(editorDetails.open).toBe(false);

      const summary = editorDetails.querySelector('summary.aispp-handoff-editor-summary');
      expect(summary?.textContent).toContain('Prompt Preview / Edit');
      expect(summary?.querySelector('.aispp-handoff-editor-badge')?.textContent).toBe('Default');

      // Expanded state retains textarea and override/reset action bar
      editorDetails.open = true;
      const panel = editorDetails.querySelector('.aispp-handoff-editor-panel');
      expect(panel?.querySelector('textarea.aispp-handoff-prompt-editor')).not.toBeNull();
      expect(panel?.querySelector('.aispp-handoff-editor-bar')).not.toBeNull();
      expect(panel?.textContent).toContain('Reset to Default');
      expect(panel?.textContent).toContain('Save Override');

      expect(sections[2].textContent).toContain('Custom Note (optional)');
      expect(sections[3].className).toBe('aispp-handoff-toggle-row');
      expect(sections[4].className).toBe('aispp-handoff-rename-card');
      expect(sections[5].className).toBe('aispp-handoff-history');

      const historyHead = sections[5].querySelector('.aispp-handoff-history-head');
      expect(historyHead?.textContent).toContain('Recent Handoffs (Last 5)');
      expect(historyHead?.querySelector('button')?.textContent).toBe('Settings');
      expect(sections[5].querySelector('.aispp-handoff-history-list')).not.toBeNull();
    } finally {
      await manager.disposeAll();
    }
  });
});
