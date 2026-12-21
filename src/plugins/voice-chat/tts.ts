/**
 * Splits long text into <= 210 char sentence chunks so Chrome's speechSynthesis
 * does not stall on long utterances.
 */
export function chunkTextForSpeech(text: string): string[] {
  const rawParts = text
    .split(/\n+/)
    .flatMap((line) => line.match(/[^.!?]+[.!?]+(?:\s|$)|[^.!?]+$/g) || [line])
    .map((s) => s.trim())
    .filter(Boolean);

  const chunks: string[] = [];
  let current = '';

  for (const part of rawParts) {
    if ((current + ' ' + part).trim().length <= 210) {
      current = (current + ' ' + part).trim();
    } else {
      if (current) chunks.push(current);
      if (part.length > 240) {
        const words = part.split(/\s+/);
        let buf = '';
        for (const w of words) {
          if ((buf + ' ' + w).trim().length > 190) {
            if (buf) chunks.push(buf);
            buf = w;
          } else {
            buf = (buf + ' ' + w).trim();
          }
        }
        current = buf;
      } else {
        current = part;
      }
    }
  }

  if (current) chunks.push(current);
  return chunks;
}

export function pickPreferredVoice(
  voices: SpeechSynthesisVoice[],
  preferredName: string
): SpeechSynthesisVoice | null {
  if (!voices.length) return null;
  if (preferredName) {
    const exact = voices.find((v) => v.name === preferredName);
    if (exact) return exact;
  }

  const checks: Array<(v: SpeechSynthesisVoice) => boolean> = [
    (v) => /natural/i.test(v.name) && /^en/i.test(v.lang),
    (v) => /google us english/i.test(v.name),
    (v) => /google uk english/i.test(v.name),
    (v) => /microsoft.*online/i.test(v.name) && /^en/i.test(v.lang),
    (v) => /^en-US/i.test(v.lang),
    (v) => /^en/i.test(v.lang),
  ];

  for (const check of checks) {
    const found = voices.find(check);
    if (found) return found;
  }
  return voices[0] ?? null;
}
