export type HandoffTemplateId = 'universal' | 'coding' | 'custom';

export interface TemplateOverrides {
  universal?: string;
  coding?: string;
  custom?: string;
}

export const HANDOFF_CLOSING_LINE =
  "You now have full context. Confirm you're caught up in 2–3 concise lines (reflecting the full scope and where we left off) and proceed/wait accordingly—do not repeat this brief back.";

export const UNIVERSAL_HANDOFF_TEMPLATE = `Create a Full-Chat Memory Transfer brief so a brand-new chat can embody this ENTIRE conversation from start to finish with zero context loss — NOT a narrow last-task ticket handoff.

Output requirements:
- Output ONLY a single fenced markdown code block wrapped in FOUR backticks (\`\`\`\`markdown ... \`\`\`\`) — no preamble, no commentary before or after.
- Any nested code blocks inside the brief (especially in Section 6) MUST use 3 backticks (\`\`\`) so they never prematurely close the outer 4-backtick fence.
- Fight recency bias: cover early, middle, and late turns with high fidelity — do NOT over-compress earlier topics or tunnel-vision on only the last message.
- Preserve exact names, paths, versions, numbers, decisions, parked/future ideas, and constraints. No fluff or filler.
- Clearly distinguish confirmed facts from unverified items, assumptions, and open questions — never fabricate or guess.

Include these sections inside the fenced markdown block:
## 1. Overall Scope & Topics Covered
The full purpose of this conversation plus every major topic, sub-project, or thread touched across the entire chat (early, middle, and late).

## 2. Complete Context & Chronological/Topical Memory
Everything established, decided, built, verified, corrected, or discussed from start to finish — preserving earlier foundational context as clearly as recent work. Mark confirmed facts vs. unverified items/open questions explicitly.

## 3. Working Style & User Preferences (CRITICAL)
Capture specifically how the user wants the AI to respond and collaborate so the next chat feels identical from message #1: exact tone, brevity/verbosity, formatting rules, pet peeves/things to avoid, how IDE/tool prompts should be packaged (e.g. single bundled prompt vs. split), verification/git/model/new-chat/screenshot preferences, and any recurring workflow habits or constraints. Do NOT compress these into a single bullet.

## 4. Open Threads, Parked Ideas & Known Gotchas
Dead ends already tried (don't repeat them), unresolved bugs/blockers, caveats, and future/side ideas mentioned anywhere in the chat — keep them explicitly listed instead of silently dropping them.

## 5. Where We Left Off Right Now
The current latest state at the end of the chat and the immediate next step or waiting point, clearly separated from the broader conversation history.

## 6. Verbatim Reference Details
Exact paths, commands, URLs, schemas, snippets, specs, identifiers, or values needed verbatim to continue accurately.

End the brief inside the code block with this exact line:
${HANDOFF_CLOSING_LINE}`;

export const CODING_HANDOFF_TEMPLATE = `Create a Full-Chat Memory Transfer brief for this engineering conversation so a brand-new chat can embody the ENTIRE session from start to finish with zero context loss — NOT a narrow last-task ticket handoff.

Output requirements:
- Output ONLY a single fenced markdown code block wrapped in FOUR backticks (\`\`\`\`markdown ... \`\`\`\`) — no preamble, no commentary before or after.
- Any nested code blocks inside the brief (especially in Section 6) MUST use 3 backticks (\`\`\`) so they never prematurely close the outer 4-backtick fence.
- Fight recency bias: cover early, middle, and late turns with high fidelity — do NOT over-compress earlier architecture/design decisions or tunnel-vision on only the last edit.
- Preserve exact repo file paths, symbol names, CLI commands, commits/branches, versions, error messages, test counts, decisions, parked/future ideas, and constraints. No fluff or filler.
- Clearly distinguish confirmed facts and verified test counts/outcomes from unverified items, assumptions, and open questions — never fabricate diffs, test results, or file contents.

Include these sections inside the fenced markdown block:
## 1. Overall Scope & Topics Covered
The full purpose of this session plus every feature, bugfix, refactor, design topic, or repo area touched across the entire chat (early, middle, and late).

## 2. Complete Context & Chronological/Topical Memory
Everything designed, decided, built, verified, refactored, or discussed from start to finish — including exact repo paths, key symbols, commits/branches, architecture invariants, layering rules, dependencies/versions, and verified test counts. Mark confirmed facts vs. unverified items/open questions explicitly.

## 3. Working Style & User Preferences (CRITICAL)
Capture specifically how the user wants the AI to respond and collaborate so the next chat feels identical from message #1: exact tone, brevity/verbosity, formatting rules, pet peeves/things to avoid, IDE workflow habits, how IDE/tool prompts should be packaged (e.g. single bundled prompt vs. split), verification/typecheck/build/test & git commit rules, and model/new-chat/screenshot preferences. Do NOT compress these into a single bullet.

## 4. Open Threads, Parked Ideas & Known Gotchas
Dead ends and failed attempts (don't repeat them), unresolved bugs/flaky behavior/edge cases, lint/type/build errors, remaining risks, and future/side ideas mentioned anywhere in the chat.

## 5. Where We Left Off Right Now
Current latest state of the repo, branch, and working tree at the end of the chat and the immediate next file edit, command, or verification step — clearly separated from the broader history.

## 6. Verbatim Reference Details
Exact repo paths, CLI commands, build/typecheck/test scripts, schemas, config snippets, error outputs, commit hashes, or values needed verbatim.

End the brief inside the code block with this exact line:
${HANDOFF_CLOSING_LINE}`;

export interface BuildHandoffPromptOptions {
  templateId: HandoffTemplateId;
  customTemplate?: string;
  templateOverrides?: TemplateOverrides;
  /** Optional one-off prompt text for this run (e.g. unsaved editor changes). */
  overrideText?: string;
  customNote?: string;
}

export function getFactoryTemplate(templateId: HandoffTemplateId): string {
  if (templateId === 'coding') return CODING_HANDOFF_TEMPLATE;
  return UNIVERSAL_HANDOFF_TEMPLATE;
}

export function getEffectiveOverride(
  templateId: HandoffTemplateId,
  customTemplate?: string,
  templateOverrides?: TemplateOverrides
): string | undefined {
  const override = templateOverrides?.[templateId];
  if (typeof override === 'string' && override.trim().length > 0) {
    return override.trim();
  }
  if (templateId === 'custom') {
    const legacy = (customTemplate ?? '').trim();
    if (legacy.length > 0) return legacy;
  }
  return undefined;
}

export function hasTemplateOverride(
  templateId: HandoffTemplateId,
  customTemplate?: string,
  templateOverrides?: TemplateOverrides
): boolean {
  const effective = getEffectiveOverride(templateId, customTemplate, templateOverrides);
  if (!effective) return false;
  if (templateId === 'custom') return true;
  return effective !== getFactoryTemplate(templateId).trim();
}

export function getBaseTemplate(
  templateId: HandoffTemplateId,
  customTemplate?: string,
  templateOverrides?: TemplateOverrides
): string {
  const override = getEffectiveOverride(templateId, customTemplate, templateOverrides);
  if (override) return override;
  return getFactoryTemplate(templateId);
}

export function buildHandoffPrompt(opts: BuildHandoffPromptOptions): string {
  const oneOff = (opts.overrideText ?? '').trim();
  const base =
    oneOff.length > 0
      ? oneOff
      : getBaseTemplate(opts.templateId, opts.customTemplate, opts.templateOverrides).trim();
  const note = (opts.customNote ?? '').trim();
  if (!note) return base;
  return `${base}\n\nAdditional Focus / Instructions:\n${note}`;
}
