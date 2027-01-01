export type ChildNodeInput =
  | Node
  | string
  | number
  | boolean
  | null
  | undefined
  | ChildNodeInput[];

export interface ElementProps {
  className?: string;
  id?: string;
  style?: Partial<CSSStyleDeclaration>;
  dataset?: Record<string, string>;
  value?: string | number;
  checked?: boolean;
  disabled?: boolean;
  selected?: boolean;
  autofocus?: boolean;
  tabIndex?: number;
  [key: string]: unknown;
}

/**
 * Pure DOM builder — zero innerHTML usage so it is 100% Trusted Types CSP compliant.
 */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props?: ElementProps | null,
  ...children: ChildNodeInput[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  let deferredValue: string | number | undefined;
  let hasDeferredValue = false;

  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v === null || v === undefined || v === false) continue;

      if (k === 'className') {
        node.className = String(v);
      } else if (k === 'style' && typeof v === 'object') {
        Object.assign(node.style, v);
      } else if (k === 'dataset' && typeof v === 'object') {
        for (const [dk, dv] of Object.entries(v as Record<string, string>)) {
          node.dataset[dk] = dv;
        }
      } else if (k.startsWith('on') && typeof v === 'function') {
        node.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
      } else if (k === 'value' && 'value' in node) {
        deferredValue = v as string | number;
        hasDeferredValue = true;
      } else if (k === 'checked' && 'checked' in node) {
        (node as unknown as HTMLInputElement).checked = Boolean(v);
      } else if (k === 'disabled' && 'disabled' in node) {
        (node as unknown as HTMLButtonElement).disabled = Boolean(v);
      } else if (k === 'selected' && 'selected' in node) {
        (node as unknown as HTMLOptionElement).selected = Boolean(v);
      } else if (k === 'autofocus') {
        node.setAttribute('autofocus', '');
      } else if (k === 'tabIndex') {
        node.tabIndex = Number(v);
      } else if (v === true) {
        node.setAttribute(k, '');
      } else {
        node.setAttribute(k, String(v));
      }
    }
  }

  appendChildren(node, children);

  if (hasDeferredValue) {
    (node as unknown as HTMLInputElement).value = String(deferredValue);
  }

  return node;
}

function appendChildren(parent: HTMLElement, children: ChildNodeInput[]): void {
  for (const child of children) {
    if (child === null || child === undefined || child === false || child === true) continue;
    if (Array.isArray(child)) {
      appendChildren(parent, child);
    } else if (typeof child === 'string' || typeof child === 'number') {
      parent.appendChild(document.createTextNode(String(child)));
    } else {
      parent.appendChild(child);
    }
  }
}

export function clearChildren(node: Element): void {
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

/**
 * Returns true if the given DOM node is an editable form control (`<input>`, `<textarea>`,
 * `<select>`) or a contenteditable host. Handles both live browsers (`isContentEditable`)
 * and test environments like jsdom (`contenteditable` attribute).
 */
export function isEditableElement(node: unknown): boolean {
  if (!node || typeof node !== 'object') return false;
  const el = node as Partial<HTMLElement>;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  if (el.isContentEditable === true) {
    return true;
  }
  if (typeof el.getAttribute === 'function') {
    const ce = el.getAttribute('contenteditable');
    if (ce !== null && ce.toLowerCase() !== 'false') {
      return true;
    }
  }
  return false;
}

/**
 * Returns true when an event originated inside an editable element (`<input>`, `<textarea>`,
 * `<select>`, or `[contenteditable]`), walking `event.composedPath()` so editable controls
 * nested inside Shadow DOM roots are always detected even from `window`/`document` listeners.
 */
export function isEditableEventTarget(e: Event): boolean {
  const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
  const candidates: EventTarget[] = path.length > 0 ? path : e.target ? [e.target] : [];

  let blockedContentEditable = false;
  for (const node of candidates) {
    if (!node || typeof node !== 'object') continue;
    const el = node as Partial<HTMLElement>;
    const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
      return true;
    }
    if (!blockedContentEditable) {
      if (el.isContentEditable === true) {
        return true;
      }
      if (typeof el.getAttribute === 'function') {
        const ce = el.getAttribute('contenteditable');
        if (ce !== null) {
          if (ce.toLowerCase() === 'false') {
            blockedContentEditable = true;
          } else {
            return true;
          }
        }
      }
    }
  }

  if (path.length === 0 && e.target instanceof Node) {
    let cur: Element | null =
      e.target instanceof Element ? e.target : e.target.parentElement;
    let blocked = false;
    while (cur) {
      const tag = cur.tagName.toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
      if (!blocked) {
        if ((cur as HTMLElement).isContentEditable === true) return true;
        const ce = cur.getAttribute('contenteditable');
        if (ce !== null) {
          if (ce.toLowerCase() === 'false') {
            blocked = true;
          } else {
            return true;
          }
        }
      }
      cur = cur.parentElement;
    }
  }

  return false;
}

/**
 * Returns true if the event originated inside an open `<dialog>` or visible dialog/modal
 * overlay (`role="dialog"`, `role="alertdialog"`, or `aria-modal="true"`) within `stopAt`.
 */
export function isInsideOpenDialogOrModal(e: Event, stopAt?: EventTarget): boolean {
  const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
  const candidates: EventTarget[] = path.length > 0 ? path : e.target ? [e.target] : [];

  for (const node of candidates) {
    if (stopAt && node === stopAt) break;
    if (!node || typeof node !== 'object') continue;
    const el = node as Partial<HTMLElement>;
    const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
    if (tag === 'DIALOG') {
      const dlg = el as HTMLDialogElement;
      if (dlg.open || (typeof dlg.hasAttribute === 'function' && dlg.hasAttribute('open'))) {
        return true;
      }
    }
    if (typeof el.getAttribute === 'function') {
      const role = el.getAttribute('role');
      const isModalRole =
        role === 'dialog' || role === 'alertdialog' || el.getAttribute('aria-modal') === 'true';
      if (isModalRole && !(el as HTMLElement).hidden && el.getAttribute('hidden') === null) {
        return true;
      }
    }
  }

  if (path.length === 0 && e.target instanceof Node) {
    let cur: Element | null =
      e.target instanceof Element ? e.target : e.target.parentElement;
    while (cur && cur !== stopAt) {
      const tag = cur.tagName.toUpperCase();
      if (tag === 'DIALOG' && ((cur as HTMLDialogElement).open || cur.hasAttribute('open'))) {
        return true;
      }
      const role = cur.getAttribute('role');
      if (
        (role === 'dialog' || role === 'alertdialog' || cur.getAttribute('aria-modal') === 'true') &&
        !(cur as HTMLElement).hidden &&
        !cur.hasAttribute('hidden')
      ) {
        return true;
      }
      cur = cur.parentElement;
    }
  }

  return false;
}

/**
 * Stops `keydown`, `keyup`, and `keypress` events originating inside editable controls or open
 * `<dialog>` / modal overlays within a Shadow Root from bubbling out to `document` / `window`
 * (where Chrome retargets `event.target` to the Shadow host `<div>`, triggering host-page global
 * shortcuts). Does NOT call `preventDefault()` so native typing and local dialog shortcuts work.
 */
export function attachShadowKeyboardIsolation(shadow: ShadowRoot): () => void {
  const isolate = (e: Event): void => {
    if (isEditableEventTarget(e) || isInsideOpenDialogOrModal(e, shadow)) {
      e.stopPropagation();
    }
  };
  shadow.addEventListener('keydown', isolate);
  shadow.addEventListener('keyup', isolate);
  shadow.addEventListener('keypress', isolate);
  return () => {
    shadow.removeEventListener('keydown', isolate);
    shadow.removeEventListener('keyup', isolate);
    shadow.removeEventListener('keypress', isolate);
  };
}
