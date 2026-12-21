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
