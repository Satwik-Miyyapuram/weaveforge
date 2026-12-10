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

export interface HeadCount {
  lead: string;
  chips: { text: string; state: State }[];
}

/** A count line split into lead and chips, or null when it is not a count. */
export function headCount(line: string | undefined): HeadCount | null {
  const parts = (line ?? "").split(/\s+[·•]\s+/).map((s) => s.trim()).filter(Boolean);
  const [lead, ...rest] = parts;
  if (!lead || !/^\d/.test(lead)) return null;
  return {
    lead,
    chips: rest.filter((t) => !/^0\s/.test(t)).map((text) => ({ text, state: stateOf(text) })),
  };
}
