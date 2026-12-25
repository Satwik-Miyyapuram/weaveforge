/**
 * What a project card and the "Recent activity" panel show: item counts, the
 * plan's progress and next milestone, and the most recently edited papers,
 * notes and runs. Read straight from the project folder; nothing is stored.
 */
import type { IWorkspaceFs, Milestone, Project } from "@weaveforge/core";

import { conflictBasePath } from "@/backend/providers/files/conflict-path";
import { FileMilestoneRepository } from "@/features/plan/infrastructure/file-milestone-repo";
import { readyCore } from "@/lib/rust-core";

export type ActivityKind = "paper" | "note" | "run";

export interface ActivityItem {
  kind: ActivityKind;
  path: string;
  title: string;
  modifiedAt: string;
  projectId: string;
  /** Workspace `?open=` key ("paper:<id>", "vault_page:<id>"); runs have none. */
  openKey?: string;
}

export interface ProjectOverview {
  counts: Record<ActivityKind, number>;
  done: number;
  total: number;
  next?: { title: string; due?: string };
  recent: ActivityItem[];
}

/** Recent items kept per project; the feed shows at most FEED_LIMIT of all. */
const RECENT_PER_PROJECT = 12;
export const FEED_LIMIT = 12;

/** Which kind of item a path inside a project folder is, or null for anything else. */
export function kindOf(path: string): ActivityKind | null {
  if (conflictBasePath(path) !== null) return null;
  const parts = path.split("/");
  // Ink stroke folders (`<note>.ink/`) hold no items of their own.
  if (parts.length < 2 || parts.some((p) => p.endsWith(".ink"))) return null;
  const folder = parts[0];
  if (path.endsWith(".paper.md")) return folder === "papers" ? "paper" : null;
  if (path.endsWith(".experiment.md")) return folder === "experiments" ? "run" : null;
  if (path.endsWith(".md")) return folder === "notes" ? "note" : null;
  return null;
}

/** File name without its suffix; a run also drops its `--<id>`. */
export function titleOf(path: string): string {
  const base = path.slice(path.lastIndexOf("/") + 1);
  if (base.endsWith(".experiment.md")) return base.slice(0, -".experiment.md".length).replace(/--[^-]+$/, "");
  if (base.endsWith(".paper.md")) return base.slice(0, -".paper.md".length);
  return base.replace(/\.(note|ink)?\.?md$/, "");
}

/** Done/total of the plan, and the first open milestone by target date. */
export function planProgress(milestones: readonly Pick<Milestone, "title" | "status" | "targetDate">[]): Pick<ProjectOverview, "done" | "total" | "next"> {
  const done = milestones.filter((m) => m.status === "done").length;
  const open = milestones
    .map((m, i) => ({ m, i }))
    .filter(({ m }) => m.status !== "done")
    .sort((a, b) => (a.m.targetDate ?? "￿").localeCompare(b.m.targetDate ?? "￿") || a.i - b.i);
  const first = open[0]?.m;
  const out: Pick<ProjectOverview, "done" | "total" | "next"> = { done, total: milestones.length };
  if (first) out.next = first.targetDate ? { title: first.title, due: first.targetDate } : { title: first.title };
  return out;
}

export interface DayGroup {
  label: "Today" | "Yesterday" | "This week";
  items: ActivityItem[];
}

const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** Newest first, grouped by local day; anything older than a week is left out. */
export function groupByDay(items: readonly ActivityItem[], now: Date, limit = FEED_LIMIT): DayGroup[] {
  const today = dayStart(now);
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime();
  const weekAgo = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 7).getTime();
  const groups: DayGroup[] = [
    { label: "Today", items: [] },
    { label: "Yesterday", items: [] },
    { label: "This week", items: [] },
  ];
  const sorted = [...items].sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
  let kept = 0;
  for (const item of sorted) {
    if (kept >= limit) break;
    const at = new Date(item.modifiedAt);
    if (Number.isNaN(at.getTime())) continue;
    const day = dayStart(at);
    const group = day >= today ? groups[0] : day >= yesterday ? groups[1] : day > weekAgo ? groups[2] : null;
    if (!group) continue;
    group.items.push(item);
    kept += 1;
  }
  return groups.filter((g) => g.items.length > 0);
}

const FOLDERS: Record<ActivityKind, string> = { paper: "papers", note: "notes", run: "experiments" };

/** Counts, plan progress and recent items of one project folder. */
export async function loadOverview(fs: IWorkspaceFs, project: Pick<Project, "id">): Promise<ProjectOverview> {
  const counts: Record<ActivityKind, number> = { paper: 0, note: 0, run: 0 };
  const found: ActivityItem[] = [];
  for (const kind of Object.keys(FOLDERS) as ActivityKind[]) {
    const dir = `${project.id}/${FOLDERS[kind]}`;
    if (!(await fs.stat(dir))) continue;
    for await (const entry of fs.walk(dir)) {
      if (entry.kind !== "file" || kindOf(entry.path.slice(project.id.length + 1)) !== kind) continue;
      counts[kind] += 1;
      found.push({ kind, path: entry.path, title: titleOf(entry.path), modifiedAt: entry.modifiedAt, projectId: project.id });
    }
  }
  const recent = found.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt)).slice(0, RECENT_PER_PROJECT);
  await Promise.all(recent.map((item) => withOpenKey(fs, item)));
  let milestones: Milestone[] = [];
  try {
    milestones = await new FileMilestoneRepository(fs, project.id).list();
  } catch {
    // An unreadable plan leaves the card without progress, not the page broken.
  }
  return { counts, ...planProgress(milestones), recent };
}

/** Fills the `?open=` key from the file's id, falling back to its path as the link index does. */
async function withOpenKey(fs: IWorkspaceFs, item: ActivityItem): Promise<void> {
  if (item.kind === "run") return;
  let id = item.path;
  try {
    const core = readyCore();
    const text = await fs.readText(item.path);
    if (item.kind === "paper") {
      const raw: unknown = core.paperRowFromFile(text).id;
      if (typeof raw === "string" && raw) id = raw;
    } else {
      id = core.frontmatterString(core.readFrontmatter(text).frontmatter, "weaveforge-id") || item.path;
    }
  } catch {
    // Unreadable: open by path.
  }
  item.openKey = `${item.kind === "paper" ? "paper" : "vault_page"}:${id}`;
}
