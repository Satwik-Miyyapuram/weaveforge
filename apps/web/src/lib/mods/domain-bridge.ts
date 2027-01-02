import type {
  ModCanvasesApi,
  ModExperimentsApi,
  ModLogbookApi,
  ModNotesApi,
  ModPapersApi,
  ModPlanApi,
  ModProjectsApi,
  ModReadingListsApi,
  ModRelationsApi,
  ModReportApi,
  ModSearchApi,
  ModTagsApi,
  ModWorkspaceFsApi,
} from "@weaveforge/mod-api";
import type {
  ExperimentStatus,
  MilestoneStatus,
  NewExperimentInput,
  NewLogEntryInput,
  NewMilestoneInput,
  NewPaperInput,
  NewPaperRelationInput,
  NewReaderAnnotation,
  NewReadingListInput,
  NewReportSectionInput,
  NewVaultPageInput,
  PaperRef,
  PaperStatus,
  ReportStatus,
} from "@weaveforge/core";

import { getContainer } from "@/bootstrap";
import { scaffoldNewPaperNote } from "@/features/papers/application/parts-2";
import { switchActiveProject } from "@/features/projects/ui/project-provider";
import { getReaderPdfByteCache } from "@/features/reader/application/parts-3";
import { activeWorkspaceFs } from "@/features/workspace/application/workspace-folder";
import { clearAllScreenCaches } from "@/lib/cache/parts-2";
import { emitModEvent } from "./mod-events";

export interface ModDomainApis {
  papers: ModPapersApi;
  notes: ModNotesApi;
  canvases: ModCanvasesApi;
  readingLists: ModReadingListsApi;
  relations: ModRelationsApi;
  experiments: ModExperimentsApi;
  plan: ModPlanApi;
  logbook: ModLogbookApi;
  report: ModReportApi;
  tags: ModTagsApi;
  projects: ModProjectsApi;
  search: ModSearchApi;
  workspace: ModWorkspaceFsApi;
}

const EMPTY_CANVAS = JSON.stringify({ nodes: [], edges: [] }, null, 2);

/**
 * Direct CRUD bridge over `getContainer()` and `activeWorkspaceFs()`.
 * Resolved dynamically per call so session resets and project switches stay current.
 */
export function createModDomainApis(): ModDomainApis {
  const requireFs = () => {
    const fs = activeWorkspaceFs();
    if (!fs) throw new Error("No workspace folder is open.");
    return fs;
  };

  return {
    papers: {
      list: () => getContainer().papers.listPapers(),
      get: (id) => getContainer().papers.getPaper(id),
      async add(input) {
        const c = getContainer();
        const { paper, created } = await c.papers.addPaper.add(input as unknown as NewPaperInput);
        if (created) {
          const saved = await scaffoldNewPaperNote(paper, c.papers.updatePaper);
          await c.zotero.autoPush(saved).catch(() => undefined);
          emitModEvent("paper:created", saved);
          return saved;
        }
        return paper;
      },
      async importRef(ref, status) {
        const c = getContainer();
        const { paper, created } = await c.papers.importPaper.importRef(
          ref as PaperRef,
          (status as PaperStatus | undefined) ?? "to_read",
        );
        if (created) {
          const saved = await scaffoldNewPaperNote(paper, c.papers.updatePaper);
          await c.zotero.autoPush(saved).catch(() => undefined);
          emitModEvent("paper:created", saved);
          return saved;
        }
        return paper;
      },
      async update(id, patch) {
        const up = getContainer().papers.updatePaper;
        let last: unknown = null;
        if (typeof patch.title === "string") last = await up.setTitle(id, patch.title);
        if (typeof patch.status === "string") last = await up.setStatus(id, patch.status as PaperStatus);
        if (typeof patch.summary === "string") last = await up.setSummary(id, patch.summary);
        if (patch.rating === undefined || typeof patch.rating === "number") {
          if ("rating" in patch) last = await up.setRating(id, patch.rating as number | undefined);
        }
        if ("doi" in patch || "arxivId" in patch) {
          last = await up.setIdentifiers(id, {
            doi: patch.doi as string | undefined,
            arxivId: patch.arxivId as string | undefined,
          });
        }
        const finalPaper = last ?? (await getContainer().papers.getPaper(id));
        emitModEvent("paper:updated", finalPaper);
        return finalPaper;
      },
      async remove(id) {
        const c = getContainer();
        const paper = await c.papers.getPaper(id);
        if (!paper) return;
        await c.papers.deletePaper(paper);
        emitModEvent("paper:deleted", { id });
      },
      async hasPdf(id) {
        return (await getReaderPdfByteCache()?.has(id)) ?? false;
      },
      async attachPdf(id, bytes) {
        const cache = getReaderPdfByteCache();
        if (!cache) throw new Error("Open a workspace folder first to attach a PDF.");
        const buf =
          bytes instanceof Uint8Array
            ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
            : bytes;
        await cache.set(id, buf as ArrayBuffer);
        emitModEvent("paper:updated", { id, pdfAttached: true });
      },
      getAnnotations: (paperId) => getContainer().papers.listReaderAnnotations(paperId),
      async addAnnotation(input) {
        const paperId = String((input as { paperId?: string }).paperId ?? "");
        if (!paperId) throw new Error("paperId is required to add an annotation");
        const saved = await getContainer().papers.createReaderAnnotation(
          paperId,
          input as unknown as NewReaderAnnotation,
        );
        emitModEvent("paper:updated", { id: paperId });
        return saved;
      },
    },

    notes: {
      list: () => getContainer().vault.listPages(),
      get: (id) => getContainer().vault.getPage(id),
      async create(input) {
        const page = await getContainer().vault.manageVaultPage.add(input as unknown as NewVaultPageInput);
        emitModEvent("note:created", page);
        return page;
      },
      async update(id, patch) {
        const page = await getContainer().vault.manageVaultPage.update(id, patch);
        emitModEvent("note:saved", page);
        return page;
      },
      async rename(id, title) {
        const page = await getContainer().vault.manageVaultPage.update(id, { title });
        emitModEvent("note:saved", page);
        return page;
      },
      async remove(id) {
        await getContainer().vault.manageVaultPage.remove(id);
        emitModEvent("note:deleted", { id });
      },
    },

    canvases: {
      async list() {
        const pages = await getContainer().vault.listPages();
        return pages.filter((p) => p.kind === "canvas");
      },
      async get(id) {
        const page = await getContainer().vault.getPage(id);
        return page?.kind === "canvas" ? page : null;
      },
      async create(title, canvasJson) {
        const page = await getContainer().vault.manageVaultPage.add({
          title,
          kind: "canvas",
          body: canvasJson ?? EMPTY_CANVAS,
        });
        emitModEvent("canvas:saved", page);
        return page;
      },
      async update(id, canvasJson) {
        const page = await getContainer().vault.manageVaultPage.update(id, { body: canvasJson });
        emitModEvent("canvas:saved", page);
        return page;
      },
      async remove(id) {
        await getContainer().vault.manageVaultPage.remove(id);
        emitModEvent("note:deleted", { id });
      },
    },

    readingLists: {
      list: () => getContainer().readingLists.allLists(),
      get: (id) => getContainer().readingLists.getList(id),
      create: (input) =>
        getContainer().readingLists.manageReadingList.createList(input as unknown as NewReadingListInput),
      update: (id, patch) =>
        getContainer().readingLists.manageReadingList.updateList(id, patch as { name?: string; color?: string }),
      remove: (id) => getContainer().readingLists.manageReadingList.removeList(id),
      listItems: (listId) => getContainer().readingLists.listItems(listId),
      addItem: (listId, item) =>
        item.paperId
          ? getContainer().readingLists.manageReadingList.addPaperToList(listId, item.paperId)
          : item.vaultPageId
            ? getContainer().readingLists.manageReadingList.addNoteToList(listId, item.vaultPageId)
            : Promise.reject(new Error("Specify paperId or vaultPageId")),
      removeItem: (listId, item) =>
        item.paperId
          ? getContainer().readingLists.manageReadingList.removePaperFromList(listId, item.paperId)
          : item.vaultPageId
            ? getContainer().readingLists.manageReadingList.removeNoteFromList(listId, item.vaultPageId)
            : Promise.reject(new Error("Specify paperId or vaultPageId")),
    },

    relations: {
      async list() {
        const data = await getContainer().graph.loadScreenData();
        return data.relations;
      },
      add: (input) => getContainer().graph.addRelation.add(input as unknown as NewPaperRelationInput),
      remove: (id) => getContainer().graph.removeRelation(id),
    },

    experiments: {
      list: () => getContainer().experiments.loadExperiments(),
      get: (id) => getContainer().experiments.getExperiment(id),
      async create(input) {
        const created = await getContainer().experiments.manageExperiment.add(
          input as unknown as NewExperimentInput,
        );
        emitModEvent("experiment:created", created);
        return created;
      },
      async update(id, patch) {
        const mgr = getContainer().experiments.manageExperiment;
        let last: unknown = null;
        if (typeof patch.status === "string") {
          last = await mgr.setStatus(id, patch.status as ExperimentStatus);
        }
        if (typeof patch.resultNote === "string") {
          last = await mgr.setResultNote(id, patch.resultNote);
        }
        if (patch.metrics && typeof patch.metrics === "object") {
          last = await mgr.recordMetrics(id, patch.metrics as Record<string, unknown>);
        }
        if (Array.isArray(patch.artifacts)) {
          last = await mgr.addArtifacts(id, patch.artifacts as string[]);
        }
        const finalExp = last ?? (await getContainer().experiments.getExperiment(id));
        emitModEvent("experiment:updated", finalExp);
        return finalExp;
      },
      async remove(id) {
        await getContainer().experiments.manageExperiment.remove(id);
        emitModEvent("experiment:deleted", { id });
      },
      getMetrics: (experimentId) => getContainer().experiments.metricHistory(experimentId),
    },

    plan: {
      async list() {
        const data = await getContainer().plan.loadScreenData();
        return data.milestones;
      },
      get: (id) => getContainer().plan.getMilestone(id),
      async create(input) {
        const saved = await getContainer().plan.manageMilestone.add(input as unknown as NewMilestoneInput);
        emitModEvent("plan:updated", saved);
        return saved;
      },
      async update(id, patch) {
        const saved = await getContainer().plan.manageMilestone.update(id, patch);
        emitModEvent("plan:updated", saved);
        return saved;
      },
      async setStatus(id, status) {
        const saved = await getContainer().plan.manageMilestone.setStatus(id, status as MilestoneStatus);
        emitModEvent("plan:updated", saved);
        return saved;
      },
      async remove(id) {
        await getContainer().plan.manageMilestone.remove(id);
        emitModEvent("plan:updated", { id, deleted: true });
      },
    },

    logbook: {
      list: () => getContainer().logbook.loadEntries(),
      async get(id) {
        const all = await getContainer().logbook.loadEntries();
        return all.find((e) => e.id === id) ?? null;
      },
      async create(input) {
        const entry = await getContainer().logbook.addLogEntry.add(input as unknown as NewLogEntryInput);
        emitModEvent("logbook:created", entry);
        return entry;
      },
      async update(id, patch) {
        const existing = (await getContainer().logbook.loadEntries()).find((e) => e.id === id);
        const body = typeof patch.body === "string" ? patch.body : (existing?.body ?? "");
        const kind = (patch.kind as "daily" | "weekly" | undefined) ?? existing?.kind ?? "daily";
        const updated = await getContainer().logbook.addLogEntry.update(id, { body, kind });
        emitModEvent("logbook:updated", updated);
        return updated;
      },
      async remove(id) {
        await getContainer().logbook.addLogEntry.remove(id);
        emitModEvent("logbook:updated", { id, deleted: true });
      },
    },

    report: {
      async listSections() {
        const data = await getContainer().report.loadScreenData();
        return data.flat;
      },
      getSection: (id) => getContainer().report.getSection(id),
      async createSection(input) {
        const section = await getContainer().report.manageReportSection.add(
          input as unknown as NewReportSectionInput,
        );
        emitModEvent("report:updated", section);
        return section;
      },
      async updateSection(id, patch) {
        const mgr = getContainer().report.manageReportSection;
        let last: unknown = null;
        if (typeof patch.title === "string") last = await mgr.setTitle(id, patch.title);
        if (typeof patch.status === "string") last = await mgr.setStatus(id, patch.status as ReportStatus);
        if (typeof patch.wordCount === "number") last = await mgr.setProgress(id, patch.wordCount);
        if (typeof patch.notes === "string") last = await mgr.setNotes(id, patch.notes);
        if ("parentId" in patch) last = await mgr.setParent(id, (patch.parentId as string | null) ?? null);
        const finalSec = last ?? (await getContainer().report.getSection(id));
        emitModEvent("report:updated", finalSec);
        return finalSec;
      },
      async removeSection(id) {
        const c = getContainer();
        const section = await c.report.getSection(id);
        if (!section) return;
        await c.report.removeSection(section);
        emitModEvent("report:updated", { id, deleted: true });
      },
    },

    tags: {
      list: () => getContainer().dashboard.statsPorts().listTags(),
      async add(entityKind, id, tag) {
        if (entityKind === "paper") {
          await getContainer().papers.manageTags.mergeTags(id, [tag]);
        } else {
          const note = await getContainer().vault.getPage(id);
          if (!note) return;
          const clean = tag.replace(/^#/, "").trim();
          if (!clean) return;
          const nextBody = `${note.body ?? ""}\n#${clean}`.trim();
          await getContainer().vault.manageVaultPage.update(id, { body: nextBody });
        }
      },
      async remove(entityKind, id, tag) {
        if (entityKind === "paper") {
          await getContainer().papers.manageTags.removeManualTag(id, tag);
        } else {
          const note = await getContainer().vault.getPage(id);
          if (!note) return;
          const clean = tag.replace(/^#/, "").trim();
          if (!clean) return;
          const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          const nextBody = (note.body ?? "")
            .replace(new RegExp(`#${escaped}(?![A-Za-z0-9_-])`, "g"), "")
            .trim();
          await getContainer().vault.manageVaultPage.update(id, { body: nextBody });
        }
      },
    },

    projects: {
      async current() {
        const c = getContainer();
        const id = c.projects.context.projectId;
        if (!id) return null;
        const all = await c.projects.listProjects();
        return all.find((p) => p.id === id) ?? null;
      },
      list: () => getContainer().projects.listProjects(),
      create: (name) => getContainer().projects.manageProject.create({ name }),
      async switch(projectId) {
        const c = getContainer();
        const all = await c.projects.listProjects();
        if (!all.some((p) => p.id === projectId)) {
          throw new Error(`Unknown project id: ${projectId}`);
        }
        if (!switchActiveProject(projectId)) {
          if (c.projects.context.projectId !== projectId) {
            void import("@/features/search/application/parts-1").then((m) => m.stopAutoIndex());
            c.search?.invalidate();
          }
          clearAllScreenCaches();
          c.projects.context.projectId = projectId;
          c.projects.watchProject(projectId);
        }
        emitModEvent("project:switched", { projectId });
      },
    },

    search: {
      async query(text, opts) {
        const search = getContainer().search;
        const hits = search.search(text, {
          limit: opts?.limit ?? 25,
          kinds: opts?.kinds as never,
        });
        return [...hits];
      },
    },

    workspace: {
      async readText(path) {
        try {
          return await requireFs().readText(path);
        } catch {
          return null;
        }
      },
      writeText: (path, text) => requireFs().writeFile(path, text),
      async readBytes(path) {
        try {
          return await requireFs().readFile(path);
        } catch {
          return null;
        }
      },
      async writeBytes(path, bytes) {
        const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
        await requireFs().writeFile(path, data);
      },
      async list(dir = "") {
        const entries = await requireFs().list(dir);
        return entries.map((e) => ({
          name: e.path.split("/").pop() ?? e.path,
          path: e.path,
          isDir: e.kind === "dir",
        }));
      },
      async stat(path) {
        const info = await requireFs().stat(path);
        if (!info) return null;
        return { path: info.path, isDir: info.kind === "dir", size: info.size };
      },
      rename: (from, to) => requireFs().rename(from, to),
      remove: (path) => requireFs().remove(path),
    },
  };
}
