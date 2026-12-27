import { STORAGE_KEYS, type PluginRegistryEntry } from '../core/types';
import { clearChildren, h } from '../core/ui/dom';

export const AI_STUDIO_ORIGIN_PATTERN = 'https://aistudio.google.com/*';

let renderSeq = 0;
let writeQueue: Promise<void> = Promise.resolve();

function enqueueToggleWrite(pluginId: string, checked: boolean): Promise<void> {
  const next = writeQueue
    .catch(() => undefined)
    .then(async () => {
      const latest = await chrome.storage.local.get(STORAGE_KEYS.ENABLED_MAP);
      const curMap =
        (latest[STORAGE_KEYS.ENABLED_MAP] as Record<string, boolean> | undefined) ?? {};
      const nextMap: Record<string, boolean> = { ...curMap, [pluginId]: checked };
      await chrome.storage.local.set({
        [STORAGE_KEYS.ENABLED_MAP]: nextMap,
      });
      await notifyAiStudioTabs(nextMap);
    });
  writeQueue = next;
  return next;
}

async function notifyAiStudioTabs(enabledMap: Record<string, boolean>): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.tabs?.query) return;
  try {
    const tabs = await chrome.tabs.query({ url: AI_STUDIO_ORIGIN_PATTERN });
    await Promise.all(
      tabs.map(async (tab) => {
        if (tab.id === undefined) return;
        try {
          await chrome.tabs.sendMessage(tab.id, {
            type: 'aispp:sync-enabled',
            enabledMap,
          });
        } catch {
          // Tab may not have content script ready yet; chrome.storage.onChanged covers it too
        }
      })
    );
  } catch {
    // Gracefully ignore when tabs query is unavailable
  }
}

/**
 * Checks whether the extension currently holds `host_permissions` for Google AI Studio.
 * - On Chrome (auto-granted on install) and Firefox (once granted): renders nothing extra.
 * - On Firefox MV3 before grant: renders a compact banner with a 1-click grant button
 *   calling `chrome.permissions.request(...)` synchronously inside the click handler
 *   to satisfy Firefox user-gesture rules.
 */
export async function checkAndRenderPermissionBanner(
  slotEl: HTMLElement | null = document.getElementById('permission-banner-slot')
): Promise<boolean> {
  if (!slotEl) return true;

  if (typeof chrome === 'undefined' || typeof chrome.permissions?.contains !== 'function') {
    clearChildren(slotEl);
    slotEl.hidden = true;
    return true;
  }

  let hasAccess = true;
  try {
    hasAccess = Boolean(
      await chrome.permissions.contains({ origins: [AI_STUDIO_ORIGIN_PATTERN] })
    );
  } catch {
    hasAccess = true;
  }

  clearChildren(slotEl);
  if (hasAccess) {
    slotEl.hidden = true;
    return true;
  }

  const grantBtn = h(
    'button',
    {
      type: 'button',
      id: 'grant-aistudio-access-btn',
      className: 'pp-btn pp-btn-primary pp-perm-btn',
      onClick: () => {
        if (typeof chrome === 'undefined' || typeof chrome.permissions?.request !== 'function') {
          return;
        }
        // Must invoke chrome.permissions.request synchronously inside the click handler
        // (zero awaits before it) to preserve Firefox MV3 user-gesture activation.
        let reqPromise: Promise<boolean>;
        try {
          reqPromise = chrome.permissions.request({ origins: [AI_STUDIO_ORIGIN_PATTERN] });
        } catch {
          return;
        }
        void Promise.resolve(reqPromise)
          .then((granted) => {
            if (!granted) return;
            clearChildren(slotEl);
            slotEl.appendChild(
              h(
                'div',
                { className: 'pp-perm-granted', role: 'status' },
                'AI Studio access granted. Reload any open AI Studio tab to activate Powerpack.'
              )
            );
            slotEl.hidden = false;
            void renderPopup();
          })
          .catch(() => {
            // Keep banner visible if permission prompt was dismissed or failed
          });
      },
    },
    'Grant AI Studio Access'
  );

  const banner = h(
    'section',
    { className: 'pp-perm-banner', role: 'alert', 'aria-label': 'Site access required' },
    h(
      'div',
      { className: 'pp-perm-text' },
      'Site access for aistudio.google.com is not enabled yet. Grant access so Powerpack can run on Google AI Studio.'
    ),
    grantBtn
  );

  slotEl.appendChild(banner);
  slotEl.hidden = false;
  return false;
}

export async function renderPopup(): Promise<void> {
  const listEl = document.getElementById('plugin-list');
  if (!listEl) return;
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;

  const seq = ++renderSeq;
  const data = await chrome.storage.local.get([STORAGE_KEYS.REGISTRY, STORAGE_KEYS.ENABLED_MAP]);
  if (seq !== renderSeq) return;

  const storedRegistry = data[STORAGE_KEYS.REGISTRY] as PluginRegistryEntry[] | undefined;
  const registry =
    Array.isArray(storedRegistry) && storedRegistry.length > 0
      ? [...storedRegistry].sort((a, b) => a.order - b.order)
      : [];

  const enabledMap =
    (data[STORAGE_KEYS.ENABLED_MAP] as Record<string, boolean> | undefined) ?? {};

  clearChildren(listEl);

  if (registry.length === 0) {
    listEl.appendChild(
      h(
        'div',
        { className: 'pp-status-hint' },
        'Open Google AI Studio once to discover installed plugins.'
      )
    );
    return;
  }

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
      onChange: (e: Event) => {
        const input = e.target as HTMLInputElement;
        const checked = input.checked;
        input.setAttribute('aria-checked', String(checked));
        void enqueueToggleWrite(entry.id, checked);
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
  if (typeof document === 'undefined' || !document.getElementById('plugin-list')) return;
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;

  await Promise.all([checkAndRenderPermissionBanner(), renderPopup()]);

  if (chrome.storage?.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      if (changes[STORAGE_KEYS.REGISTRY] || changes[STORAGE_KEYS.ENABLED_MAP]) {
        void renderPopup();
      }
    });
  }

  const openDrawerBtn = document.getElementById('open-drawer-btn') as HTMLButtonElement | null;
  if (openDrawerBtn) {
    openDrawerBtn.addEventListener('click', async () => {
      try {
        await writeQueue;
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
