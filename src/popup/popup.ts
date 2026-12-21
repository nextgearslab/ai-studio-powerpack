import { STORAGE_KEYS, type PluginRegistryEntry } from '../core/types';
import { clearChildren, h } from '../core/ui/dom';

// Lightweight fallback metadata ONLY used if popup is opened before AI Studio has ever booted once.
// Once AI Studio loads, `content.ts` persists the live auto-discovered `aispp:registry` list.
const INITIAL_FALLBACK_REGISTRY: PluginRegistryEntry[] = [
  {
    id: 'config-save',
    name: 'Config Save',
    description: 'Auto-saves and restores model, thinking level, and tool toggles.',
    icon: '💾',
    order: 10,
    defaultEnabled: true,
  },
  {
    id: 'draft-guard',
    name: 'Draft Guard',
    description: 'Preserves unsent prompt drafts per chat and across new tabs.',
    icon: '📝',
    order: 20,
    defaultEnabled: true,
  },
  {
    id: 'real-links',
    name: 'Real Sidebar Links',
    description: 'Native <a> sidebar overlays with self-learning routes.',
    icon: '🔗',
    order: 30,
    defaultEnabled: true,
  },
  {
    id: 'no-idle-fx',
    name: 'No Idle FX',
    description: 'Disables seasonal frost and idle prompt-box animations.',
    icon: '❄️',
    order: 40,
    defaultEnabled: true,
  },
  {
    id: 'usage-meter',
    name: 'Usage Meter',
    description: 'Live token tracker, Pacific reset meter, and learned daily caps.',
    icon: '📊',
    order: 50,
    defaultEnabled: true,
  },
  {
    id: 'voice-chat',
    name: 'Voice Chat',
    description: 'Hands-free speechSynthesis TTS + mic loop.',
    icon: '🎙️',
    order: 60,
    defaultEnabled: false,
  },
];

async function renderPopup(): Promise<void> {
  const listEl = document.getElementById('plugin-list');
  if (!listEl) return;

  const data = await chrome.storage.local.get([STORAGE_KEYS.REGISTRY, STORAGE_KEYS.ENABLED_MAP]);
  const storedRegistry = data[STORAGE_KEYS.REGISTRY] as PluginRegistryEntry[] | undefined;
  const registry =
    Array.isArray(storedRegistry) && storedRegistry.length > 0
      ? [...storedRegistry].sort((a, b) => a.order - b.order)
      : INITIAL_FALLBACK_REGISTRY;

  const enabledMap =
    (data[STORAGE_KEYS.ENABLED_MAP] as Record<string, boolean> | undefined) ?? {};

  clearChildren(listEl);

  for (const entry of registry) {
    const isEnabled =
      typeof enabledMap[entry.id] === 'boolean' ? enabledMap[entry.id] : entry.defaultEnabled;

    const toggle = h('input', {
      type: 'checkbox',
      role: 'switch',
      className: 'pp-switch',
      checked: isEnabled,
      'aria-checked': String(isEnabled),
      'aria-label': `Toggle ${entry.name}`,
      onChange: async (e: Event) => {
        const checked = (e.target as HTMLInputElement).checked;
        const latest = await chrome.storage.local.get(STORAGE_KEYS.ENABLED_MAP);
        const curMap =
          (latest[STORAGE_KEYS.ENABLED_MAP] as Record<string, boolean> | undefined) ?? {};
        await chrome.storage.local.set({
          [STORAGE_KEYS.ENABLED_MAP]: { ...curMap, [entry.id]: checked },
        });
      },
    });

    const row = h(
      'div',
      { className: 'pp-item' },
      h(
        'div',
        { className: 'pp-item-meta' },
        h(
          'div',
          { className: 'pp-item-name' },
          entry.icon ? h('span', { 'aria-hidden': 'true' }, entry.icon) : null,
          h('span', {}, entry.name)
        ),
        h('div', { className: 'pp-item-desc' }, entry.description)
      ),
      toggle
    );

    listEl.appendChild(row);
  }
}

async function initPopup(): Promise<void> {
  await renderPopup();

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes[STORAGE_KEYS.REGISTRY] || changes[STORAGE_KEYS.ENABLED_MAP]) {
      void renderPopup();
    }
  });

  const openDrawerBtn = document.getElementById('open-drawer-btn') as HTMLButtonElement | null;
  if (openDrawerBtn) {
    openDrawerBtn.addEventListener('click', async () => {
      try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (tab?.id !== undefined) {
          await chrome.tabs.sendMessage(tab.id, { type: 'aispp:open-drawer' });
          window.close();
          return;
        }
      } catch {
        // Gracefully ignore when active tab is not https://aistudio.google.com/*
      }
      openDrawerBtn.textContent = 'Open AI Studio first →';
      window.setTimeout(() => {
        openDrawerBtn.textContent = 'Open Settings Drawer';
      }, 1800);
    });
  }
}

void initPopup();
