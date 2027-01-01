import { h } from '../../core/ui/dom';
import type {
  LibraryElements,
  LibraryRowBadgeCallbacks,
  LibraryRowBadgeSpec,
  LibraryRowExternalLinkSpec,
  LibraryRowInfo,
  LibraryRowMetaItem,
  LibraryRowPinCallbacks,
  LibraryRowPinSpec,
  LibraryRowTagButtonCallbacks,
  LibraryRowTagButtonSpec,
  LibraryRowTagSummarySpec,
  LibraryRowUpdatedSpec,
} from './types';

export const LIBRARY_ROW_HIDDEN_ATTR = 'data-aispp-history-hidden';
export const LIBRARY_TOOLBAR_ATTR = 'data-aispp-library-toolbar';
export const LIBRARY_BADGES_ATTR = 'data-aispp-history-badges';
export const LIBRARY_STYLE_ATTR = 'data-aispp-history-style';
export const LIBRARY_BUCKET_HEADER_ATTR = 'data-aispp-bucket-header';
export const LIBRARY_COMPACT_ATTR = 'data-aispp-library-compact';
export const LIBRARY_UPDATED_ENHANCED_ATTR = 'data-aispp-updated-enhanced';
export const LIBRARY_UPDATED_DISPLAY_ATTR = 'data-aispp-updated-display';
export const LIBRARY_NATIVE_UPDATED_ATTR = 'data-aispp-native-updated';
export const LIBRARY_ROW_META_ATTR = 'data-aispp-row-meta';
export const LIBRARY_PIN_BTN_ATTR = 'data-aispp-pin-btn';
export const LIBRARY_PIN_CELL_ATTR = 'data-aispp-pin-cell';
export const LIBRARY_PIN_HEADER_ATTR = 'data-aispp-pin-header';
export const LIBRARY_PIN_COL_ATTR = 'data-aispp-pin-col';
export const LIBRARY_PIN_WRAP_ATTR = 'data-aispp-pin-wrap';
export const LIBRARY_TAG_BTN_ATTR = 'data-aispp-tag-btn';
export const LIBRARY_TAG_CELL_ATTR = 'data-aispp-tag-cell';
export const LIBRARY_TAG_HEADER_ATTR = 'data-aispp-tag-header';
export const LIBRARY_TAG_COL_ATTR = 'data-aispp-tag-col';

const LIBRARY_ROUTE_RE = /^\/(?:u\/\d+\/)?(?:app\/)?library\/?$/i;

const RESERVED_PROMPT_SLUGS = new Set([
  'new_chat',
  'new-chat',
  'new',
  'library',
  'history',
  'shared',
  'gallery',
  'templates',
  'create',
  'import',
  'settings',
  'prompts',
]);

const DATE_OR_TIME_RE =
  /\b(?:just now|moments?\s+ago|today|yesterday|(?:an?|one|\d+)\s*(?:s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|wk|wks|week|weeks|mo|mos|month|months|y|yr|yrs|year|years)\s+ago|jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)\b|\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b|\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}:\d{2}\s*(?:am|pm)?\b/i;

const LIBRARY_PAGE_CSS = `
[${LIBRARY_TOOLBAR_ATTR}="1"] {
  display: block;
  position: relative;
  left: 50%;
  transform: translateX(-50%);
  align-self: flex-start;
  width: max-content;
  min-width: 100%;
  max-width: min(1160px, calc(100vw - 64px));
  margin: 0 0 12px 0;
  box-sizing: border-box;
}

@media (max-width: 960px) {
  [${LIBRARY_TOOLBAR_ATTR}="1"] {
    position: static;
    left: auto;
    transform: none;
    align-self: stretch;
    width: 100%;
    min-width: 0;
    max-width: 100%;
  }
}

[${LIBRARY_ROW_HIDDEN_ATTR}="true"] {
  display: none !important;
}

[${LIBRARY_BADGES_ATTR}="1"] {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-left: 8px;
  vertical-align: middle;
  flex-shrink: 0;
  font-family: 'Google Sans', Roboto, system-ui, -apple-system, sans-serif;
  line-height: 1;
}

.aispp-lib-pin-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  line-height: 1;
  padding: 2px 5px;
  border-radius: 999px;
  background: rgba(253, 214, 99, 0.14);
  border: 1px solid rgba(253, 214, 99, 0.42);
  color: inherit;
  user-select: none;
}

.aispp-lib-chain-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid rgba(138, 180, 248, 0.5);
  background: rgba(138, 180, 248, 0.15);
  color: #8ab4f8;
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.3;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}

.aispp-lib-chain-btn:hover {
  background: rgba(138, 180, 248, 0.28);
  border-color: rgba(138, 180, 248, 0.85);
}

.aispp-lib-chain-btn.is-og {
  color: #ddd6fe;
  border-color: rgba(167, 139, 250, 0.48);
  background: rgba(167, 139, 250, 0.16);
}

.aispp-lib-chain-btn.is-og:hover {
  background: rgba(167, 139, 250, 0.28);
  border-color: rgba(167, 139, 250, 0.82);
}

.aispp-lib-chain-btn.is-latest {
  color: #81c995;
  border-color: rgba(129, 201, 149, 0.48);
  background: rgba(129, 201, 149, 0.15);
}

.aispp-lib-chain-btn.is-latest:hover {
  background: rgba(129, 201, 149, 0.26);
  border-color: rgba(129, 201, 149, 0.82);
}

.aispp-lib-chain-btn.is-step {
  color: #c4c7c5;
  border-color: rgba(154, 160, 166, 0.44);
  background: rgba(154, 160, 166, 0.13);
}

.aispp-lib-chain-btn.is-step:hover {
  color: #e8eaed;
  background: rgba(138, 180, 248, 0.2);
  border-color: rgba(138, 180, 248, 0.6);
}

.aispp-lib-chain-meta {
  font-size: 11px;
  font-weight: 500;
  color: rgba(154, 160, 166, 0.88);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  user-select: none;
}

.aispp-lib-chain-custom-name {
  display: inline-block;
  max-width: 132px;
  font-size: 11px;
  font-weight: 500;
  color: rgba(154, 160, 166, 0.84);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  vertical-align: middle;
  user-select: none;
}

.aispp-lib-chain-btn:focus-visible,
.aispp-lib-link-btn:focus-visible {
  outline: 2px solid #8ab4f8;
  outline-offset: 2px;
}

.aispp-lib-archived-pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px solid rgba(154, 160, 166, 0.34);
  background: rgba(154, 160, 166, 0.12);
  color: rgba(154, 160, 166, 0.92);
  font-size: 10.5px;
  font-weight: 500;
  line-height: 1.3;
  white-space: nowrap;
  user-select: none;
}

.aispp-lib-link-btn {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px solid rgba(154, 160, 166, 0.38);
  background: transparent;
  color: inherit;
  opacity: 0.78;
  font-family: inherit;
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1.3;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.14s ease, border-color 0.14s ease, opacity 0.14s ease;
}

.aispp-lib-link-btn:hover {
  opacity: 1;
  background: rgba(138, 180, 248, 0.16);
  border-color: rgba(138, 180, 248, 0.55);
}

/* Time-bucket section dividers (zero <tr> reparenting, zero column shift) */
tr.aispp-lib-bucket-start,
tr.aispp-lib-bucket-start > td {
  scroll-margin-top: 72px;
}

tr.aispp-lib-bucket-start > td {
  border-top: 1px solid rgba(138, 180, 248, 0.28) !important;
  padding-top: 26px !important;
  vertical-align: bottom;
}

tr.aispp-lib-bucket-start.aispp-lib-bucket-first > td {
  border-top-color: rgba(138, 180, 248, 0.14) !important;
}

tr.aispp-lib-bucket-start > td[${LIBRARY_BUCKET_HEADER_ATTR}] {
  position: relative;
  overflow: visible;
}

tr.aispp-lib-bucket-start > td[${LIBRARY_BUCKET_HEADER_ATTR}]::before {
  content: attr(${LIBRARY_BUCKET_HEADER_ATTR});
  position: absolute;
  top: 6px;
  left: 16px;
  font-family: 'Google Sans', Roboto, system-ui, -apple-system, sans-serif;
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: #8ab4f8;
  line-height: 1;
  white-space: nowrap;
  pointer-events: none;
  user-select: none;
}

/* Unclip Updated column header and cells so 2-line dates never truncate mid-character */
th.mat-column-updated,
td.mat-column-updated,
th.mat-column-lastModified,
td.mat-column-lastModified,
th.mat-column-last_modified,
td.mat-column-last_modified,
th.mat-column-modified,
td.mat-column-modified,
th.mat-column-date,
td.mat-column-date,
td[${LIBRARY_UPDATED_ENHANCED_ATTR}="1"],
td:has([${LIBRARY_UPDATED_ENHANCED_ATTR}="1"]),
[role="cell"][${LIBRARY_UPDATED_ENHANCED_ATTR}="1"],
[role="cell"]:has([${LIBRARY_UPDATED_ENHANCED_ATTR}="1"]) {
  min-width: 112px !important;
  width: auto !important;
  max-width: none !important;
  overflow: visible !important;
  text-overflow: clip !important;
  white-space: nowrap !important;
  flex-shrink: 0;
  box-sizing: border-box;
}

/* Keep trailing options menu column compact and aligned cleanly when no pin button is mounted */
th.mat-column-options,
td.mat-column-options,
th.mat-column-actions,
td.mat-column-actions,
th.mat-column-menu,
td.mat-column-menu {
  width: 48px;
  min-width: 48px;
  text-align: right;
  white-space: nowrap;
}

/* Widen trailing actions column (col, header, and cells) whenever Pin and/or Tag buttons are mounted
   so Tag, Pin, and AI Studio's native options menu sit side-by-side cleanly with zero clipping */
col[${LIBRARY_PIN_COL_ATTR}="1"],
col[${LIBRARY_TAG_COL_ATTR}="1"] {
  width: 112px !important;
  min-width: 112px !important;
}

col[${LIBRARY_PIN_COL_ATTR}="1"][${LIBRARY_TAG_COL_ATTR}="1"] {
  width: 146px !important;
  min-width: 146px !important;
}

ms-library-table th[${LIBRARY_PIN_HEADER_ATTR}="1"],
ms-library-table td[${LIBRARY_PIN_CELL_ATTR}="1"],
ms-library-table th[${LIBRARY_TAG_HEADER_ATTR}="1"],
ms-library-table td[${LIBRARY_TAG_CELL_ATTR}="1"],
th[${LIBRARY_PIN_HEADER_ATTR}="1"],
td[${LIBRARY_PIN_CELL_ATTR}="1"],
th[${LIBRARY_TAG_HEADER_ATTR}="1"],
td[${LIBRARY_TAG_CELL_ATTR}="1"],
[role="columnheader"][${LIBRARY_PIN_HEADER_ATTR}="1"],
[role="cell"][${LIBRARY_PIN_CELL_ATTR}="1"],
[role="columnheader"][${LIBRARY_TAG_HEADER_ATTR}="1"],
[role="cell"][${LIBRARY_TAG_CELL_ATTR}="1"] {
  width: 112px !important;
  min-width: 112px !important;
  max-width: none !important;
  padding-left: 8px !important;
  padding-right: 12px !important;
  text-align: right !important;
  white-space: nowrap !important;
  overflow: visible !important;
  text-overflow: clip !important;
  box-sizing: border-box !important;
}

ms-library-table th[${LIBRARY_PIN_HEADER_ATTR}="1"][${LIBRARY_TAG_HEADER_ATTR}="1"],
ms-library-table td[${LIBRARY_PIN_CELL_ATTR}="1"][${LIBRARY_TAG_CELL_ATTR}="1"],
th[${LIBRARY_PIN_HEADER_ATTR}="1"][${LIBRARY_TAG_HEADER_ATTR}="1"],
td[${LIBRARY_PIN_CELL_ATTR}="1"][${LIBRARY_TAG_CELL_ATTR}="1"],
[role="columnheader"][${LIBRARY_PIN_HEADER_ATTR}="1"][${LIBRARY_TAG_HEADER_ATTR}="1"],
[role="cell"][${LIBRARY_PIN_CELL_ATTR}="1"][${LIBRARY_TAG_CELL_ATTR}="1"] {
  width: 146px !important;
  min-width: 146px !important;
}

:not(th)[role="columnheader"][${LIBRARY_PIN_HEADER_ATTR}="1"],
:not(td)[role="cell"][${LIBRARY_PIN_CELL_ATTR}="1"],
:not(th)[role="columnheader"][${LIBRARY_TAG_HEADER_ATTR}="1"],
:not(td)[role="cell"][${LIBRARY_TAG_CELL_ATTR}="1"] {
  flex: 0 0 112px !important;
}

:not(th)[role="columnheader"][${LIBRARY_PIN_HEADER_ATTR}="1"][${LIBRARY_TAG_HEADER_ATTR}="1"],
:not(td)[role="cell"][${LIBRARY_PIN_CELL_ATTR}="1"][${LIBRARY_TAG_CELL_ATTR}="1"] {
  flex: 0 0 146px !important;
}

:not(td)[role="cell"][${LIBRARY_PIN_CELL_ATTR}="1"],
:not(td)[role="cell"][${LIBRARY_TAG_CELL_ATTR}="1"] {
  display: flex !important;
  flex-direction: row !important;
  align-items: center !important;
  justify-content: flex-end !important;
  gap: 8px !important;
}

[${LIBRARY_PIN_WRAP_ATTR}="1"] {
  display: inline-flex !important;
  flex-direction: row !important;
  align-items: center !important;
  justify-content: flex-end !important;
  gap: 8px !important;
  width: auto !important;
  min-width: 0 !important;
  max-width: none !important;
  overflow: visible !important;
  text-overflow: clip !important;
  white-space: nowrap !important;
  vertical-align: middle !important;
}

td[${LIBRARY_PIN_CELL_ATTR}="1"] ms-prompt-options-menu,
[role="cell"][${LIBRARY_PIN_CELL_ATTR}="1"] ms-prompt-options-menu,
td[${LIBRARY_TAG_CELL_ATTR}="1"] ms-prompt-options-menu,
[role="cell"][${LIBRARY_TAG_CELL_ATTR}="1"] ms-prompt-options-menu {
  display: inline-flex !important;
  align-items: center !important;
  justify-content: center !important;
  vertical-align: middle !important;
  width: auto !important;
  min-width: 0 !important;
  max-width: none !important;
  margin: 0 !important;
  overflow: visible !important;
  flex-shrink: 0 !important;
}

.aispp-lib-pin-btn,
.aispp-lib-tag-btn {
  position: static;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  margin: 0 10px 0 0;
  padding: 0;
  border-radius: 999px;
  border: 1px solid transparent;
  background: transparent;
  color: rgba(154, 160, 166, 0.9);
  opacity: 0.28;
  vertical-align: middle;
  cursor: pointer;
  flex-shrink: 0;
  pointer-events: auto;
  box-sizing: border-box;
  transition: opacity 0.14s ease, color 0.14s ease, background 0.14s ease, border-color 0.14s ease;
}

.aispp-lib-tag-btn {
  margin: 0 6px 0 0;
}

:not(td)[role="cell"][${LIBRARY_PIN_CELL_ATTR}="1"] > .aispp-lib-pin-btn,
:not(td)[role="cell"][${LIBRARY_TAG_CELL_ATTR}="1"] > .aispp-lib-tag-btn,
[${LIBRARY_PIN_WRAP_ATTR}="1"] > .aispp-lib-pin-btn,
[${LIBRARY_PIN_WRAP_ATTR}="1"] > .aispp-lib-tag-btn {
  margin-right: 0;
}

.aispp-lib-pin-btn svg,
.aispp-lib-tag-btn svg {
  width: 14px;
  height: 14px;
  display: block;
  pointer-events: none;
}

tr:hover .aispp-lib-pin-btn,
tr:focus-within .aispp-lib-pin-btn,
[role="row"]:hover .aispp-lib-pin-btn,
[role="row"]:focus-within .aispp-lib-pin-btn,
tr:hover .aispp-lib-tag-btn,
tr:focus-within .aispp-lib-tag-btn,
[role="row"]:hover .aispp-lib-tag-btn,
[role="row"]:focus-within .aispp-lib-tag-btn {
  opacity: 0.78;
}

.aispp-lib-pin-btn:hover,
.aispp-lib-tag-btn:hover {
  opacity: 1 !important;
  color: #e8eaed;
  background: rgba(138, 180, 248, 0.16);
  border-color: rgba(138, 180, 248, 0.36);
}

.aispp-lib-pin-btn:focus-visible,
.aispp-lib-tag-btn:focus-visible {
  opacity: 1 !important;
  outline: 2px solid #8ab4f8;
  outline-offset: 2px;
}

.aispp-lib-tag-btn.has-tags,
.aispp-lib-tag-btn.is-open {
  opacity: 0.95 !important;
  color: #8ab4f8;
  background: rgba(138, 180, 248, 0.14);
  border-color: rgba(138, 180, 248, 0.36);
}

.aispp-lib-tag-btn.has-tags:hover,
.aispp-lib-tag-btn.is-open:hover {
  opacity: 1 !important;
  color: #a8c7fa;
  background: rgba(138, 180, 248, 0.24);
  border-color: rgba(138, 180, 248, 0.65);
}

.aispp-lib-pin-btn.is-pinned {
  opacity: 1 !important;
  color: #fdd663;
  background: rgba(253, 214, 99, 0.14);
  border-color: rgba(253, 214, 99, 0.42);
}

.aispp-lib-pin-btn.is-pinned:hover {
  background: rgba(253, 214, 99, 0.24);
  border-color: rgba(253, 214, 99, 0.72);
  color: #fde293;
}

/* Enhanced Updated cell display (hides native text node cleanly without mutating Angular nodes) */
[${LIBRARY_UPDATED_ENHANCED_ATTR}="1"] {
  font-size: 0 !important;
  line-height: 0 !important;
  max-width: none !important;
  overflow: visible !important;
  text-overflow: clip !important;
  white-space: nowrap !important;
}

[${LIBRARY_UPDATED_ENHANCED_ATTR}="1"] > :not([${LIBRARY_UPDATED_DISPLAY_ATTR}="1"]) {
  display: none !important;
}

[${LIBRARY_UPDATED_DISPLAY_ATTR}="1"] {
  display: inline-flex;
  flex-direction: column;
  align-items: flex-start;
  justify-content: center;
  gap: 1px;
  min-width: max-content;
  max-width: none;
  overflow: visible;
  font-family: 'Google Sans', Roboto, system-ui, -apple-system, sans-serif;
  font-size: 12.5px;
  line-height: 1.3;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.aispp-lib-updated-primary,
.aispp-lib-updated-sub {
  white-space: nowrap;
  overflow: visible;
}

.aispp-lib-updated-primary {
  font-weight: 500;
  color: inherit;
}

.aispp-lib-updated-primary.is-estimated {
  opacity: 0.9;
}

.aispp-lib-updated-sub {
  font-size: 11px;
  line-height: 1.2;
  color: rgba(154, 160, 166, 0.85);
}

/* Single-chat inline tracked metadata line */
[${LIBRARY_ROW_META_ATTR}="1"] {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 2px;
  font-family: 'Google Sans', Roboto, system-ui, -apple-system, sans-serif;
  font-size: 11px;
  line-height: 1.3;
  color: rgba(154, 160, 166, 0.88);
  font-variant-numeric: tabular-nums;
}

.aispp-lib-row-meta-item {
  white-space: nowrap;
}

.aispp-lib-row-meta-item.is-note {
  max-width: 260px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.aispp-lib-row-meta-sep {
  opacity: 0.6;
  user-select: none;
}

.aispp-lib-row-tags {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
}

.aispp-lib-tag-chip {
  --aispp-tag-fg: #cbd5e1;
  --aispp-tag-bg: rgba(148, 163, 184, 0.16);
  --aispp-tag-border: rgba(148, 163, 184, 0.4);
  --aispp-tag-dot: #9aa0a6;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 136px;
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid var(--aispp-tag-border);
  background: var(--aispp-tag-bg);
  color: var(--aispp-tag-fg);
  font-family: inherit;
  font-size: 10.5px;
  font-weight: 500;
  line-height: 1.35;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  transition: filter 0.12s ease, border-color 0.12s ease, background 0.12s ease;
}

.aispp-lib-tag-chip:hover {
  filter: brightness(1.14);
}

.aispp-lib-tag-chip:focus-visible {
  outline: 2px solid #8ab4f8;
  outline-offset: 1px;
}

.aispp-lib-tag-chip.is-active {
  box-shadow: 0 0 0 1px var(--aispp-tag-dot);
  font-weight: 600;
}

.aispp-lib-tag-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--aispp-tag-dot);
  flex-shrink: 0;
}

.aispp-lib-tag-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.aispp-lib-tag-overflow {
  display: inline-flex;
  align-items: center;
  padding: 1px 5px;
  border-radius: 999px;
  border: 1px solid rgba(154, 160, 166, 0.34);
  background: rgba(154, 160, 166, 0.12);
  color: rgba(189, 193, 198, 0.92);
  font-size: 10px;
  font-weight: 600;
  line-height: 1.35;
  white-space: nowrap;
  user-select: none;
}

.aispp-lib-ext-chip,
.aispp-lib-ext-chip:link,
.aispp-lib-ext-chip:visited {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  max-width: 180px;
  padding: 1px 7px;
  border-radius: 999px;
  border: 1px solid rgba(253, 214, 99, 0.48);
  background: rgba(253, 214, 99, 0.14);
  color: #fdd663;
  font-family: inherit;
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1.35;
  text-decoration: none;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  transition: filter 0.12s ease, background 0.12s ease, border-color 0.12s ease;
}

.aispp-lib-ext-chip:hover {
  filter: brightness(1.12);
  background: rgba(253, 214, 99, 0.24);
  border-color: rgba(253, 214, 99, 0.78);
  text-decoration: none;
}

.aispp-lib-ext-chip.is-continued-from,
.aispp-lib-ext-chip.is-continued-from:link,
.aispp-lib-ext-chip.is-continued-from:visited {
  border-color: rgba(56, 189, 248, 0.48);
  background: rgba(56, 189, 248, 0.14);
  color: #7dd3fc;
}

.aispp-lib-ext-chip.is-continued-from:hover {
  background: rgba(56, 189, 248, 0.24);
  border-color: rgba(56, 189, 248, 0.78);
  text-decoration: none;
}

.aispp-lib-ext-chip:focus-visible {
  outline: 2px solid #8ab4f8;
  outline-offset: 1px;
}

.aispp-lib-tag-chip.is-color-slate {
  --aispp-tag-fg: #cbd5e1;
  --aispp-tag-bg: rgba(148, 163, 184, 0.16);
  --aispp-tag-border: rgba(148, 163, 184, 0.42);
  --aispp-tag-dot: #9aa0a6;
}
.aispp-lib-tag-chip.is-color-blue {
  --aispp-tag-fg: #a8c7fa;
  --aispp-tag-bg: rgba(138, 180, 248, 0.16);
  --aispp-tag-border: rgba(138, 180, 248, 0.44);
  --aispp-tag-dot: #8ab4f8;
}
.aispp-lib-tag-chip.is-color-cyan {
  --aispp-tag-fg: #7dd3fc;
  --aispp-tag-bg: rgba(56, 189, 248, 0.15);
  --aispp-tag-border: rgba(56, 189, 248, 0.42);
  --aispp-tag-dot: #67e8f9;
}
.aispp-lib-tag-chip.is-color-emerald {
  --aispp-tag-fg: #81c995;
  --aispp-tag-bg: rgba(129, 201, 149, 0.15);
  --aispp-tag-border: rgba(129, 201, 149, 0.42);
  --aispp-tag-dot: #6ee7b7;
}
.aispp-lib-tag-chip.is-color-amber {
  --aispp-tag-fg: #fdd663;
  --aispp-tag-bg: rgba(253, 214, 99, 0.15);
  --aispp-tag-border: rgba(253, 214, 99, 0.42);
  --aispp-tag-dot: #fcd34d;
}
.aispp-lib-tag-chip.is-color-coral {
  --aispp-tag-fg: #f9ab70;
  --aispp-tag-bg: rgba(251, 146, 60, 0.16);
  --aispp-tag-border: rgba(251, 146, 60, 0.44);
  --aispp-tag-dot: #fdba74;
}
.aispp-lib-tag-chip.is-color-rose {
  --aispp-tag-fg: #f8a5b5;
  --aispp-tag-bg: rgba(244, 114, 182, 0.16);
  --aispp-tag-border: rgba(244, 114, 182, 0.42);
  --aispp-tag-dot: #fda4af;
}
.aispp-lib-tag-chip.is-color-violet {
  --aispp-tag-fg: #d8b4fe;
  --aispp-tag-bg: rgba(167, 139, 250, 0.16);
  --aispp-tag-border: rgba(167, 139, 250, 0.44);
  --aispp-tag-dot: #c4b5fd;
}

/* Compact row density mode (~25-30 chats per screen) */
[${LIBRARY_COMPACT_ATTR}="true"] tbody tr,
[${LIBRARY_COMPACT_ATTR}="true"] tr.mat-mdc-row,
[${LIBRARY_COMPACT_ATTR}="true"] tr.mat-row {
  height: auto !important;
  min-height: 28px !important;
}

[${LIBRARY_COMPACT_ATTR}="true"] tbody td,
[${LIBRARY_COMPACT_ATTR}="true"] td.mat-mdc-cell,
[${LIBRARY_COMPACT_ATTR}="true"] td.mat-cell {
  padding-top: 4px !important;
  padding-bottom: 4px !important;
  line-height: 1.25 !important;
}

[${LIBRARY_COMPACT_ATTR}="true"] tr.aispp-lib-bucket-start > td {
  padding-top: 22px !important;
}

[${LIBRARY_COMPACT_ATTR}="true"] tr.aispp-lib-bucket-start > td[${LIBRARY_BUCKET_HEADER_ATTR}]::before {
  top: 4px;
  font-size: 10px;
}

[${LIBRARY_COMPACT_ATTR}="true"] [${LIBRARY_ROW_META_ATTR}="1"] {
  margin-top: 1px;
  font-size: 10.5px;
  line-height: 1.2;
}

[${LIBRARY_COMPACT_ATTR}="true"] .aispp-lib-updated-sub {
  display: none;
}

@media (prefers-color-scheme: light) {
  .aispp-lib-chain-btn {
    color: #1a73e8;
    border-color: rgba(26, 115, 232, 0.45);
    background: rgba(26, 115, 232, 0.1);
  }
  .aispp-lib-chain-btn:hover {
    background: rgba(26, 115, 232, 0.2);
  }
  .aispp-lib-chain-btn.is-og {
    color: #6d28d9;
    border-color: rgba(109, 40, 217, 0.38);
    background: rgba(109, 40, 217, 0.09);
  }
  .aispp-lib-chain-btn.is-og:hover {
    background: rgba(109, 40, 217, 0.17);
  }
  .aispp-lib-chain-btn.is-latest {
    color: #137333;
    border-color: rgba(19, 115, 51, 0.38);
    background: rgba(19, 115, 51, 0.09);
  }
  .aispp-lib-chain-btn.is-latest:hover {
    background: rgba(19, 115, 51, 0.17);
  }
  .aispp-lib-chain-btn.is-step {
    color: #444746;
    border-color: rgba(95, 99, 104, 0.36);
    background: rgba(95, 99, 104, 0.08);
  }
  .aispp-lib-chain-btn.is-step:hover {
    background: rgba(26, 115, 232, 0.14);
    border-color: rgba(26, 115, 232, 0.45);
    color: #1a73e8;
  }
  .aispp-lib-chain-meta,
  .aispp-lib-chain-custom-name,
  .aispp-lib-updated-sub,
  [${LIBRARY_ROW_META_ATTR}="1"] {
    color: #5f6368;
  }
  .aispp-lib-archived-pill {
    color: #5f6368;
    border-color: rgba(95, 99, 104, 0.3);
    background: rgba(95, 99, 104, 0.08);
  }
  tr.aispp-lib-bucket-start > td {
    border-top-color: rgba(26, 115, 232, 0.24) !important;
  }
  tr.aispp-lib-bucket-start > td[${LIBRARY_BUCKET_HEADER_ATTR}]::before {
    color: #1a73e8;
  }
  .aispp-lib-pin-btn,
  .aispp-lib-tag-btn {
    color: #5f6368;
  }
  .aispp-lib-pin-btn:hover,
  .aispp-lib-tag-btn:hover {
    color: #1a73e8;
    background: rgba(26, 115, 232, 0.12);
    border-color: rgba(26, 115, 232, 0.35);
  }
  .aispp-lib-tag-btn.has-tags,
  .aispp-lib-tag-btn.is-open {
    color: #1a73e8;
    background: rgba(26, 115, 232, 0.12);
    border-color: rgba(26, 115, 232, 0.38);
  }
  .aispp-lib-tag-chip.is-color-slate {
    --aispp-tag-fg: #475569;
    --aispp-tag-bg: rgba(100, 116, 139, 0.11);
    --aispp-tag-border: rgba(100, 116, 139, 0.34);
    --aispp-tag-dot: #64748b;
  }
  .aispp-lib-tag-chip.is-color-blue {
    --aispp-tag-fg: #1a73e8;
    --aispp-tag-bg: rgba(26, 115, 232, 0.1);
    --aispp-tag-border: rgba(26, 115, 232, 0.36);
    --aispp-tag-dot: #1a73e8;
  }
  .aispp-lib-tag-chip.is-color-cyan {
    --aispp-tag-fg: #0e7490;
    --aispp-tag-bg: rgba(8, 145, 178, 0.1);
    --aispp-tag-border: rgba(8, 145, 178, 0.34);
    --aispp-tag-dot: #0891b2;
  }
  .aispp-lib-tag-chip.is-color-emerald {
    --aispp-tag-fg: #137333;
    --aispp-tag-bg: rgba(19, 115, 51, 0.1);
    --aispp-tag-border: rgba(19, 115, 51, 0.34);
    --aispp-tag-dot: #1e8e3e;
  }
  .aispp-lib-tag-chip.is-color-amber {
    --aispp-tag-fg: #b06000;
    --aispp-tag-bg: rgba(249, 171, 0, 0.13);
    --aispp-tag-border: rgba(249, 171, 0, 0.42);
    --aispp-tag-dot: #d97706;
  }
  .aispp-lib-tag-chip.is-color-coral {
    --aispp-tag-fg: #c2410c;
    --aispp-tag-bg: rgba(234, 88, 12, 0.1);
    --aispp-tag-border: rgba(234, 88, 12, 0.34);
    --aispp-tag-dot: #ea580c;
  }
  .aispp-lib-tag-chip.is-color-rose {
    --aispp-tag-fg: #be185d;
    --aispp-tag-bg: rgba(219, 39, 119, 0.1);
    --aispp-tag-border: rgba(219, 39, 119, 0.34);
    --aispp-tag-dot: #db2777;
  }
  .aispp-lib-tag-chip.is-color-violet {
    --aispp-tag-fg: #6d28d9;
    --aispp-tag-bg: rgba(109, 40, 217, 0.1);
    --aispp-tag-border: rgba(109, 40, 217, 0.34);
    --aispp-tag-dot: #7c3aed;
  }
  .aispp-lib-tag-overflow {
    color: #5f6368;
    border-color: rgba(95, 99, 104, 0.28);
    background: rgba(95, 99, 104, 0.08);
  }
  .aispp-lib-ext-chip,
  .aispp-lib-ext-chip:link,
  .aispp-lib-ext-chip:visited {
    color: #b06000;
    border-color: rgba(249, 171, 0, 0.45);
    background: rgba(249, 171, 0, 0.14);
  }
  .aispp-lib-ext-chip:hover {
    background: rgba(249, 171, 0, 0.24);
    border-color: rgba(249, 171, 0, 0.72);
  }
  .aispp-lib-ext-chip.is-continued-from,
  .aispp-lib-ext-chip.is-continued-from:link,
  .aispp-lib-ext-chip.is-continued-from:visited {
    color: #0e7490;
    border-color: rgba(8, 145, 178, 0.38);
    background: rgba(8, 145, 178, 0.11);
  }
  .aispp-lib-ext-chip.is-continued-from:hover {
    background: rgba(8, 145, 178, 0.2);
    border-color: rgba(8, 145, 178, 0.65);
  }
  .aispp-lib-pin-btn.is-pinned {
    color: #b06000;
    background: rgba(249, 171, 0, 0.14);
    border-color: rgba(249, 171, 0, 0.45);
  }
  .aispp-lib-pin-btn.is-pinned:hover {
    color: #8d4d00;
    background: rgba(249, 171, 0, 0.24);
    border-color: rgba(249, 171, 0, 0.7);
  }
}
`;

const badgeCallbacksMap = new WeakMap<HTMLElement, LibraryRowBadgeCallbacks>();
const metaCallbacksMap = new WeakMap<HTMLElement, LibraryRowBadgeCallbacks>();
const pinCallbacksMap = new WeakMap<HTMLElement, LibraryRowPinCallbacks>();
const tagBtnCallbacksMap = new WeakMap<HTMLElement, LibraryRowTagButtonCallbacks>();

function isOwnUiElement(el: Element | null): boolean {
  if (!el) return false;
  return Boolean(
    el.closest(`#aispp-shadow-host, [data-aispp-root="1"], [${LIBRARY_TOOLBAR_ATTR}="1"]`)
  );
}

function extractPromptIdFromString(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let pathname = trimmed;
  try {
    pathname = new URL(trimmed, 'https://aistudio.google.com').pathname;
  } catch {
    pathname = trimmed.split(/[?#]/)[0] || '';
  }

  const m = pathname.replace(/\/+$/, '').match(/(?:^|\/)prompts\/([^/?#]+)$/i);
  if (!m) return null;
  let seg = m[1];
  try {
    seg = decodeURIComponent(seg);
  } catch {
    // keep raw segment
  }
  seg = seg.trim();
  if (!seg || RESERVED_PROMPT_SLUGS.has(seg.toLowerCase())) return null;
  return seg;
}

function readCleanTextExcludingBadges(root: Element): string {
  if (
    isOwnUiElement(root) ||
    root.hasAttribute(LIBRARY_BADGES_ATTR) ||
    root.hasAttribute(LIBRARY_UPDATED_DISPLAY_ATTR) ||
    root.hasAttribute(LIBRARY_ROW_META_ATTR) ||
    root.hasAttribute(LIBRARY_PIN_BTN_ATTR) ||
    root.hasAttribute(LIBRARY_TAG_BTN_ATTR)
  ) {
    return '';
  }

  const parts: string[] = [];

  const walk = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      const t = (node.textContent || '').trim();
      if (t) parts.push(t);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    const tag = el.tagName;
    if (
      tag === 'MAT-ICON' ||
      tag === 'SVG' ||
      tag === 'STYLE' ||
      tag === 'SCRIPT' ||
      tag === 'MS-PROMPT-OPTIONS-MENU'
    ) {
      return;
    }
    if (
      el.hasAttribute(LIBRARY_BADGES_ATTR) ||
      el.hasAttribute(LIBRARY_UPDATED_DISPLAY_ATTR) ||
      el.hasAttribute(LIBRARY_ROW_META_ATTR) ||
      el.hasAttribute(LIBRARY_PIN_BTN_ATTR) ||
      el.hasAttribute(LIBRARY_TAG_BTN_ATTR) ||
      el.getAttribute('data-aispp-root') === '1'
    ) {
      return;
    }
    const cls = typeof el.className === 'string' ? el.className : '';
    if (
      cls.includes('material-symbols') ||
      cls.includes('material-icons') ||
      cls.includes('mat-mdc-button-ripple') ||
      cls.includes('mdc-button__ripple')
    ) {
      return;
    }
    for (const child of el.childNodes) {
      walk(child);
    }
  };

  walk(root);
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

function isHeaderRow(row: HTMLElement): boolean {
  if (row.closest('thead')) return true;
  if (row.matches('tr.mat-mdc-header-row, tr.mat-header-row, [role="columnheader"]')) return true;
  const cls = typeof row.className === 'string' ? row.className.toLowerCase() : '';
  if (cls.includes('header-row')) return true;
  if (row.querySelector('th, [role="columnheader"]') && !row.querySelector('td, [role="cell"]')) {
    return true;
  }
  return false;
}

function findRowPromptId(row: HTMLElement): { promptId: string | null; linkEl: HTMLAnchorElement | null } {
  const link =
    Array.from(row.querySelectorAll<HTMLAnchorElement>('a[href*="/prompts/"]')).find(
      (el) => !isOwnUiElement(el)
    ) ?? null;
  if (link) {
    const id = extractPromptIdFromString(link.getAttribute('href'));
    if (id) return { promptId: id, linkEl: link };
  }

  const routed =
    Array.from(
      row.querySelectorAll<HTMLElement>(
        '[routerlink*="/prompts/"], [ng-reflect-router-link*="prompts"], [data-prompt-id]'
      )
    ).find((el) => !isOwnUiElement(el)) ?? null;
  if (routed) {
    const directAttr = routed.getAttribute('data-prompt-id')?.trim();
    if (directAttr && !RESERVED_PROMPT_SLUGS.has(directAttr.toLowerCase())) {
      return { promptId: directAttr, linkEl: null };
    }
    const rl =
      routed.getAttribute('routerlink') || routed.getAttribute('ng-reflect-router-link') || '';
    const id = extractPromptIdFromString(rl);
    if (id) return { promptId: id, linkEl: null };
  }

  const rowAttr = row.getAttribute('data-prompt-id')?.trim();
  if (rowAttr && !RESERVED_PROMPT_SLUGS.has(rowAttr.toLowerCase())) {
    return { promptId: rowAttr, linkEl: null };
  }

  return { promptId: null, linkEl: link };
}

function findRowTitleElement(
  row: HTMLElement,
  linkEl: HTMLAnchorElement | null
): HTMLElement | null {
  if (linkEl && !isOwnUiElement(linkEl) && readCleanTextExcludingBadges(linkEl).length > 0) {
    return linkEl;
  }

  const preferredSelectors = [
    '.name-btn',
    '.prompt-name',
    '[data-test-id*="name" i]',
    '[data-test-id*="title" i]',
    'td.mat-column-name a, td.mat-column-name button, td.mat-column-name .name, td.mat-column-name',
    'td.mat-column-title a, td.mat-column-title button, td.mat-column-title',
    '[class*="prompt-name" i], [class*="item-name" i], [class*="row-title" i]',
  ];

  for (const sel of preferredSelectors) {
    const el =
      Array.from(row.querySelectorAll<HTMLElement>(sel)).find(
        (m) =>
          !isOwnUiElement(m) &&
          !m.closest('ms-prompt-options-menu') &&
          readCleanTextExcludingBadges(m).length > 0
      ) ?? null;
    if (el) {
      return el;
    }
  }

  const cells = Array.from(row.querySelectorAll<HTMLElement>('td, [role="cell"]'));
  for (const cell of cells) {
    if (cell.querySelector('ms-prompt-options-menu')) continue;
    const interactive =
      Array.from(cell.querySelectorAll<HTMLElement>('a, button')).find(
        (m) => !isOwnUiElement(m) && readCleanTextExcludingBadges(m).length > 0
      ) ?? null;
    if (interactive) {
      return interactive;
    }
    if (readCleanTextExcludingBadges(cell).length > 0) {
      return cell;
    }
  }

  return null;
}

const TIMESTAMP_ATTR_NAMES = [
  'datetime',
  'data-timestamp',
  'data-updated-at',
  'data-modified-at',
  'data-time',
  'data-date',
  'title',
  'aria-label',
  'mattooltip',
  'ng-reflect-message',
] as const;

function extractTimestampAttrFromScope(
  updatedEl: HTMLElement | null,
  row: HTMLElement,
  visibleUpdatedText: string
): string | null {
  const normalizedVisible = visibleUpdatedText.trim().toLowerCase();
  const candidates: Element[] = [];
  if (updatedEl) {
    candidates.push(updatedEl);
    for (const desc of Array.from(updatedEl.querySelectorAll('*'))) {
      if (
        desc.hasAttribute(LIBRARY_UPDATED_DISPLAY_ATTR) ||
        desc.getAttribute('data-aispp-root') === '1' ||
        desc.closest('[data-aispp-root="1"]')
      ) {
        continue;
      }
      candidates.push(desc);
    }
  }
  candidates.push(row);

  let fallbackAttr: string | null = null;

  for (const attr of TIMESTAMP_ATTR_NAMES) {
    for (const el of candidates) {
      const raw = el.getAttribute(attr)?.trim();
      if (!raw) continue;
      const lower = raw.toLowerCase();
      // Ignore plain column labels or identical copies of fuzzy text when a better attribute may exist
      if (lower === 'updated' || lower === 'last modified' || lower === 'date') continue;
      if (lower === normalizedVisible) {
        if (!fallbackAttr) fallbackAttr = raw;
        continue;
      }
      return raw;
    }
  }
  return fallbackAttr;
}

function cacheNativeUpdatedText(el: HTMLElement, liveNativeText: string): string {
  if (liveNativeText) {
    if (el.getAttribute(LIBRARY_NATIVE_UPDATED_ATTR) !== liveNativeText) {
      el.setAttribute(LIBRARY_NATIVE_UPDATED_ATTR, liveNativeText);
    }
    return liveNativeText;
  }
  return el.getAttribute(LIBRARY_NATIVE_UPDATED_ATTR)?.trim() ?? '';
}

function findRowUpdatedInfo(
  row: HTMLElement,
  titleEl: HTMLElement | null
): { updatedEl: HTMLElement | null; updatedText: string; updatedTimestampRaw: string | null } {
  const directSelectors = [
    'td.mat-column-updated',
    'td.mat-column-lastModified',
    'td.mat-column-last_modified',
    'td.mat-column-modified',
    'td.mat-column-date',
    '[class*="updated" i]',
    '[class*="last-modified" i]',
    'time',
  ];

  for (const sel of directSelectors) {
    const matches = Array.from(row.querySelectorAll<HTMLElement>(sel));
    for (const el of matches) {
      if (
        el === titleEl ||
        isOwnUiElement(el) ||
        el.hasAttribute(LIBRARY_UPDATED_DISPLAY_ATTR) ||
        el.closest('ms-prompt-options-menu')
      ) {
        continue;
      }
      const liveText = readCleanTextExcludingBadges(el);
      const txt = cacheNativeUpdatedText(el, liveText);
      if (txt) {
        return {
          updatedEl: el,
          updatedText: txt,
          updatedTimestampRaw: extractTimestampAttrFromScope(el, row, txt),
        };
      }
    }
  }

  const cells = Array.from(row.querySelectorAll<HTMLElement>('td, [role="cell"]'));
  let fallbackEl: HTMLElement | null = null;
  let fallbackText = '';
  let fallbackLiveText = '';
  for (const cell of cells) {
    if (cell === titleEl || (titleEl && cell.contains(titleEl)) || isOwnUiElement(cell)) continue;
    if (cell.querySelector('ms-prompt-options-menu')) continue;
    const liveText = readCleanTextExcludingBadges(cell);
    const txt =
      liveText ||
      (cell.hasAttribute(LIBRARY_UPDATED_ENHANCED_ATTR)
        ? (cell.getAttribute(LIBRARY_NATIVE_UPDATED_ATTR)?.trim() ?? '')
        : '');
    if (!txt) continue;
    if (DATE_OR_TIME_RE.test(txt)) {
      const resolvedText = cacheNativeUpdatedText(cell, liveText) || txt;
      return {
        updatedEl: cell,
        updatedText: resolvedText,
        updatedTimestampRaw: extractTimestampAttrFromScope(cell, row, resolvedText),
      };
    }
    fallbackEl = cell;
    fallbackText = txt;
    fallbackLiveText = liveText;
  }
  if (fallbackEl && fallbackLiveText) {
    fallbackText = cacheNativeUpdatedText(fallbackEl, fallbackLiveText);
  }
  return {
    updatedEl: fallbackEl,
    updatedText: fallbackText,
    updatedTimestampRaw: extractTimestampAttrFromScope(fallbackEl, row, fallbackText),
  };
}

export function isLibraryRoute(
  pathname: string = typeof location !== 'undefined' ? location.pathname : ''
): boolean {
  if (!pathname || typeof pathname !== 'string') return false;
  const clean = pathname.split(/[?#]/)[0] || '';
  return LIBRARY_ROUTE_RE.test(clean);
}

export function getLibraryElements(doc: Document = document): LibraryElements {
  const libraryEl = doc.querySelector<HTMLElement>('ms-library');
  const safeLibrary = libraryEl && !isOwnUiElement(libraryEl) ? libraryEl : null;
  const scope: ParentNode = safeLibrary ?? doc;

  const rawTable = scope.querySelector<HTMLElement>('ms-library-table');
  const tableEl = rawTable && !isOwnUiElement(rawTable) ? rawTable : null;

  const rawSearchBar = scope.querySelector<HTMLElement>('ms-library-search-bar');
  const searchBarEl = rawSearchBar && !isOwnUiElement(rawSearchBar) ? rawSearchBar : null;

  const searchInputEl =
    searchBarEl?.querySelector<HTMLInputElement>(
      'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"])'
    ) ??
    scope.querySelector<HTMLInputElement>(
      'ms-library-search-bar input, ms-input-field input[type="search"], ms-input-field input'
    ) ??
    null;

  return {
    libraryEl: safeLibrary,
    tableEl,
    searchBarEl,
    searchInputEl: searchInputEl && !isOwnUiElement(searchInputEl) ? searchInputEl : null,
  };
}

export function getLibraryRows(doc: Document = document): LibraryRowInfo[] {
  const { tableEl } = getLibraryElements(doc);
  if (!tableEl) return [];

  let candidates: HTMLElement[] = Array.from(tableEl.querySelectorAll<HTMLElement>('tbody tr'));

  if (candidates.length === 0) {
    candidates = Array.from(
      tableEl.querySelectorAll<HTMLElement>('tr.mat-mdc-row, tr.mat-row, [role="row"]')
    );
  }

  if (candidates.length === 0) {
    const rowSet = new Set<HTMLElement>();
    const menus = tableEl.querySelectorAll<HTMLElement>('ms-prompt-options-menu');
    for (const menu of menus) {
      const row = menu.closest<HTMLElement>('tr, [role="row"], .mat-mdc-row, .library-row');
      if (row && tableEl.contains(row)) {
        rowSet.add(row);
      }
    }
    candidates = Array.from(rowSet);
  }

  const rows: LibraryRowInfo[] = [];
  for (const rowEl of candidates) {
    if (isOwnUiElement(rowEl) || isHeaderRow(rowEl)) continue;

    const { promptId, linkEl } = findRowPromptId(rowEl);
    const titleEl = findRowTitleElement(rowEl, linkEl);
    const title = titleEl ? readCleanTextExcludingBadges(titleEl) : '';
    if (!title && !promptId) continue;

    const { updatedEl, updatedText, updatedTimestampRaw } = findRowUpdatedInfo(rowEl, titleEl);
    rows.push({
      index: rows.length,
      rowEl,
      titleEl,
      title,
      promptId,
      updatedText,
      updatedEl,
      updatedTimestampRaw,
    });
  }

  return rows;
}

export function getLibrarySearchQuery(doc: Document = document): string {
  return getLibraryElements(doc).searchInputEl?.value ?? '';
}

export function isLibraryLightTheme(doc: Document = document): boolean {
  const bodyCls = `${doc.body?.className ?? ''} ${doc.documentElement?.className ?? ''}`.toLowerCase();
  if (/\blight-theme\b|\blight-mode\b/.test(bodyCls)) return true;
  if (/\bdark-theme\b|\bdark-mode\b/.test(bodyCls)) return false;

  const target = getLibraryElements(doc).libraryEl ?? doc.body;
  const bg = target ? doc.defaultView?.getComputedStyle?.(target)?.backgroundColor ?? '' : '';
  const m = bg.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)/i);
  if (m) {
    const alpha = m[4] !== undefined ? parseFloat(m[4]) : 1;
    if (alpha > 0.1) {
      const lum = 0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3]);
      return lum > 155;
    }
  }
  return false;
}

export function ensureLibraryPageStyles(doc: Document = document): void {
  if (doc.querySelector(`style[${LIBRARY_STYLE_ATTR}="1"]`)) return;
  const parent = doc.head || doc.documentElement;
  if (!parent) return;
  const style = doc.createElement('style');
  style.setAttribute(LIBRARY_STYLE_ATTR, '1');
  style.textContent = LIBRARY_PAGE_CSS;
  parent.appendChild(style);
}

export function mountLibraryToolbar(doc: Document, hostEl: HTMLElement): boolean {
  const { tableEl } = getLibraryElements(doc);
  if (!tableEl || !tableEl.parentElement) return false;

  ensureLibraryPageStyles(doc);
  hostEl.setAttribute(LIBRARY_TOOLBAR_ATTR, '1');
  hostEl.setAttribute('data-aispp-root', '1');

  if (hostEl.parentElement === tableEl.parentElement && hostEl.nextElementSibling === tableEl) {
    return true;
  }

  tableEl.parentElement.insertBefore(hostEl, tableEl);
  return true;
}

export function unmountLibraryToolbar(doc: Document = document): void {
  doc.querySelectorAll(`[${LIBRARY_TOOLBAR_ATTR}="1"]`).forEach((el) => el.remove());
}

export function openLibraryRow(row: LibraryRowInfo, navigateFn?: (url: string) => void): boolean {
  if (row.promptId) {
    const url = `/prompts/${encodeURIComponent(row.promptId)}`;
    if (navigateFn) {
      navigateFn(url);
      return true;
    }
    const win =
      row.rowEl.ownerDocument?.defaultView ?? (typeof window !== 'undefined' ? window : null);
    if (win?.location && typeof win.location.assign === 'function') {
      win.location.assign(url);
      return true;
    }
    return false;
  }

  const findNativeInteractive = (root: HTMLElement | null): HTMLElement | null => {
    if (!root) return null;
    return (
      Array.from(root.querySelectorAll<HTMLElement>('a, button')).find(
        (el) => !isOwnUiElement(el)
      ) ?? null
    );
  };

  const target =
    findNativeInteractive(row.titleEl) ??
    row.titleEl ??
    findNativeInteractive(row.rowEl) ??
    row.rowEl;

  if (target && typeof target.click === 'function') {
    target.click();
    return true;
  }
  return false;
}

export function scrollToLibraryBucket(
  bucketHeader: string,
  doc: Document = document,
  fallbackRowIndex?: number
): boolean {
  const targetLabel = (bucketHeader ?? '').trim();
  const { tableEl } = getLibraryElements(doc);
  if (!tableEl) return false;

  ensureLibraryPageStyles(doc);

  let targetRow: HTMLElement | null = null;

  if (targetLabel) {
    const candidates = Array.from(
      tableEl.querySelectorAll<HTMLElement>(
        `tr.aispp-lib-bucket-start[${LIBRARY_BUCKET_HEADER_ATTR}]`
      )
    );
    targetRow =
      candidates.find(
        (tr) =>
          tr.getAttribute(LIBRARY_ROW_HIDDEN_ATTR) !== 'true' &&
          tr.getAttribute(LIBRARY_BUCKET_HEADER_ATTR) === targetLabel
      ) ?? null;
  }

  if (!targetRow && typeof fallbackRowIndex === 'number' && fallbackRowIndex >= 0) {
    const rows = getLibraryRows(doc);
    const match = rows[fallbackRowIndex];
    if (match && match.rowEl.getAttribute(LIBRARY_ROW_HIDDEN_ATTR) !== 'true') {
      targetRow = match.rowEl;
    }
  }

  if (!targetRow) return false;

  if (typeof targetRow.scrollIntoView === 'function') {
    targetRow.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return true;
  }
  return false;
}

export function setLibraryRowHidden(rowEl: HTMLElement, hidden: boolean): void {
  const isHidden = rowEl.getAttribute(LIBRARY_ROW_HIDDEN_ATTR) === 'true';
  if (hidden === isHidden) return;
  if (hidden) {
    rowEl.setAttribute(LIBRARY_ROW_HIDDEN_ATTR, 'true');
  } else {
    rowEl.removeAttribute(LIBRARY_ROW_HIDDEN_ATTR);
  }
}

export function setLibraryCompactMode(doc: Document = document, compact: boolean): void {
  const { libraryEl, tableEl } = getLibraryElements(doc);
  const targets = [tableEl, libraryEl].filter((el): el is HTMLElement => Boolean(el));
  if (targets.length === 0) return;

  if (compact) {
    ensureLibraryPageStyles(doc);
  }
  for (const target of targets) {
    const isActive = target.getAttribute(LIBRARY_COMPACT_ATTR) === 'true';
    if (compact === isActive) continue;
    if (compact) {
      target.setAttribute(LIBRARY_COMPACT_ATTR, 'true');
    } else {
      target.removeAttribute(LIBRARY_COMPACT_ATTR);
    }
  }
}

export function syncLibraryRowUpdatedCell(
  row: LibraryRowInfo,
  spec: LibraryRowUpdatedSpec | null
): void {
  const cell = row.updatedEl;
  if (!cell || !cell.isConnected) return;

  const existing = cell.querySelector<HTMLElement>(
    `:scope > span[${LIBRARY_UPDATED_DISPLAY_ATTR}="1"]`
  );

  if (!spec || !spec.primaryText) {
    if (existing) existing.remove();
    cell.removeAttribute(LIBRARY_UPDATED_ENHANCED_ATTR);
    return;
  }

  const sig = [
    spec.primaryText,
    spec.subText ?? '',
    spec.tooltip ?? '',
    spec.isEstimated ? 1 : 0,
  ].join('|');

  if (
    existing &&
    cell.getAttribute(LIBRARY_UPDATED_ENHANCED_ATTR) === '1' &&
    existing.getAttribute('data-aispp-updated-sig') === sig
  ) {
    return;
  }

  const doc = cell.ownerDocument || document;
  ensureLibraryPageStyles(doc);

  const wrapper = existing ?? doc.createElement('span');
  wrapper.setAttribute(LIBRARY_UPDATED_DISPLAY_ATTR, '1');
  wrapper.setAttribute('data-aispp-root', '1');
  wrapper.setAttribute('data-aispp-updated-sig', sig);
  if (spec.tooltip) {
    wrapper.setAttribute('title', spec.tooltip);
  } else {
    wrapper.removeAttribute('title');
  }
  while (wrapper.firstChild) {
    wrapper.removeChild(wrapper.firstChild);
  }

  wrapper.appendChild(
    h(
      'span',
      {
        className: `aispp-lib-updated-primary${spec.isEstimated ? ' is-estimated' : ''}`,
      },
      spec.primaryText
    )
  );
  if (spec.subText) {
    wrapper.appendChild(
      h('span', { className: 'aispp-lib-updated-sub' }, spec.subText)
    );
  }

  if (!existing) {
    cell.appendChild(wrapper);
  }
  cell.setAttribute(LIBRARY_UPDATED_ENHANCED_ATTR, '1');
}

export function syncLibraryRowBucket(
  row: LibraryRowInfo,
  bucketHeader: string | null,
  isFirstBucket = false
): void {
  const rowEl = row.rowEl;
  const firstCell = rowEl.querySelector<HTMLElement>('td, [role="cell"]');

  if (!bucketHeader) {
    if (rowEl.hasAttribute(LIBRARY_BUCKET_HEADER_ATTR)) {
      rowEl.removeAttribute(LIBRARY_BUCKET_HEADER_ATTR);
    }
    rowEl.classList.remove('aispp-lib-bucket-start', 'aispp-lib-bucket-first');
    if (firstCell?.hasAttribute(LIBRARY_BUCKET_HEADER_ATTR)) {
      firstCell.removeAttribute(LIBRARY_BUCKET_HEADER_ATTR);
    }
    return;
  }

  const doc = rowEl.ownerDocument || document;
  ensureLibraryPageStyles(doc);

  if (rowEl.getAttribute(LIBRARY_BUCKET_HEADER_ATTR) !== bucketHeader) {
    rowEl.setAttribute(LIBRARY_BUCKET_HEADER_ATTR, bucketHeader);
  }
  rowEl.classList.add('aispp-lib-bucket-start');
  rowEl.classList.toggle('aispp-lib-bucket-first', isFirstBucket);

  if (firstCell && firstCell.getAttribute(LIBRARY_BUCKET_HEADER_ATTR) !== bucketHeader) {
    firstCell.setAttribute(LIBRARY_BUCKET_HEADER_ATTR, bucketHeader);
  }
}

function getSafeHttpExternalUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || /[\s\u0000-\u001f\u007f]/.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    const protocol = parsed.protocol.toLowerCase();
    if (protocol !== 'https:' && protocol !== 'http:') return null;
    if (!parsed.hostname || parsed.hostname.trim().length === 0) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function getRowMetaCellHost(row: LibraryRowInfo): HTMLElement | null {
  let candidate: HTMLElement | null = null;
  if (row.titleEl) {
    const cell = row.titleEl.closest<HTMLElement>('td, [role="cell"]');
    if (cell && row.rowEl.contains(cell)) {
      candidate = cell;
    } else {
      candidate = getBadgeMountHost(row);
    }
  } else {
    candidate = row.rowEl.querySelector<HTMLElement>('td, [role="cell"]');
  }
  if (!candidate) return null;
  // Never mount metadata inside an ancestor <a> (nested <a> breaks native browser link context menus)
  const enclosingAnchor = candidate.closest<HTMLElement>('a');
  if (
    enclosingAnchor &&
    enclosingAnchor.parentElement &&
    (enclosingAnchor.parentElement === row.rowEl ||
      row.rowEl.contains(enclosingAnchor.parentElement))
  ) {
    return enclosingAnchor.parentElement;
  }
  return candidate;
}

function syncLibraryRowMeta(
  row: LibraryRowInfo,
  metaItems: readonly LibraryRowMetaItem[] | undefined,
  tags?: LibraryRowTagSummarySpec,
  externalLink?: LibraryRowExternalLinkSpec,
  callbacks: LibraryRowBadgeCallbacks = {}
): void {
  const cellHost = getRowMetaCellHost(row);
  if (!cellHost) return;

  const existing = cellHost.querySelector<HTMLElement>(
    `:scope > div[${LIBRARY_ROW_META_ATTR}="1"]`
  );
  const items = metaItems && metaItems.length > 0 ? metaItems : null;
  const tagChips = tags && tags.chips.length > 0 ? tags : null;
  const safeExtUrl =
    externalLink && externalLink.accountLabel.trim()
      ? getSafeHttpExternalUrl(externalLink.targetUrl)
      : null;
  const extSpec = externalLink && safeExtUrl ? externalLink : null;

  if (!items && !tagChips && !extSpec) {
    if (existing) {
      metaCallbacksMap.delete(existing);
      existing.remove();
    }
    return;
  }

  const itemSig = items
    ? items.map((item) => `${item.kind}:${item.text}:${item.tooltip ?? ''}`).join('|')
    : '';
  const tagSig = tagChips
    ? `${tagChips.chips.map((c) => `${c.id}:${c.name}:${c.color}:${c.active ? 1 : 0}`).join(',')}|+${tagChips.overflowCount}|${tagChips.tooltip}`
    : '';
  const extSig =
    extSpec && safeExtUrl
      ? `${extSpec.promptId}:${extSpec.direction}:${extSpec.accountLabel}:${safeExtUrl}:${extSpec.note ?? ''}`
      : '';
  const sig = `${itemSig}||${tagSig}||${extSig}`;

  if (existing && existing.getAttribute('data-aispp-meta-sig') === sig) {
    metaCallbacksMap.set(existing, callbacks);
    return;
  }

  const doc = cellHost.ownerDocument || document;
  ensureLibraryPageStyles(doc);

  const metaEl = existing ?? doc.createElement('div');
  metaEl.setAttribute(LIBRARY_ROW_META_ATTR, '1');
  metaEl.setAttribute('data-aispp-root', '1');
  metaEl.setAttribute('data-aispp-meta-sig', sig);
  while (metaEl.firstChild) {
    metaEl.removeChild(metaEl.firstChild);
  }
  metaCallbacksMap.set(metaEl, callbacks);

  let renderedAnySection = false;

  if (items) {
    items.forEach((item, idx) => {
      if (idx > 0) {
        metaEl.appendChild(
          h('span', { className: 'aispp-lib-row-meta-sep', 'aria-hidden': 'true' }, '·')
        );
      }
      metaEl.appendChild(
        h(
          'span',
          {
            className: `aispp-lib-row-meta-item${item.kind === 'note' ? ' is-note' : ''}`,
            title: item.tooltip,
          },
          item.text
        )
      );
    });
    renderedAnySection = true;
  }

  if (extSpec && safeExtUrl) {
    if (renderedAnySection) {
      metaEl.appendChild(
        h('span', { className: 'aispp-lib-row-meta-sep', 'aria-hidden': 'true' }, '·')
      );
    }
    const isContinuedFrom = extSpec.direction === 'continued_from';
    const labelText = isContinuedFrom
      ? `↙ From · ${extSpec.accountLabel}`
      : `↗ Moved · ${extSpec.accountLabel}`;
    const tooltipBase = isContinuedFrom
      ? `Continued from ${extSpec.accountLabel}`
      : `Moved to ${extSpec.accountLabel}`;
    const tooltipHint = 'Right-click → Open link as [Profile] · Click to copy or edit';
    const tooltip = extSpec.note
      ? `${tooltipBase} — ${extSpec.note} · ${tooltipHint}`
      : `${tooltipBase} · ${tooltipHint}`;

    const extChip = h(
      'a',
      {
        href: safeExtUrl,
        target: '_blank',
        rel: 'noopener noreferrer',
        className: `aispp-lib-ext-chip${isContinuedFrom ? ' is-continued-from' : ' is-moved-out'}`,
        title: tooltip,
        'aria-haspopup': 'dialog',
        dataset: {
          externalPromptId: extSpec.promptId,
          externalDirection: extSpec.direction,
        },
        onClick: (e: MouseEvent) => {
          const isPlainLeft =
            e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey;
          if (isPlainLeft) {
            e.preventDefault();
            e.stopPropagation();
            metaCallbacksMap.get(metaEl)?.onExternalChipClick?.(extSpec.promptId, extChip);
            return;
          }
          e.stopPropagation();
        },
        onAuxclick: (e: MouseEvent) => {
          e.stopPropagation();
        },
        onContextmenu: (e: MouseEvent) => {
          e.stopPropagation();
        },
      },
      labelText
    );
    metaEl.appendChild(extChip);
    renderedAnySection = true;
  }

  if (tagChips) {
    if (renderedAnySection) {
      metaEl.appendChild(
        h('span', { className: 'aispp-lib-row-meta-sep', 'aria-hidden': 'true' }, '·')
      );
    }
    const tagsWrap = h('span', { className: 'aispp-lib-row-tags' });
    for (const chip of tagChips.chips) {
      const safeColor = /^[a-z]+$/.test(chip.color) ? chip.color : 'slate';
      const chipBtn = h(
        'button',
        {
          type: 'button',
          className: `aispp-lib-tag-chip is-color-${safeColor}${chip.active ? ' is-active' : ''}`,
          title: chip.active
            ? `Clear #${chip.name} filter${tagChips.tooltip ? ` (${tagChips.tooltip})` : ''}`
            : `Filter by #${chip.name}${tagChips.tooltip ? ` (${tagChips.tooltip})` : ''}`,
          'aria-pressed': String(Boolean(chip.active)),
          dataset: { tagId: chip.id },
          onClick: (e: MouseEvent) => {
            e.preventDefault();
            e.stopPropagation();
            metaCallbacksMap.get(metaEl)?.onTagChipClick?.(chip.id, chipBtn);
          },
        },
        h('span', { className: 'aispp-lib-tag-dot', 'aria-hidden': 'true' }),
        h('span', { className: 'aispp-lib-tag-label' }, chip.name)
      );
      tagsWrap.appendChild(chipBtn);
    }
    if (tagChips.overflowCount > 0) {
      tagsWrap.appendChild(
        h(
          'span',
          {
            className: 'aispp-lib-tag-overflow',
            title: tagChips.tooltip,
          },
          `+${tagChips.overflowCount}`
        )
      );
    }
    metaEl.appendChild(tagsWrap);
  }

  if (!existing) {
    cellHost.appendChild(metaEl);
  }
}

function getBadgeMountHost(row: LibraryRowInfo): HTMLElement | null {
  if (!row.titleEl) return null;
  const tag = row.titleEl.tagName;
  // Mount as sibling inside the title cell so clicking badges never triggers an enclosing <a> or <button>
  if ((tag === 'A' || tag === 'BUTTON') && row.titleEl.parentElement && row.rowEl.contains(row.titleEl.parentElement)) {
    return row.titleEl.parentElement;
  }
  return row.titleEl;
}

export function syncLibraryRowBadges(
  row: LibraryRowInfo,
  spec: LibraryRowBadgeSpec,
  callbacks: LibraryRowBadgeCallbacks = {}
): void {
  const host = getBadgeMountHost(row);
  if (!host) return;

  const effectiveChainLabel =
    spec.chainLabel?.trim() || (spec.chainCount >= 2 ? `${spec.chainCount} chats` : '');
  const hasChainPill = effectiveChainLabel.length > 0;
  const effectiveChainTone = spec.chainTone ?? 'grouped';
  const effectiveChainTitle =
    spec.chainTitle?.trim() ||
    (spec.chainCount >= 2
      ? `View all ${spec.chainCount} chats in this lineage chain`
      : 'View lineage chain timeline');
  const effectiveChainMeta = spec.chainMetaText?.trim() || '';
  const effectiveCustomTitle = spec.chainCustomTitle?.trim() || '';

  const hasAny = spec.isPinned || hasChainPill || spec.showArchived || spec.showLink;
  const existing = host.querySelector<HTMLElement>(`:scope > span[${LIBRARY_BADGES_ATTR}="1"]`);

  if (!hasAny) {
    if (existing) {
      badgeCallbacksMap.delete(existing);
      existing.remove();
    }
    syncLibraryRowMeta(row, spec.metaItems, spec.tags, spec.externalLink, callbacks);
    return;
  }

  const sig = [
    spec.isPinned ? 1 : 0,
    spec.chainCount,
    effectiveChainLabel,
    effectiveChainTone,
    effectiveChainTitle,
    effectiveChainMeta,
    effectiveCustomTitle,
    spec.showArchived ? 1 : 0,
    spec.showLink ? 1 : 0,
  ].join('|');
  if (existing && existing.getAttribute('data-aispp-badge-sig') === sig) {
    badgeCallbacksMap.set(existing, callbacks);
    syncLibraryRowMeta(row, spec.metaItems, spec.tags, spec.externalLink, callbacks);
    return;
  }

  const doc = host.ownerDocument || document;
  ensureLibraryPageStyles(doc);

  const wrapper = existing ?? doc.createElement('span');
  wrapper.setAttribute(LIBRARY_BADGES_ATTR, '1');
  wrapper.setAttribute('data-aispp-root', '1');
  wrapper.setAttribute('data-aispp-badge-sig', sig);
  while (wrapper.firstChild) {
    wrapper.removeChild(wrapper.firstChild);
  }

  badgeCallbacksMap.set(wrapper, callbacks);

  if (spec.isPinned) {
    wrapper.appendChild(
      h(
        'span',
        {
          className: 'aispp-lib-pin-badge',
          title: 'Pinned chat',
          'aria-label': 'Pinned chat',
        },
        '📌'
      )
    );
  }

  if (hasChainPill) {
    const toneClass =
      effectiveChainTone !== 'grouped' ? ` is-${effectiveChainTone}` : '';
    const chainBtn = h(
      'button',
      {
        type: 'button',
        className: `aispp-lib-chain-btn${toneClass}`,
        title: effectiveChainTitle,
        'aria-haspopup': 'dialog',
        onClick: (e: MouseEvent) => {
          e.preventDefault();
          e.stopPropagation();
          badgeCallbacksMap.get(wrapper)?.onChainBadgeClick?.(chainBtn);
        },
      },
      `⛓ ${effectiveChainLabel} ▾`
    );
    wrapper.appendChild(chainBtn);

    if (effectiveChainMeta) {
      wrapper.appendChild(
        h(
          'span',
          {
            className: 'aispp-lib-chain-meta',
            title: `Total turns across this chain: ${effectiveChainMeta}`,
          },
          effectiveChainMeta
        )
      );
    }

    if (effectiveCustomTitle) {
      wrapper.appendChild(
        h(
          'span',
          {
            className: 'aispp-lib-chain-custom-name',
            title: `Chain: ${effectiveCustomTitle}`,
          },
          `· ${effectiveCustomTitle}`
        )
      );
    }
  }

  if (spec.showArchived) {
    wrapper.appendChild(
      h(
        'span',
        {
          className: 'aispp-lib-archived-pill',
          title: 'Transferred chat not yet linked in Lineage Map',
        },
        'Archived'
      )
    );
  }

  if (spec.showLink) {
    const linkBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-lib-link-btn',
        title: 'Open Lineage Map to link this legacy chat',
        onClick: (e: MouseEvent) => {
          e.preventDefault();
          e.stopPropagation();
          badgeCallbacksMap.get(wrapper)?.onLinkClick?.(linkBtn);
        },
      },
      'Link'
    );
    wrapper.appendChild(linkBtn);
  }

  if (!existing) {
    host.appendChild(wrapper);
  }
  syncLibraryRowMeta(row, spec.metaItems, spec.tags, spec.externalLink, callbacks);
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const PIN_ICON_PATH_OUTLINE =
  'M16 9V4h1c.55 0 1-.45 1-1s-.45-1-1-1H7c-.55 0-1 .45-1 1s.45 1 1 1h1v5c0 1.66-1.34 3-3 3v2h5.97v7l1 1 1-1v-7H19v-2c-1.66 0-3-1.34-3-3zm-7.5 3c1.13-.83 1.5-2.08 1.5-3V4h4v5c0 .92.37 2.17 1.5 3h-7z';
const PIN_ICON_PATH_FILLED =
  'M16 9V4h1c.55 0 1-.45 1-1s-.45-1-1-1H7c-.55 0-1 .45-1 1s.45 1 1 1h1v5c0 1.66-1.34 3-3 3v2h5.97v7l1 1 1-1v-7H19v-2c-1.66 0-3-1.34-3-3z';
const TAG_ICON_PATH_OUTLINE =
  'M21.41 11.58l-9-9C12.05 2.22 11.55 2 11 2H4c-1.1 0-2 .9-2 2v7c0 .55.22 1.05.59 1.42l9 9c.36.36.86.58 1.41.58s1.05-.22 1.41-.59l7-7c.37-.36.59-.86.59-1.41s-.23-1.06-.59-1.42zM13 20.01L4 11V4h7v-.01l9 9-7 7.02z';
const TAG_ICON_PATH_FILLED =
  'M21.41 11.58l-9-9C12.05 2.22 11.55 2 11 2H4c-1.1 0-2 .9-2 2v7c0 .55.22 1.05.59 1.42l9 9c.36.36.86.58 1.41.58s1.05-.22 1.41-.59l7-7c.37-.36.59-.86.59-1.41s-.23-1.06-.59-1.42zM6.5 8C5.67 8 5 7.33 5 6.5S5.67 5 6.5 5 8 5.67 8 6.5 7.33 8 6.5 8z';

function buildPinSvgIcon(doc: Document, pinned: boolean): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const path = doc.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', pinned ? PIN_ICON_PATH_FILLED : PIN_ICON_PATH_OUTLINE);
  svg.appendChild(path);
  return svg;
}

function buildTagSvgIcon(doc: Document, filled: boolean): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const path = doc.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', filled ? TAG_ICON_PATH_FILLED : TAG_ICON_PATH_OUTLINE);
  svg.appendChild(path);
  if (!filled) {
    const circle = doc.createElementNS(SVG_NS, 'circle');
    circle.setAttribute('cx', '6.5');
    circle.setAttribute('cy', '6.5');
    circle.setAttribute('r', '1.5');
    svg.appendChild(circle);
  }
  return svg;
}

function findRowOptionsSlot(row: LibraryRowInfo): {
  cell: HTMLElement | null;
  mountParent: HTMLElement | null;
  menuEl: HTMLElement | null;
} {
  const menuEl = row.rowEl.querySelector<HTMLElement>('ms-prompt-options-menu');
  if (menuEl) {
    const cell = menuEl.closest<HTMLElement>('td, [role="cell"]');
    if (cell && row.rowEl.contains(cell)) {
      const mountParent =
        menuEl.parentElement && cell.contains(menuEl.parentElement)
          ? menuEl.parentElement
          : cell;
      return { cell, mountParent, menuEl };
    }
    if (menuEl.parentElement && row.rowEl.contains(menuEl.parentElement)) {
      return { cell: menuEl.parentElement, mountParent: menuEl.parentElement, menuEl };
    }
  }

  const cells = Array.from(row.rowEl.querySelectorAll<HTMLElement>('td, [role="cell"]'));
  if (cells.length >= 2) {
    const lastCell = cells[cells.length - 1];
    if (lastCell !== row.titleEl && lastCell !== row.updatedEl && !lastCell.contains(row.titleEl)) {
      return { cell: lastCell, mountParent: lastCell, menuEl: null };
    }
  }

  return { cell: null, mountParent: null, menuEl: null };
}

function syncLibraryActionColumnHeader(
  cell: HTMLElement,
  cellAttr: string,
  headerAttr: string,
  colAttr: string,
  active: boolean
): void {
  const tableEl = cell.closest<HTMLElement>('table, [role="table"], ms-library-table');
  if (!tableEl) return;

  if (!active) {
    if (tableEl.querySelector(`[${cellAttr}="1"]`)) {
      return;
    }
    tableEl.querySelectorAll(`[${headerAttr}]`).forEach((el) => {
      el.removeAttribute(headerAttr);
    });
    tableEl.querySelectorAll(`[${colAttr}]`).forEach((el) => {
      el.removeAttribute(colAttr);
    });
    return;
  }

  const rowEl = cell.closest<HTMLElement>('tr, [role="row"]');
  const rowCells = rowEl
    ? Array.from(rowEl.querySelectorAll<HTMLElement>(':scope > td, :scope > [role="cell"]'))
    : [];
  const colIdx = rowCells.indexOf(cell);

  let headerCells: HTMLElement[] = [];
  const headerRow =
    tableEl.querySelector<HTMLElement>('thead tr') ??
    tableEl.querySelector<HTMLElement>('tr.mat-mdc-header-row, tr.mat-header-row');
  if (headerRow) {
    headerCells = Array.from(
      headerRow.querySelectorAll<HTMLElement>(':scope > th, :scope > [role="columnheader"]')
    );
  } else {
    headerCells = Array.from(tableEl.querySelectorAll<HTMLElement>('[role="columnheader"]'));
  }

  const targetHeader =
    colIdx >= 0 && colIdx < headerCells.length
      ? headerCells[colIdx]
      : headerCells[headerCells.length - 1] ?? null;
  if (targetHeader && targetHeader.getAttribute(headerAttr) !== '1') {
    targetHeader.setAttribute(headerAttr, '1');
  }

  const cols = Array.from(tableEl.querySelectorAll<HTMLElement>('colgroup col'));
  if (colIdx >= 0 && colIdx < cols.length && cols[colIdx].getAttribute(colAttr) !== '1') {
    cols[colIdx].setAttribute(colAttr, '1');
  }
}

function syncRowWrapAttr(cell: HTMLElement, mountParent: HTMLElement): void {
  const hasAnyAction =
    cell.getAttribute(LIBRARY_PIN_CELL_ATTR) === '1' ||
    cell.getAttribute(LIBRARY_TAG_CELL_ATTR) === '1';

  if (hasAnyAction) {
    if (mountParent !== cell && mountParent.getAttribute(LIBRARY_PIN_WRAP_ATTR) !== '1') {
      mountParent.setAttribute(LIBRARY_PIN_WRAP_ATTR, '1');
    }
    return;
  }

  if (mountParent !== cell) {
    mountParent.removeAttribute(LIBRARY_PIN_WRAP_ATTR);
  }
  cell.querySelectorAll(`[${LIBRARY_PIN_WRAP_ATTR}]`).forEach((el) => {
    el.removeAttribute(LIBRARY_PIN_WRAP_ATTR);
  });
}

/**
 * Mounts or updates a compact 1-click Pin / Unpin icon button right next to the trailing
 * `⋮` options menu on a `/library` row without reparenting Angular nodes.
 */
export function syncLibraryRowPinButton(
  row: LibraryRowInfo,
  spec: LibraryRowPinSpec | null,
  callbacks: LibraryRowPinCallbacks = {}
): void {
  const { cell, mountParent, menuEl } = findRowOptionsSlot(row);
  if (!cell || !mountParent) return;

  const existing = cell.querySelector<HTMLButtonElement>(
    `button[${LIBRARY_PIN_BTN_ATTR}="1"]`
  );

  if (!spec) {
    if (existing) {
      pinCallbacksMap.delete(existing);
      existing.remove();
    }
    cell.removeAttribute(LIBRARY_PIN_CELL_ATTR);
    syncRowWrapAttr(cell, mountParent);
    syncLibraryActionColumnHeader(
      cell,
      LIBRARY_PIN_CELL_ATTR,
      LIBRARY_PIN_HEADER_ATTR,
      LIBRARY_PIN_COL_ATTR,
      false
    );
    return;
  }

  const doc = cell.ownerDocument || document;
  ensureLibraryPageStyles(doc);

  const label = spec.isPinned ? 'Unpin chat' : 'Pin chat';
  const title = spec.title?.trim() || label;
  const sig = `${spec.isPinned ? 1 : 0}|${title}`;

  const btn = existing ?? doc.createElement('button');
  if (!existing) {
    btn.type = 'button';
    btn.className = 'aispp-lib-pin-btn';
    btn.setAttribute(LIBRARY_PIN_BTN_ATTR, '1');
    btn.setAttribute('data-aispp-root', '1');
    btn.addEventListener('click', (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      pinCallbacksMap.get(btn)?.onToggle?.();
    });
  }

  pinCallbacksMap.set(btn, callbacks);

  if (btn.getAttribute('data-aispp-pin-sig') !== sig) {
    btn.setAttribute('data-aispp-pin-sig', sig);
    btn.classList.toggle('is-pinned', spec.isPinned);
    btn.setAttribute('aria-pressed', String(spec.isPinned));
    btn.setAttribute('aria-label', label);
    btn.setAttribute('title', title);
    while (btn.firstChild) {
      btn.removeChild(btn.firstChild);
    }
    btn.appendChild(buildPinSvgIcon(doc, spec.isPinned));
  }

  if (menuEl && menuEl.parentElement === mountParent) {
    if (btn.parentElement !== mountParent || btn.nextSibling !== menuEl) {
      mountParent.insertBefore(btn, menuEl);
    }
  } else if (btn.parentElement !== mountParent) {
    mountParent.appendChild(btn);
  }

  if (cell.getAttribute(LIBRARY_PIN_CELL_ATTR) !== '1') {
    cell.setAttribute(LIBRARY_PIN_CELL_ATTR, '1');
  }
  syncRowWrapAttr(cell, mountParent);
  syncLibraryActionColumnHeader(
    cell,
    LIBRARY_PIN_CELL_ATTR,
    LIBRARY_PIN_HEADER_ATTR,
    LIBRARY_PIN_COL_ATTR,
    true
  );
}

/**
 * Mounts or updates a compact Tag trigger button immediately LEFT of the Pin button
 * (or left of the native `⋮` options menu when Pin is absent) without shifting `⋮`.
 */
export function syncLibraryRowTagButton(
  row: LibraryRowInfo,
  spec: LibraryRowTagButtonSpec | null,
  callbacks: LibraryRowTagButtonCallbacks = {}
): void {
  const { cell, mountParent, menuEl } = findRowOptionsSlot(row);
  if (!cell || !mountParent) return;

  const existing = cell.querySelector<HTMLButtonElement>(
    `button[${LIBRARY_TAG_BTN_ATTR}="1"]`
  );

  if (!spec) {
    if (existing) {
      tagBtnCallbacksMap.delete(existing);
      existing.remove();
    }
    cell.removeAttribute(LIBRARY_TAG_CELL_ATTR);
    syncRowWrapAttr(cell, mountParent);
    syncLibraryActionColumnHeader(
      cell,
      LIBRARY_TAG_CELL_ATTR,
      LIBRARY_TAG_HEADER_ATTR,
      LIBRARY_TAG_COL_ATTR,
      false
    );
    return;
  }

  const doc = cell.ownerDocument || document;
  ensureLibraryPageStyles(doc);

  const hasTags = spec.tagCount > 0;
  const isOpen = Boolean(spec.active);
  const label = hasTags ? `Edit tags (${spec.tagCount})` : 'Add tags';
  const title = spec.title?.trim() || label;
  const sig = `${hasTags ? 1 : 0}|${spec.tagCount}|${isOpen ? 1 : 0}|${title}`;

  const btn = existing ?? doc.createElement('button');
  if (!existing) {
    btn.type = 'button';
    btn.className = 'aispp-lib-tag-btn';
    btn.setAttribute(LIBRARY_TAG_BTN_ATTR, '1');
    btn.setAttribute('data-aispp-root', '1');
    btn.setAttribute('aria-haspopup', 'dialog');
    btn.addEventListener('click', (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      tagBtnCallbacksMap.get(btn)?.onClick?.(btn);
    });
  }

  tagBtnCallbacksMap.set(btn, callbacks);

  if (btn.getAttribute('data-aispp-tag-sig') !== sig) {
    btn.setAttribute('data-aispp-tag-sig', sig);
    btn.classList.toggle('has-tags', hasTags);
    btn.classList.toggle('is-open', isOpen);
    btn.setAttribute('aria-expanded', String(isOpen));
    btn.setAttribute('aria-label', label);
    btn.setAttribute('title', title);
    while (btn.firstChild) {
      btn.removeChild(btn.firstChild);
    }
    btn.appendChild(buildTagSvgIcon(doc, hasTags));
  }

  const pinBtn = mountParent.querySelector<HTMLButtonElement>(
    `:scope > button[${LIBRARY_PIN_BTN_ATTR}="1"]`
  );
  const anchorNode =
    pinBtn ?? (menuEl && menuEl.parentElement === mountParent ? menuEl : null);

  if (anchorNode) {
    if (btn.parentElement !== mountParent || btn.nextSibling !== anchorNode) {
      mountParent.insertBefore(btn, anchorNode);
    }
  } else if (btn.parentElement !== mountParent) {
    mountParent.appendChild(btn);
  }

  if (cell.getAttribute(LIBRARY_TAG_CELL_ATTR) !== '1') {
    cell.setAttribute(LIBRARY_TAG_CELL_ATTR, '1');
  }
  syncRowWrapAttr(cell, mountParent);
  syncLibraryActionColumnHeader(
    cell,
    LIBRARY_TAG_CELL_ATTR,
    LIBRARY_TAG_HEADER_ATTR,
    LIBRARY_TAG_COL_ATTR,
    true
  );
}

export function clearLibraryRowEnhancements(doc: Document = document): void {
  doc.querySelectorAll(`[${LIBRARY_ROW_HIDDEN_ATTR}]`).forEach((el) => {
    el.removeAttribute(LIBRARY_ROW_HIDDEN_ATTR);
  });
  doc.querySelectorAll(`[${LIBRARY_BUCKET_HEADER_ATTR}]`).forEach((el) => {
    el.removeAttribute(LIBRARY_BUCKET_HEADER_ATTR);
    el.classList.remove('aispp-lib-bucket-start', 'aispp-lib-bucket-first');
  });
  doc.querySelectorAll('.aispp-lib-bucket-start, .aispp-lib-bucket-first').forEach((el) => {
    el.classList.remove('aispp-lib-bucket-start', 'aispp-lib-bucket-first');
  });
  doc.querySelectorAll(`[${LIBRARY_COMPACT_ATTR}]`).forEach((el) => {
    el.removeAttribute(LIBRARY_COMPACT_ATTR);
  });
  doc.querySelectorAll(`[${LIBRARY_UPDATED_DISPLAY_ATTR}="1"]`).forEach((el) => {
    el.remove();
  });
  doc.querySelectorAll(`[${LIBRARY_UPDATED_ENHANCED_ATTR}]`).forEach((el) => {
    el.removeAttribute(LIBRARY_UPDATED_ENHANCED_ATTR);
  });
  doc.querySelectorAll(`[${LIBRARY_NATIVE_UPDATED_ATTR}]`).forEach((el) => {
    el.removeAttribute(LIBRARY_NATIVE_UPDATED_ATTR);
  });
  doc.querySelectorAll(`[${LIBRARY_ROW_META_ATTR}="1"]`).forEach((el) => {
    el.remove();
  });
  doc.querySelectorAll(`[${LIBRARY_BADGES_ATTR}="1"]`).forEach((el) => {
    el.remove();
  });
  doc.querySelectorAll(`[${LIBRARY_PIN_BTN_ATTR}="1"]`).forEach((el) => {
    el.remove();
  });
  doc.querySelectorAll(`[${LIBRARY_PIN_CELL_ATTR}]`).forEach((el) => {
    el.removeAttribute(LIBRARY_PIN_CELL_ATTR);
  });
  doc.querySelectorAll(`[${LIBRARY_PIN_HEADER_ATTR}]`).forEach((el) => {
    el.removeAttribute(LIBRARY_PIN_HEADER_ATTR);
  });
  doc.querySelectorAll(`[${LIBRARY_PIN_COL_ATTR}]`).forEach((el) => {
    el.removeAttribute(LIBRARY_PIN_COL_ATTR);
  });
  doc.querySelectorAll(`[${LIBRARY_TAG_BTN_ATTR}="1"]`).forEach((el) => {
    el.remove();
  });
  doc.querySelectorAll(`[${LIBRARY_TAG_CELL_ATTR}]`).forEach((el) => {
    el.removeAttribute(LIBRARY_TAG_CELL_ATTR);
  });
  doc.querySelectorAll(`[${LIBRARY_TAG_HEADER_ATTR}]`).forEach((el) => {
    el.removeAttribute(LIBRARY_TAG_HEADER_ATTR);
  });
  doc.querySelectorAll(`[${LIBRARY_TAG_COL_ATTR}]`).forEach((el) => {
    el.removeAttribute(LIBRARY_TAG_COL_ATTR);
  });
  doc.querySelectorAll(`[${LIBRARY_PIN_WRAP_ATTR}]`).forEach((el) => {
    el.removeAttribute(LIBRARY_PIN_WRAP_ATTR);
  });
  unmountLibraryToolbar(doc);
  doc.querySelectorAll(`style[${LIBRARY_STYLE_ATTR}="1"]`).forEach((el) => {
    el.remove();
  });
}
