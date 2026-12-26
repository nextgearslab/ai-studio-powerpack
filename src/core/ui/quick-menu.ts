import type { QuickActionDef, QuickMenuPrefs } from '../types';
import { clearChildren, h } from './dom';
import {
  COMMAND_PALETTE_ACTION_ID,
  buildCustomizeMenuSections,
  buildQuickMenuModel,
  moveAction,
  resetQuickMenuPrefs,
  toggleHideAction,
  togglePinAction,
} from './quick-menu-logic';

export interface RenderQuickMenuOptions {
  container: HTMLElement;
  actions: readonly QuickActionDef[];
  prefs: QuickMenuPrefs;
  customizeMode: boolean;
  onOpenCommandPalette: (() => void) | null;
  onRunAction: (def: QuickActionDef) => void;
  onToggleCustomizeMode: (nextMode: boolean) => void;
  onUpdatePrefs: (nextPrefs: QuickMenuPrefs) => void;
}

function renderActionButton(
  def: QuickActionDef,
  onClick: () => void
): HTMLButtonElement {
  return h(
    'button',
    {
      type: 'button',
      role: 'menuitem',
      className: 'aispp-quick-item',
      tabIndex: -1,
      onClick,
    },
    def.icon
      ? h('span', { className: 'aispp-quick-item-icon', 'aria-hidden': 'true' }, def.icon)
      : null,
    h('span', { className: 'aispp-quick-item-label' }, def.label),
    def.shortcut ? h('kbd', { className: 'aispp-quick-item-kbd' }, def.shortcut) : null
  );
}

export function renderQuickMenuPopover(opts: RenderQuickMenuOptions): void {
  const {
    container,
    actions,
    prefs,
    customizeMode,
    onOpenCommandPalette,
    onRunAction,
    onToggleCustomizeMode,
    onUpdatePrefs,
  } = opts;

  const prevBody = container.querySelector<HTMLElement>('.aispp-quick-body');
  const prevScrollTop = prevBody ? prevBody.scrollTop : 0;

  clearChildren(container);
  container.classList.toggle('is-customizing', customizeMode);

  if (customizeMode) {
    renderCustomizeView(container, actions, prefs, onToggleCustomizeMode, onUpdatePrefs);
  } else {
    renderNormalView(
      container,
      actions,
      prefs,
      onOpenCommandPalette,
      onRunAction,
      onToggleCustomizeMode
    );
  }

  const nextBody = container.querySelector<HTMLElement>('.aispp-quick-body');
  if (nextBody && prevScrollTop > 0) {
    nextBody.scrollTop = prevScrollTop;
  }
}

function renderNormalView(
  container: HTMLElement,
  actions: readonly QuickActionDef[],
  prefs: QuickMenuPrefs,
  onOpenCommandPalette: (() => void) | null,
  onRunAction: (def: QuickActionDef) => void,
  onToggleCustomizeMode: (nextMode: boolean) => void
): void {
  const commandPaletteDef: QuickActionDef | null = onOpenCommandPalette
    ? {
        id: COMMAND_PALETTE_ACTION_ID,
        label: 'Command Palette',
        icon: '⌘',
        shortcut: 'Alt+K',
        onClick: onOpenCommandPalette,
      }
    : null;

  const model = buildQuickMenuModel(actions, prefs, commandPaletteDef);
  const hasMenuEligibleActions = actions.some(
    (def) => !def.paletteOnly && def.id !== COMMAND_PALETTE_ACTION_ID
  );

  if (model.commandPalette) {
    const paletteAction = model.commandPalette;
    const topWrap = h(
      'div',
      { className: 'aispp-quick-top' },
      renderActionButton(paletteAction, () => onRunAction(paletteAction))
    );
    container.appendChild(topWrap);

    if (model.pinned.length > 0 || model.sections.length > 0 || model.hiddenCount > 0) {
      container.appendChild(
        h('div', { className: 'aispp-quick-divider', role: 'separator' })
      );
    }
  }

  const body = h('div', { className: 'aispp-quick-body' });
  let renderedSections = 0;

  if (model.pinned.length > 0) {
    body.appendChild(
      h('div', { className: 'aispp-quick-section-label', role: 'presentation' }, 'Pinned')
    );
    for (const def of model.pinned) {
      body.appendChild(renderActionButton(def, () => onRunAction(def)));
    }
    renderedSections++;
  }

  for (const section of model.sections) {
    if (renderedSections > 0) {
      body.appendChild(h('div', { className: 'aispp-quick-divider', role: 'separator' }));
    }
    body.appendChild(
      h('div', { className: 'aispp-quick-section-label', role: 'presentation' }, section.label)
    );
    for (const def of section.items) {
      body.appendChild(renderActionButton(def, () => onRunAction(def)));
    }
    renderedSections++;
  }

  if (renderedSections === 0 && model.hiddenCount > 0) {
    body.appendChild(
      h(
        'div',
        { className: 'aispp-quick-empty-hint' },
        'All quick actions are hidden. Click Customize to restore.'
      )
    );
  }

  if (body.childNodes.length > 0) {
    container.appendChild(body);
  }

  if (hasMenuEligibleActions) {
    const footer = h(
      'div',
      { className: 'aispp-quick-footer' },
      model.hiddenCount > 0
        ? h(
            'span',
            { className: 'aispp-quick-hidden-count' },
            `${model.hiddenCount} hidden`
          )
        : h('span', { className: 'aispp-quick-hidden-count' }, ''),
      h(
        'button',
        {
          type: 'button',
          className: 'aispp-quick-footer-btn',
          onClick: (e: Event) => {
            e.stopPropagation();
            onToggleCustomizeMode(true);
          },
        },
        '⚙ Customize'
      )
    );
    container.appendChild(footer);
  }
}

function renderCustomizeView(
  container: HTMLElement,
  actions: readonly QuickActionDef[],
  prefs: QuickMenuPrefs,
  onToggleCustomizeMode: (nextMode: boolean) => void,
  onUpdatePrefs: (nextPrefs: QuickMenuPrefs) => void
): void {
  container.appendChild(
    h(
      'div',
      { className: 'aispp-quick-custom-head' },
      h('div', { className: 'aispp-quick-custom-title' }, 'Customize Quick Menu'),
      h(
        'div',
        { className: 'aispp-quick-custom-hint' },
        'Hidden items remain available in Alt+K Command Palette.'
      )
    )
  );

  const sections = buildCustomizeMenuSections(actions, prefs);
  const body = h('div', { className: 'aispp-quick-body' });

  sections.forEach((section, secIdx) => {
    if (secIdx > 0) {
      body.appendChild(h('div', { className: 'aispp-quick-divider', role: 'separator' }));
    }
    body.appendChild(
      h('div', { className: 'aispp-quick-section-label', role: 'presentation' }, section.label)
    );

    const groupIds = section.items.map((entry) => entry.action.id);

    section.items.forEach((entry, idx) => {
      const { action, pinned, hidden } = entry;
      const row = h(
        'div',
        {
          className: `aispp-quick-custom-row${hidden ? ' is-hidden' : ''}`,
          dataset: { actionId: action.id },
        },
        action.icon
          ? h('span', { className: 'aispp-quick-item-icon', 'aria-hidden': 'true' }, action.icon)
          : null,
        h(
          'span',
          {
            className: 'aispp-quick-custom-label',
            title: action.label,
          },
          action.label
        ),
        h(
          'div',
          { className: 'aispp-quick-custom-controls' },
          h(
            'button',
            {
              type: 'button',
              className: `aispp-quick-ctrl-btn${pinned ? ' is-pinned' : ''}`,
              title: pinned ? 'Unpin from top' : 'Pin to top',
              'aria-label': `${pinned ? 'Unpin' : 'Pin'} ${action.label}`,
              'aria-pressed': String(pinned),
              onClick: (e: Event) => {
                e.stopPropagation();
                onUpdatePrefs(togglePinAction(prefs, action.id));
              },
            },
            pinned ? '★' : '☆'
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'aispp-quick-ctrl-btn',
              title: 'Move up',
              'aria-label': `Move ${action.label} up`,
              disabled: idx === 0,
              onClick: (e: Event) => {
                e.stopPropagation();
                onUpdatePrefs(moveAction(prefs, action.id, 'up', groupIds));
              },
            },
            '↑'
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'aispp-quick-ctrl-btn',
              title: 'Move down',
              'aria-label': `Move ${action.label} down`,
              disabled: idx === section.items.length - 1,
              onClick: (e: Event) => {
                e.stopPropagation();
                onUpdatePrefs(moveAction(prefs, action.id, 'down', groupIds));
              },
            },
            '↓'
          ),
          h(
            'button',
            {
              type: 'button',
              className: `aispp-quick-ctrl-btn aispp-quick-ctrl-toggle${hidden ? ' is-active' : ''}`,
              title: hidden ? 'Show in quick menu' : 'Hide from quick menu',
              'aria-label': `${hidden ? 'Show' : 'Hide'} ${action.label}`,
              'aria-pressed': String(hidden),
              onClick: (e: Event) => {
                e.stopPropagation();
                onUpdatePrefs(toggleHideAction(prefs, action.id));
              },
            },
            hidden ? 'Show' : 'Hide'
          )
        )
      );
      body.appendChild(row);
    });
  });

  if (sections.length === 0) {
    body.appendChild(
      h('div', { className: 'aispp-quick-empty-hint' }, 'No plugin actions registered.')
    );
  }

  container.appendChild(body);

  const footer = h(
    'div',
    { className: 'aispp-quick-footer' },
    h(
      'button',
      {
        type: 'button',
        className: 'aispp-quick-footer-btn',
        onClick: (e: Event) => {
          e.stopPropagation();
          onUpdatePrefs(resetQuickMenuPrefs());
        },
      },
      'Reset Default'
    ),
    h(
      'button',
      {
        type: 'button',
        className: 'aispp-quick-footer-btn is-primary',
        onClick: (e: Event) => {
          e.stopPropagation();
          onToggleCustomizeMode(false);
        },
      },
      'Done'
    )
  );
  container.appendChild(footer);
}
