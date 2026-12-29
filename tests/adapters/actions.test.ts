import { describe, expect, it, vi } from 'vitest';
import {
  clearObservedModelsCache,
  dismissQuotaModal,
  getAvailableModels,
  getLastResponseText,
  listAvailableModels,
  renameCurrentChat,
  rerunLastTurn,
  setPromptText,
  switchModel,
  switchModelByQuery,
  waitForStreamComplete,
} from '../../src/adapters/aistudio/actions';
import {
  extractResetCountdownText,
  findLockoutAlertSignals,
  formatPrefixedChatTitle,
  inspectTurnError,
  normalizeModelId,
  readActiveModelLabel,
  readModelForMeter,
} from '../../src/adapters/aistudio/selectors';

describe('AI Studio Adapter Actions', () => {
  it('writes Angular-safe prompt text and dispatches input + change events', async () => {
    document.body.textContent = '';
    const box = document.createElement('ms-prompt-box');
    const ta = document.createElement('textarea');
    ta.setAttribute('placeholder', 'Type something');
    box.appendChild(ta);
    document.body.appendChild(box);

    const inputSpy = vi.fn();
    const changeSpy = vi.fn();
    ta.addEventListener('input', inputSpy);
    ta.addEventListener('change', changeSpy);

    const ok = await setPromptText('Hello Gemini', { el: ta });
    expect(ok).toBe(true);
    expect(ta.value).toBe('Hello Gemini');
    expect(inputSpy).toHaveBeenCalledTimes(1);
    expect(changeSpy).toHaveBeenCalledTimes(1);
  });

  it('extracts latest model turn response and respects AbortSignal in waitForStreamComplete', async () => {
    document.body.textContent = '';
    const turn = document.createElement('ms-chat-turn');
    turn.setAttribute('data-turn-role', 'Model');
    const p = document.createElement('p');
    p.textContent = 'Final handoff summary';
    turn.appendChild(p);
    document.body.appendChild(turn);

    expect(getLastResponseText({ raw: true })).toBe('Final handoff summary');

    const ac = new AbortController();
    ac.abort();
    const res = await waitForStreamComplete({ signal: ac.signal });
    expect(res.completed).toBe(false);
  });

  it('reads unnumbered Gemini codenames, detects all 4 lockout signals, and extracts reset countdowns', () => {
    document.body.textContent = '';

    const sel = document.createElement('ms-model-selector');
    sel.textContent = 'Gemini Helium';
    document.body.appendChild(sel);
    expect(readModelForMeter('unknown')).toBe('gemini-helium');

    expect(
      extractResetCountdownText(
        'Quota exceeded: you have reached the daily limit of requests for this model (resets in 16 hours, 56 minutes).'
      )
    ).toBe('16h 56m');

    const modal = document.createElement('mat-dialog-container');
    modal.textContent =
      "You've reached your Google AI Pro limit. Upgrade to Google AI Ultra or use your own paid API key to continue.";
    const turn = document.createElement('ms-chat-turn');
    turn.setAttribute('data-turn-role', 'Model');
    const err = document.createElement('div');
    err.className = 'model-error';
    err.textContent = "You've reached your rate limit. Please try again later.";
    turn.appendChild(err);
    document.body.append(modal, turn);

    const signals = findLockoutAlertSignals();
    expect(signals.some((s) => s.surface === 'modal' && s.kind === 'daily')).toBe(true);
    expect(signals.some((s) => s.surface === 'turn_error' && s.kind === 'rate')).toBe(true);
    expect(inspectTurnError(turn)).toMatchObject({
      isError: true,
      kind: 'rate',
      surface: 'turn_error',
    });
  });

  it('lists models, switches model cleanly, dismisses quota modal, and clicks Rerun this turn', async () => {
    document.body.textContent = '';

    const modelWrap = document.createElement('ms-model-selector');
    const triggerBtn = document.createElement('button');
    triggerBtn.textContent = 'Gemini 4 Neon';
    modelWrap.appendChild(triggerBtn);

    const overlay = document.createElement('div');
    overlay.className = 'cdk-overlay-container';
    document.body.append(modelWrap, overlay);

    const openMenu = () => {
      overlay.textContent = '';
      const opt1 = document.createElement('mat-option');
      opt1.textContent = 'Gemini 4 Neon';
      opt1.addEventListener('click', () => {
        triggerBtn.textContent = 'Gemini 4 Neon';
        overlay.textContent = '';
      });
      const opt2 = document.createElement('mat-option');
      opt2.textContent = 'Gemini Helium';
      opt2.addEventListener('click', () => {
        triggerBtn.textContent = 'Gemini Helium';
        overlay.textContent = '';
      });
      overlay.append(opt1, opt2);
    };
    triggerBtn.addEventListener('click', openMenu);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') overlay.textContent = '';
    });

    const models = await listAvailableModels();
    expect(models.map((m) => m.id)).toEqual(['gemini-4-neon', 'gemini-helium']);
    // Menu must not remain stuck open
    expect(overlay.children.length).toBe(0);

    const switched = await switchModel('gemini-helium');
    expect(switched).toBe(true);
    expect(readModelForMeter('unknown')).toBe('gemini-helium');

    // Dismiss quota modal
    const modal = document.createElement('mat-dialog-container');
    modal.textContent = "You've reached your Google AI Pro limit.";
    const closeBtn = document.createElement('button');
    closeBtn.setAttribute('aria-label', 'Close');
    const closeSpy = vi.fn(() => modal.remove());
    closeBtn.addEventListener('click', closeSpy);
    modal.appendChild(closeBtn);
    document.body.appendChild(modal);

    expect(await dismissQuotaModal()).toBe(true);
    expect(closeSpy).toHaveBeenCalledTimes(1);

    // Rerun this turn button
    const turn = document.createElement('ms-chat-turn');
    turn.setAttribute('data-turn-role', 'Model');
    const rerunBtn = document.createElement('button');
    rerunBtn.setAttribute('aria-label', 'Rerun this turn');
    const rerunSpy = vi.fn();
    rerunBtn.addEventListener('click', rerunSpy);
    turn.appendChild(rerunBtn);
    document.body.appendChild(turn);

    expect(await rerunLastTurn({ turnEl: turn })).toBe(true);
    expect(rerunSpy).toHaveBeenCalledTimes(1);
  });

  it('extracts canonical subtitle model ID from sidebar DOM and normalizes Gemini 4 aliases', () => {
    document.body.textContent = '';

    // Exact AI Studio right-sidebar card structure where adjacent elements concatenate in .textContent:
    // "Gemini Neongemini-4-neonFaster, more intelligent with top-tier reasoning..."
    const selector = document.createElement('ms-model-selector');
    const cardBtn = document.createElement('button');
    cardBtn.className = 'model-selector-card';
    const title = document.createElement('div');
    title.className = 'title';
    title.textContent = 'Gemini Neon';
    const subtitle = document.createElement('div');
    subtitle.className = 'subtitle';
    subtitle.textContent = 'gemini-4-neon';
    const desc = document.createElement('div');
    desc.className = 'description';
    desc.textContent = 'Faster, more intelligent with top-tier reasoning';
    cardBtn.append(title, subtitle, desc);
    selector.appendChild(cardBtn);
    document.body.appendChild(selector);

    expect(cardBtn.textContent).toBe(
      'Gemini Neongemini-4-neonFaster, more intelligent with top-tier reasoning'
    );
    expect(readModelForMeter('unknown')).toBe('gemini-4-neon');

    // Also check Gemini Hydrogen & Gemini Helium cards
    title.textContent = 'Gemini Hydrogen';
    subtitle.textContent = 'gemini-4-hydrogen';
    expect(readModelForMeter('unknown')).toBe('gemini-4-hydrogen');

    title.textContent = 'Gemini Helium';
    subtitle.textContent = 'gemini-helium';
    expect(readModelForMeter('unknown')).toBe('gemini-helium');

    // Canonical alias normalization
    expect(normalizeModelId('Gemini Neon')).toBe('gemini-4-neon');
    expect(normalizeModelId('gemini-neon')).toBe('gemini-4-neon');
    expect(normalizeModelId('models/gemini-neon')).toBe('gemini-4-neon');
    expect(normalizeModelId('Gemini 4 Neon')).toBe('gemini-4-neon');
    expect(normalizeModelId('Gemini Hydrogen')).toBe('gemini-4-hydrogen');
    expect(normalizeModelId('gemini-hydrogen')).toBe('gemini-4-hydrogen');
    expect(normalizeModelId('Gemini Carbon')).toBe('gemini-4-carbon');
    expect(normalizeModelId('gemini-carbon')).toBe('gemini-4-carbon');
    expect(normalizeModelId('Gemini Argon')).toBe('gemini-4-argon');
    expect(normalizeModelId('gemini-argon')).toBe('gemini-4-argon');
    expect(normalizeModelId('Gemini Helium')).toBe('gemini-helium');
    expect(normalizeModelId('gemini-3-neon')).toBe('gemini-3-neon');
  });

  it('getAvailableModels merges built-in catalog with active/observed models and switchModelByQuery handles collapsed Run Settings panel', async () => {
    clearObservedModelsCache();
    document.body.textContent = '';

    // Mount prompt textarea so we can assert focus restoration
    const box = document.createElement('ms-prompt-box');
    const ta = document.createElement('textarea');
    ta.setAttribute('placeholder', 'Type something');
    box.appendChild(ta);

    // Mount collapsed Run Settings panel with a toggle button
    const toggleBtn = document.createElement('button');
    toggleBtn.setAttribute('aria-label', 'Open run settings');
    toggleBtn.setAttribute('aria-expanded', 'false');

    const panel = document.createElement('ms-sliding-right-panel');
    panel.className = 'collapsed';
    panel.setAttribute('aria-expanded', 'false');

    const overlay = document.createElement('div');
    overlay.className = 'cdk-overlay-container';

    let currentLabel = 'Gemini 4 Neon';
    let isPanelOpen = false;
    let triggerBtn: HTMLButtonElement | null = null;

    const renderPanelContent = () => {
      panel.textContent = '';
      if (!isPanelOpen) {
        panel.className = 'collapsed';
        panel.setAttribute('aria-expanded', 'false');
        toggleBtn.setAttribute('aria-label', 'Open run settings');
        toggleBtn.setAttribute('aria-expanded', 'false');
        triggerBtn = null;
        return;
      }
      panel.className = 'open';
      panel.setAttribute('aria-expanded', 'true');
      toggleBtn.setAttribute('aria-label', 'Close run settings');
      toggleBtn.setAttribute('aria-expanded', 'true');

      const modelWrap = document.createElement('ms-model-selector');
      triggerBtn = document.createElement('button');
      triggerBtn.textContent = currentLabel;
      triggerBtn.addEventListener('click', () => {
        overlay.textContent = '';
        for (const [id, label] of [
          ['gemini-4-neon', 'Gemini 4 Neon'],
          ['gemini-helium', 'Gemini Helium'],
          ['gemini-4-experimental-custom', 'Gemini 4 Experimental Custom'],
        ]) {
          const opt = document.createElement('mat-option');
          opt.setAttribute('data-model-id', id);
          opt.textContent = label;
          opt.addEventListener('click', () => {
            currentLabel = label;
            if (triggerBtn) triggerBtn.textContent = label;
            overlay.textContent = '';
          });
          overlay.appendChild(opt);
        }
      });
      modelWrap.appendChild(triggerBtn);
      panel.appendChild(modelWrap);
    };

    toggleBtn.addEventListener('click', () => {
      isPanelOpen = !isPanelOpen;
      renderPanelContent();
    });

    document.body.append(box, toggleBtn, panel, overlay);

    // Instant synchronous catalog works even while Run Settings panel is collapsed
    const initial = getAvailableModels();
    expect(initial.some((m) => m.id === 'gemini-4-neon')).toBe(true);
    expect(initial.some((m) => m.id === 'gemini-helium')).toBe(true);
    expect(initial.some((m) => m.id === 'gemini-3.8-flash')).toBe(true);

    // Switching expands panel, picks Gemini Helium, caches newly observed model, restores collapsed state, and refocuses prompt
    const switched = await switchModelByQuery({
      id: 'gemini-helium',
      label: 'Gemini Helium',
    });
    expect(switched).toEqual({
      ok: true,
      modelLabel: 'Gemini Helium',
    });
    expect(currentLabel).toBe('Gemini Helium');
    expect(isPanelOpen).toBe(false);
    expect(document.activeElement).toBe(ta);

    // Live model observed during switch is now cached synchronously in getAvailableModels()
    const afterSwitch = getAvailableModels();
    expect(afterSwitch.some((m) => m.id === 'gemini-4-experimental-custom')).toBe(true);

    // Calling again for already-active model detects alreadyActive and restores collapsed state
    const alreadyRes = await switchModelByQuery({
      id: 'gemini-helium',
      label: 'Gemini Helium',
    });
    expect(alreadyRes).toEqual({
      ok: true,
      modelLabel: 'Gemini Helium',
      alreadyActive: true,
    });
    expect(isPanelOpen).toBe(false);
    expect(document.activeElement).toBe(ta);
  });

  describe('ms-model-carousel.in-model-selector drawer switching & scraping', () => {
    interface CarouselModelFixture {
      id: string;
      title: string;
      badges?: string[];
      inlineBulletBadge?: string;
      initiallyVisible?: boolean;
    }

    function setupCarouselDrawerFixture(opts: {
      initialActive: { id: string; title: string; badge?: string };
      models: CarouselModelFixture[];
    }) {
      clearObservedModelsCache();
      document.body.textContent = '';

      const box = document.createElement('ms-prompt-box');
      const ta = document.createElement('textarea');
      ta.setAttribute('placeholder', 'Type something');
      box.appendChild(ta);

      const runSettings = document.createElement('ms-run-settings');
      const modelSelector = document.createElement('ms-model-selector');
      const cardBtn = document.createElement('button');
      cardBtn.className = 'model-selector-card';

      const cardTitle = document.createElement('div');
      cardTitle.className = 'title';
      cardTitle.textContent = opts.initialActive.badge
        ? `${opts.initialActive.title} • ${opts.initialActive.badge}`
        : opts.initialActive.title;
      const cardSub = document.createElement('div');
      cardSub.className = 'subtitle';
      cardSub.textContent = opts.initialActive.id;
      cardBtn.append(cardTitle, cardSub);
      modelSelector.appendChild(cardBtn);
      runSettings.appendChild(modelSelector);
      document.body.append(box, runSettings);

      const rowClickSpies = new Map<string, ReturnType<typeof vi.fn>>();
      const contentBtnClickSpies = new Map<string, ReturnType<typeof vi.fn>>();
      const siblingBtnClickSpies = new Map<string, ReturnType<typeof vi.fn>>();
      let searchInputEl: HTMLInputElement | null = null;
      let drawerEl: HTMLElement | null = null;

      const buildRow = (m: CarouselModelFixture): HTMLElement => {
        const row = document.createElement('ms-model-carousel-row');
        const rowSpy = vi.fn();
        rowClickSpies.set(m.id, rowSpy);
        row.addEventListener('click', rowSpy);

        const contentBtn = document.createElement('button');
        contentBtn.type = 'button';
        contentBtn.className = 'content-button';
        const contentSpy = vi.fn(() => {
          cardTitle.textContent = m.inlineBulletBadge
            ? `${m.title} • ${m.inlineBulletBadge}`
            : m.title;
          cardSub.textContent = m.id;
          drawerEl?.remove();
          drawerEl = null;
        });
        contentBtnClickSpies.set(m.id, contentSpy);
        contentBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          contentSpy();
        });

        const rowHeader = document.createElement('div');
        rowHeader.className = 'row-header has-star-button';
        const headerText = document.createElement('div');
        headerText.className = 'row-header-text';

        const titleSpan = document.createElement('span');
        titleSpan.className = 'model-title';
        titleSpan.textContent = m.inlineBulletBadge
          ? `${m.title} • ${m.inlineBulletBadge}`
          : m.title;
        headerText.appendChild(titleSpan);

        for (const badge of m.badges ?? []) {
          const dot = document.createElement('span');
          dot.textContent = '•';
          const pill = document.createElement('span');
          pill.className = 'badge';
          pill.textContent = badge;
          headerText.append(dot, pill);
        }

        const subtitle = document.createElement('span');
        subtitle.className = 'model-subtitle';
        subtitle.textContent = m.id;
        headerText.appendChild(subtitle);

        rowHeader.appendChild(headerText);
        contentBtn.appendChild(rowHeader);

        // Sibling utility buttons (star / copy / docs) that MUST NEVER be clicked
        const siblingSpy = vi.fn();
        siblingBtnClickSpies.set(m.id, siblingSpy);

        const starBtn = document.createElement('button');
        starBtn.type = 'button';
        starBtn.className = 'star-button';
        starBtn.setAttribute('aria-label', 'Favorite model');
        starBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          siblingSpy('star');
        });

        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'copy-button';
        copyBtn.setAttribute('aria-label', 'Copy model ID');
        copyBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          siblingSpy('copy');
        });

        const docsBtn = document.createElement('button');
        docsBtn.type = 'button';
        docsBtn.className = 'docs-button';
        docsBtn.setAttribute('aria-label', 'Model documentation');
        docsBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          siblingSpy('docs');
        });

        row.append(contentBtn, starBtn, copyBtn, docsBtn);
        return row;
      };

      const openDrawer = () => {
        if (drawerEl && drawerEl.isConnected) return;
        drawerEl = document.createElement('ms-model-carousel');
        drawerEl.className = 'in-model-selector';
        drawerEl.setAttribute('role', 'region');

        const searchInput = document.createElement('input');
        searchInput.setAttribute('ms-input', '');
        searchInput.setAttribute('placeholder', 'Search for a model or agent');
        searchInput.setAttribute('aria-label', 'Search');
        searchInputEl = searchInput;

        const optionsContainer = document.createElement('div');
        optionsContainer.className = 'model-options-container';
        const listContainer = document.createElement('div');
        listContainer.className = 'model-list-container';
        optionsContainer.appendChild(listContainer);

        const renderRows = (query: string) => {
          listContainer.textContent = '';
          const q = query.trim().toLowerCase();
          const filtered = q
            ? opts.models.filter(
                (m) => m.id.toLowerCase().includes(q) || m.title.toLowerCase().includes(q)
              )
            : opts.models.filter((m) => m.initiallyVisible !== false);
          for (const m of filtered) {
            listContainer.appendChild(buildRow(m));
          }
        };

        searchInput.addEventListener('input', () => {
          renderRows(searchInput.value);
        });

        renderRows('');
        drawerEl.append(searchInput, optionsContainer);
        document.body.appendChild(drawerEl);
      };

      cardBtn.addEventListener('click', openDrawer);
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && drawerEl) {
          drawerEl.remove();
          drawerEl = null;
        }
      });

      return {
        ta,
        cardTitle,
        cardSub,
        rowClickSpies,
        contentBtnClickSpies,
        siblingBtnClickSpies,
        getSearchInput: () => searchInputEl,
        isDrawerOpen: () => Boolean(drawerEl && drawerEl.isConnected),
      };
    }

    it('fast path clicks ONLY button.content-button (never outer row or star/copy/docs buttons) and verifies switch', async () => {
      const fixture = setupCarouselDrawerFixture({
        initialActive: { id: 'gemini-4-neon', title: 'Gemini Neon', badge: 'New' },
        models: [
          { id: 'gemini-4-neon', title: 'Gemini 4 Neon', badges: ['New'] },
          { id: 'gemini-helium', title: 'Gemini Helium', inlineBulletBadge: 'New' },
          { id: 'gemini-4-carbon', title: 'Gemini 4 Carbon', badges: ['Paid'] },
        ],
      });

      // Active label strips "• New" cleanly and already-active check matches gemini-4-neon alias
      expect(readActiveModelLabel()).toBe('Gemini Neon');
      const already = await switchModelByQuery({ id: 'gemini-4-neon', label: 'Gemini 4 Neon' });
      expect(already).toEqual({
        ok: true,
        modelLabel: 'Gemini 4 Neon',
        alreadyActive: true,
      });

      const res = await switchModelByQuery({ id: 'gemini-helium', label: 'Gemini Helium' });
      expect(res).toEqual({
        ok: true,
        modelLabel: 'Gemini Helium',
      });

      // ONLY button.content-button for gemini-helium was clicked (never outer row or star/copy/docs)
      expect(fixture.contentBtnClickSpies.get('gemini-helium')).toHaveBeenCalledTimes(1);
      expect(fixture.rowClickSpies.get('gemini-helium')).not.toHaveBeenCalled();
      expect(fixture.siblingBtnClickSpies.get('gemini-helium')).not.toHaveBeenCalled();

      expect(readModelForMeter('unknown')).toBe('gemini-helium');
      expect(readActiveModelLabel()).toBe('Gemini Helium');
      expect(fixture.isDrawerOpen()).toBe(false);
      expect(document.activeElement).toBe(fixture.ta);
    });

    it('uses search-input fallback when target model is absent from initial tab and clicks button.content-button', async () => {
      const fixture = setupCarouselDrawerFixture({
        initialActive: { id: 'gemini-4-neon', title: 'Gemini 4 Neon' },
        models: [
          { id: 'gemini-4-neon', title: 'Gemini 4 Neon', initiallyVisible: true },
          { id: 'gemini-helium', title: 'Gemini Helium', initiallyVisible: true },
          {
            id: 'gemini-decision-2',
            title: 'Gemini Decision 2',
            badges: ['New', 'Paid'],
            initiallyVisible: false,
          },
        ],
      });

      const res = await switchModelByQuery({
        id: 'gemini-decision-2',
        label: 'Gemini Decision 2',
      });
      expect(res).toEqual({
        ok: true,
        modelLabel: 'Gemini Decision 2',
      });

      expect(fixture.getSearchInput()?.value).toBe('gemini-decision-2');
      expect(fixture.contentBtnClickSpies.get('gemini-decision-2')).toHaveBeenCalledTimes(1);
      expect(fixture.rowClickSpies.get('gemini-decision-2')).not.toHaveBeenCalled();
      expect(fixture.siblingBtnClickSpies.get('gemini-decision-2')).not.toHaveBeenCalled();
      expect(readModelForMeter('unknown')).toBe('gemini-decision-2');
      expect(fixture.isDrawerOpen()).toBe(false);
      expect(document.activeElement).toBe(fixture.ta);
    });

    it('scrapes ms-model-carousel-row models via listAvailableModels, strips badges cleanly, and caches exact span.model-subtitle IDs', async () => {
      const fixture = setupCarouselDrawerFixture({
        initialActive: { id: 'gemini-4-neon', title: 'Gemini 4 Neon' },
        models: [
          { id: 'gemini-helium', title: 'Gemini Helium', inlineBulletBadge: 'New' },
          { id: 'gemini-4-carbon', title: 'Gemini 4 Carbon', badges: ['Paid'] },
          { id: 'gemini-decision-2', title: 'Gemini Decision 2', badges: ['New', 'Paid'] },
          { id: 'gemini-3.8-flash', title: 'Gemini 3.8 Flash', badges: ['Preview'] },
        ],
      });

      const listed = await listAvailableModels();
      expect(listed.map((m) => ({ id: m.id, label: m.label }))).toEqual([
        { id: 'gemini-helium', label: 'Gemini Helium' },
        { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon' },
        { id: 'gemini-decision-2', label: 'Gemini Decision 2' },
        { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash' },
      ]);
      expect(fixture.isDrawerOpen()).toBe(false);

      // All scraped models are cached synchronously in getAvailableModels() with clean labels
      const cached = getAvailableModels();
      expect(cached.find((m) => m.id === 'gemini-decision-2')?.label).toBe('Gemini Decision 2');
      expect(cached.find((m) => m.id === 'gemini-helium')?.label).toBe('Gemini Helium');
    });
  });
});

describe('AI Studio Adapter renameCurrentChat', () => {
  function setupRenameDom(opts: {
    initialTitle?: string;
    includeEditButton?: boolean;
    saveDisabled?: boolean;
  }) {
    document.body.textContent = '';

    const header = document.createElement('ms-prompt-header');
    const titleEl = document.createElement('h1');
    titleEl.textContent = opts.initialTitle ?? 'Example Project Chat';
    header.appendChild(titleEl);

    let cancelSpy = vi.fn();
    let saveSpy = vi.fn();
    let inputSpy = vi.fn();
    let changeSpy = vi.fn();
    let currentInput: HTMLInputElement | null = null;
    let currentSaveBtn: HTMLButtonElement | null = null;
    let currentCancelBtn: HTMLButtonElement | null = null;

    if (opts.includeEditButton !== false) {
      const editBtn = document.createElement('button');
      editBtn.setAttribute('aria-label', 'Edit prompt title');
      editBtn.textContent = 'edit';
      editBtn.addEventListener('click', () => {
        const dialog = document.createElement('mat-dialog-container');
        const heading = document.createElement('h2');
        heading.textContent = 'Save prompt';

        const label = document.createElement('label');
        label.htmlFor = 'prompt-name-input';
        label.textContent = 'Prompt name';

        const input = document.createElement('input');
        input.id = 'prompt-name-input';
        input.type = 'text';
        input.value = opts.initialTitle ?? 'Example Project Chat';
        input.addEventListener('input', inputSpy);
        input.addEventListener('change', changeSpy);
        currentInput = input;

        const descLabel = document.createElement('label');
        descLabel.htmlFor = 'prompt-desc-input';
        descLabel.textContent = 'Description';
        const desc = document.createElement('textarea');
        desc.id = 'prompt-desc-input';
        desc.placeholder = 'Optional';

        const cancelBtn = document.createElement('button');
        cancelBtn.textContent = 'Cancel';
        cancelSpy = vi.fn(() => dialog.remove());
        cancelBtn.addEventListener('click', cancelSpy);
        currentCancelBtn = cancelBtn;

        const saveBtn = document.createElement('button');
        saveBtn.textContent = 'Save';
        if (opts.saveDisabled) {
          saveBtn.disabled = true;
        }
        saveSpy = vi.fn(() => {
          titleEl.textContent = input.value;
          dialog.remove();
        });
        saveBtn.addEventListener('click', saveSpy);
        currentSaveBtn = saveBtn;

        dialog.append(heading, label, input, descLabel, desc, cancelBtn, saveBtn);
        document.body.appendChild(dialog);
      });
      header.appendChild(editBtn);
    }

    document.body.appendChild(header);

    return {
      titleEl,
      getInput: () => currentInput,
      getSaveBtn: () => currentSaveBtn,
      getCancelBtn: () => currentCancelBtn,
      getSaveSpy: () => saveSpy,
      getCancelSpy: () => cancelSpy,
      inputSpy,
      changeSpy,
    };
  }

  it('opens Save prompt, prefixes title with Angular-safe events, clicks Save, and waits for dialog close', async () => {
    const dom = setupRenameDom({ initialTitle: 'Example Project Chat' });

    const res = await renameCurrentChat('[TRANSFERRED] ');
    expect(res).toEqual({
      status: 'renamed',
      previousTitle: 'Example Project Chat',
      newTitle: '[TRANSFERRED] Example Project Chat',
    });
    expect(dom.inputSpy).toHaveBeenCalledTimes(1);
    expect(dom.changeSpy).toHaveBeenCalledTimes(1);
    expect(dom.getSaveSpy()).toHaveBeenCalledTimes(1);
    expect(dom.titleEl.textContent).toBe('[TRANSFERRED] Example Project Chat');
    expect(document.querySelector('mat-dialog-container')).toBeNull();
  });

  it('formats custom prefixes cleanly without double spaces', async () => {
    expect(formatPrefixedChatTitle('Example Project Chat', '[MOVED] ')).toEqual({
      nextTitle: '[MOVED] Example Project Chat',
      alreadyPrefixed: false,
    });
    expect(formatPrefixedChatTitle('Example Project Chat', '  [MOVED]   ')).toEqual({
      nextTitle: '[MOVED] Example Project Chat',
      alreadyPrefixed: false,
    });
    expect(formatPrefixedChatTitle('  Example Project Chat  ', '✅ ')).toEqual({
      nextTitle: '✅ Example Project Chat',
      alreadyPrefixed: false,
    });

    const dom = setupRenameDom({ initialTitle: 'Example Project Chat' });
    const res = await renameCurrentChat('[MOVED]   ');
    expect(res).toEqual({
      status: 'renamed',
      previousTitle: 'Example Project Chat',
      newTitle: '[MOVED] Example Project Chat',
    });
    expect(dom.titleEl.textContent).toBe('[MOVED] Example Project Chat');
  });

  it('skips idempotently (case-insensitive) when title is already prefixed and closes via Cancel', async () => {
    const dom = setupRenameDom({ initialTitle: '[transferred] Example Project Chat' });

    const res = await renameCurrentChat('[TRANSFERRED] ');
    expect(res).toEqual({
      status: 'skipped',
      reason: 'already-prefixed',
      previousTitle: '[transferred] Example Project Chat',
    });
    expect(dom.getSaveSpy()).not.toHaveBeenCalled();
    expect(dom.getCancelSpy()).toHaveBeenCalledTimes(1);
    expect(dom.titleEl.textContent).toBe('[transferred] Example Project Chat');
    expect(document.querySelector('mat-dialog-container')).toBeNull();
  });

  it('skips gracefully when edit button is missing or Save is disabled', async () => {
    setupRenameDom({ includeEditButton: false });
    const noBtnRes = await renameCurrentChat('[TRANSFERRED] ');
    expect(noBtnRes).toEqual({ status: 'skipped', reason: 'no-title-button' });

    const disabledDom = setupRenameDom({
      initialTitle: 'Example Project Chat',
      saveDisabled: true,
    });
    const disabledRes = await renameCurrentChat('[TRANSFERRED] ');
    expect(disabledRes).toEqual({ status: 'failed', reason: 'save-disabled' });
    expect(disabledDom.getCancelSpy()).toHaveBeenCalledTimes(1);
    expect(document.querySelector('mat-dialog-container')).toBeNull();
  });

  it('returns aborted immediately when AbortSignal is already aborted', async () => {
    setupRenameDom({ initialTitle: 'Example Project Chat' });
    const ac = new AbortController();
    ac.abort();

    const res = await renameCurrentChat('[TRANSFERRED] ', ac.signal);
    expect(res).toEqual({ status: 'skipped', reason: 'aborted' });
    expect(document.querySelector('mat-dialog-container')).toBeNull();
  });
});
