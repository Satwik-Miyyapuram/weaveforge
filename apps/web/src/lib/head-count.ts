/**
 * The header count line (design rules §3). A screen states its count as one
 * string, "41 papers · 17 read · 9 skimmed"; the header shows the first part
 * as muted text and the rest as chips coloured by their state word.
 */

export type State = "active" | "done" | "attention" | "problem" | "idle";

const STATE_OF: readonly [RegExp, State][] = [
  [/\b(overdue|failed|blocked|conflict|late)/i, "problem"],
  [/\b(waiting|skimmed|review|due|unsent|not sent|suggest)/i, "attention"],
  [/\b(reading|running|active|new|open|ticked)/i, "active"],
  [/\b(read|done|finished|accepted|best)/i, "done"],
];

/** The state a word names; problem words win over the rest. */
export function stateOf(text: string): State {
  return STATE_OF.find(([re]) => re.test(text))?.[1] ?? "idle";
}

/**
 * The status key a chip's word names, so the chip takes that status's own
 * colour token (card-tint.css) like every card and select does: one status,
 * one colour. Undefined when the word is no status.
 */
const STATUS_OF: readonly [RegExp, string][] = [
  [/\bto read\b/i, "to_read"],
  [/\bskimmed\b/i, "skimmed"],
  [/\breading\b/i, "reading"],
  [/\bread\b/i, "read"],
  [/\bin progress\b/i, "in_progress"],
  [/\bplanned\b/i, "planned"],
  [/\bdone\b/i, "done"],
  [/\brunning\b/i, "running"],
  [/\bfailed\b/i, "failed"],
  [/\bblocked\b/i, "blocked"],
];

/** Status keys card-tint.css gives a colour token. */
const STATUS_KEYS = new Set([
  "to_read", "planned", "reading", "running", "in_progress", "drafting", "weekly",
  "read", "done", "daily", "skimmed", "review", "failed", "blocked", "abandoned", "not_started",
]);

/** The status key for a chip's word, or for a raw status value; undefined when none has a token. */
export function statusKey(text: string | null | undefined): string | undefined {
  if (!text) return undefined;
  if (STATUS_KEYS.has(text)) return text;
  return STATUS_OF.find(([re]) => re.test(text))?.[1];
}

export interface HeadCount {
  lead: string;
  chips: { text: string; state: State; status?: string }[];
}

/** A count line split into lead and chips, or null when it is not a count. */
export function headCount(line: string | undefined): HeadCount | null {
  const parts = (line ?? "").split(/\s+[·•]\s+/).map((s) => s.trim()).filter(Boolean);
  const [lead, ...rest] = parts;
  if (!lead || !/^\d/.test(lead)) return null;
  return {
    lead,
    chips: rest.filter((t) => !/^0\s/.test(t)).map((text) => {
      const status = statusKey(text);
      return status ? { text, state: stateOf(text), status } : { text, state: stateOf(text) };
    }),
  };
}
