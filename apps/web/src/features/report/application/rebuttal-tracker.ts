export type RebuttalStatus = "open" | "drafting" | "addressed";

export interface RebuttalItem {
  id: string;
  reviewer: string;
  code: string;
  comment: string;
  response: string;
  status: RebuttalStatus;
  linkedSectionId?: string;
  updatedAt: string;
}

const PREFIX = "wf.rebuttal.v1:";

export function loadRebuttals(projectId?: string | null): RebuttalItem[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(`${PREFIX}${projectId || "default"}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as RebuttalItem[]) : [];
  } catch {
    return [];
  }
}

export function saveRebuttals(projectId: string | null | undefined, items: readonly RebuttalItem[]): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(`${PREFIX}${projectId || "default"}`, JSON.stringify(items));
  } catch {
    // Ignore storage failures
  }
}

function escTex(s: string): string {
  return s.replace(/[&%$#_{}]/g, (ch) => `\\${ch}`);
}

/** Formats reviewer comments & author responses as a clean Markdown or LaTeX rebuttal letter. */
export function exportRebuttalLetter(
  items: readonly RebuttalItem[],
  format: "markdown" | "latex",
  sectionTitles?: ReadonlyMap<string, string>,
): string {
  if (items.length === 0) return "";
  const grouped = new Map<string, RebuttalItem[]>();
  for (const item of items) {
    const key = item.reviewer.trim() || "Reviewer";
    const list = grouped.get(key) ?? [];
    list.push(item);
    grouped.set(key, list);
  }

  if (format === "latex") {
    const blocks: string[] = ["\\section*{Response to Reviewers}"];
    for (const [reviewer, list] of grouped) {
      blocks.push(`\n\\subsection*{${escTex(reviewer)}}`);
      for (const item of list) {
        const sec = item.linkedSectionId ? sectionTitles?.get(item.linkedSectionId) : undefined;
        blocks.push(
          `\\paragraph{[${escTex(item.code)}] Comment:} \\emph{${escTex(item.comment)}}\n\n\\textbf{Response:} ${escTex(item.response || "TODO")}${sec ? ` (Updated section: \\emph{${escTex(sec)}})` : ""}`,
        );
      }
    }
    return blocks.join("\n");
  }

  const blocks: string[] = ["# Response to Reviewers"];
  for (const [reviewer, list] of grouped) {
    blocks.push(`\n## ${reviewer}`);
    for (const item of list) {
      const sec = item.linkedSectionId ? sectionTitles?.get(item.linkedSectionId) : undefined;
      blocks.push(
        `\n### ${item.code} (${item.status})\n> ${item.comment}\n\n**Response:** ${item.response || "_Pending_"}${sec ? `\n\n*Updated section:* ${sec}` : ""}`,
      );
    }
  }
  return blocks.join("\n");
}
