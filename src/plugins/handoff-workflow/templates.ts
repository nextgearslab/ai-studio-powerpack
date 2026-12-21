export type HandoffTemplateId = 'universal' | 'coding' | 'custom';

export const HANDOFF_CLOSING_LINE =
  "You now have full context. Confirm you're caught up in 2–3 concise lines (mentioning the exact next step) and proceed/wait accordingly—do not repeat this brief back.";

export const UNIVERSAL_HANDOFF_TEMPLATE = `Create a dense, factual continuation brief so a brand-new chat can immediately resume our work with zero context loss.

Output requirements:
- Output ONLY a single fenced \`markdown\` code block — no preamble, no commentary before or after.
- Be dense, concrete, and factual. Preserve exact names, file paths, versions, numbers, identifiers, and constraints. No fluff or filler.
- Omit nothing essential; mark unknown items explicitly rather than guessing.
- Preserve both the exact technical state AND the user's collaboration/prompting preferences—and keep smaller pending ideas/follow-ups explicitly listed instead of silently dropping them.

Include these sections inside the fenced markdown block:
## 1. Goal
What we are trying to accomplish and what "done" looks like.

## 2. Current State
What is already completed, decided, verified, or in progress.

## 3. Key Context & Hard Rules
Essential facts, decisions, preferences, invariants, versions, and constraints that must be respected.

## 4. Dead Ends / Known Issues
Approaches already tried that failed, blockers, bugs, or caveats not to repeat.

## 5. Exact Next Step
The single clearest immediate action to take next.

## 6. Working Style & Collaboration Preferences (CRITICAL)
Capture specifically how the user wants the AI to respond and collaborate so the next chat feels identical from message #1: tone, verbosity/brevity, formatting rules, things to avoid/pet peeves, how tool/IDE prompts should be packaged (e.g. single bundled prompt vs split, verification & git commit rules, model/new-chat/screenshot recommendations), and any recurring workflow habits or constraints. Do NOT compress these into a single bullet.

## 7. Relevant Artifacts
(If any) Exact paths, URLs, snippets, specs, or outputs needed to continue.

End the brief inside the code block with this exact line:
${HANDOFF_CLOSING_LINE}`;

export const CODING_HANDOFF_TEMPLATE = `Create a dense, factual engineering handoff brief so a brand-new chat can immediately resume work on this repository with zero context loss.

Output requirements:
- Output ONLY a single fenced \`markdown\` code block — no preamble, no commentary before or after.
- Be dense, concrete, and factual. Preserve exact repo file paths, symbol names, CLI commands, versions, error messages, and numbers. No fluff or filler.
- Do not fabricate test results, diffs, or file contents; explicitly mark anything unverified.
- Preserve both the exact technical state AND the user's collaboration/prompting preferences—and keep smaller pending ideas/follow-ups explicitly listed instead of silently dropping them.

Include these sections inside the fenced markdown block:
## 1. Goal
The exact feature, bugfix, or refactor objective and acceptance criteria.

## 2. Current State
Completed edits (with exact repo paths & key symbols), in-progress work, and current git status/branch/commits if known.

## 3. Key Context & Hard Rules
Architecture invariants, layering rules, coding conventions, dependencies/versions, environment constraints, and user preferences.

## 4. Dead Ends / Known Issues
Failed attempts, flaky behavior, edge cases, lint/type/build errors, or remaining risks.

## 5. Exact Next Step
The single clearest next file edit, command, or verification step to execute.

## 6. Working Style & Collaboration Preferences (CRITICAL)
Capture specifically how the user wants the AI to respond and collaborate so the next chat feels identical from message #1: tone, verbosity/brevity, formatting rules, things to avoid/pet peeves, how tool/IDE prompts should be packaged (e.g. single bundled prompt vs split, verification & git commit rules, model/new-chat/screenshot recommendations), and any recurring workflow habits or constraints. Do NOT compress these into a single bullet.

## 7. Relevant Artifacts
(If any) Exact file paths, test suites, build/typecheck/test commands, verified test outcomes, and key config or schema snippets.

End the brief inside the code block with this exact line:
${HANDOFF_CLOSING_LINE}`;

export interface BuildHandoffPromptOptions {
  templateId: HandoffTemplateId;
  customTemplate?: string;
  customNote?: string;
}

export function getBaseTemplate(templateId: HandoffTemplateId, customTemplate?: string): string {
  if (templateId === 'coding') return CODING_HANDOFF_TEMPLATE;
  if (templateId === 'custom') {
    const trimmed = (customTemplate ?? '').trim();
    return trimmed.length > 0 ? trimmed : UNIVERSAL_HANDOFF_TEMPLATE;
  }
  return UNIVERSAL_HANDOFF_TEMPLATE;
}

export function buildHandoffPrompt(opts: BuildHandoffPromptOptions): string {
  const base = getBaseTemplate(opts.templateId, opts.customTemplate).trim();
  const note = (opts.customNote ?? '').trim();
  if (!note) return base;
  return `${base}\n\nAdditional Focus / Instructions:\n${note}`;
}
