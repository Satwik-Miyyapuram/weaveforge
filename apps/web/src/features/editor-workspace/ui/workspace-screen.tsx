"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";

import { getContainer } from "@/bootstrap";
import type { EditorHandleRef } from "@/components/editor-handle";
import { formatError } from "@/lib/format-error";
import type { CiteCompletion } from "@/lib/hooks/use-cite-links";
import { readyCore } from "@/lib/rust-core";
import { copyText } from "@/lib/parts";
import { requestShortcuts } from "@/lib/parts-2";
import { registerUnsavedWork } from "@/lib/unsaved-work";
import { showToast } from "@/lib/toast";
import { deletedMessage, removeLater } from "@/lib/toast/index";

import { useProject } from "@/features/projects";
import { useWikilinkCreateMode } from "@/lib/wikilink-create-preference";
import {
  CLOSED_TABS_KEPT,
  commandForChord,
  type Document,
  isTypingTarget,
  layoutForLink,
  type LinkOpen,
  loadWorkspace,
  NoteSaves,
  EXPLORER_WIDTH_DEFAULT,
  readClosedTabs,
  readExplorerWidth,
  readHidden,
  readLayout,
  type WorkspaceData,
  writeClosedTabs,
  writeExplorerWidth,
  writeHidden,
  writeLayout,
} from "../application/parts";
import { linksHereCount, relinkRenamed } from "../application/relink";
import { headingItems, PALETTE_COMMANDS, tagItems, type ScreenCommand } from "../application/quick-open-mode";
import { PaneNote, WorkspaceError } from "./pane-note";
import {
  breadcrumbs,
  creationKindFor,
  creationTarget,
  type Draft,
  draftMakes,
  duplicatePlan,
  hasInkView,
  hasLazyBody,
  isCreatableKind,
  isDocumentKind,
  kindOwner,
  openingTab,
  openModeFor,
  segmentsFor,
} from "@weaveforge/wasm";
import type { PaneLayout, PaneSplit, TabRef, WorkspaceTreeNode } from "@weaveforge/wasm";
import type { ExplorerSection } from "../application/parts";
import type { SaveBody } from "@/features/collab";
import { DocumentHost, isCanvasDocument, type DocumentMetrics } from "./document-host";
import { CanvasDocument } from "./canvas-document";
import { ExplorerPanel } from "./explorer-panel";
import { ExplorerResizer } from "./explorer-resizer";
import { useFocusMode } from "./use-focus-mode";
import { HydratingDocument, useNoteBodies } from "./use-note-bodies";
import { useLinkTargets } from "./use-link-targets";
import { useOutline } from "./use-outline";
import { requestedTab, useReturnRefresh } from "./use-return-refresh";
import { useScreenActive } from "@/lib/hooks/use-screen-active";
import { useScreenShown } from "@/lib/screen-shown";
import { FocusGlyph } from "@/components/focus-glyph";
import { holdOpenNotes } from "@/features/workspace/application/parts-3";
import { PaneView, openTabs } from "./pane-view";
import { QuickOpenDialog } from "./quick-open-dialog";
import { StatusBar, saveState, type SegmentKey } from "./status-bar";
import { FormError } from "@/components/form-error";
import { DESKTOP_BREAKPOINT_PX, isMacPlatform } from "@/lib/parts";
import { ScreenLoader } from "@/components/weaveforge-loader";
import { IconButton } from "@/components/button";

/** `byKey` without the entries of documents no longer open; `byKey` itself when nothing closed. */
function keepOpen<T>(byKey: Record<string, T>, open: ReadonlySet<string>): Record<string, T> {
  const keys = Object.keys(byKey);
  if (keys.every((key) => open.has(key))) return byKey;
  return Object.fromEntries(keys.filter((key) => open.has(key)).map((key) => [key, byKey[key]!]));
}

/** The image button with no document under it: greyed, so never pressed. */

function store(): Storage | undefined {
  return typeof localStorage === "undefined" ? undefined : localStorage;
}

/**
 * The desktop editor: the workspace as a stack of explorer sections and a set
 * of panes.
 *
 * Everything here is wiring. The trees come from `workspace-tree.ts`, the
 * layout rules from `pane-tree.ts`, the per-kind decisions from `ui/kind.ts`,
 * the renderer choice from `ui/document-host.tsx`, and the editors are the same
 * collaborative markdown stack the note, paper and report screens already use —
 * this screen only decides which of them a tab points at and how a save gets
 * home.
 */
export function WorkspaceScreen() {
  const projectId = useProject().current?.id ?? null;
  const [documents, setDocuments] = useState<Document[] | null>(null);
  const [completions, setCompletions] = useState<CiteCompletion[]>([]);
  const [tree, setTree] = useState<WorkspaceTreeNode[]>([]);
  const [listsTree, setListsTree] = useState<WorkspaceTreeNode[]>([]);
  const [membership, setMembership] = useState<ReadonlyMap<string, string[]>>(new Map());
  // The Overleaf rows come after the rest; until then an Overleaf tab waits.
  const [overleafPending, setOverleafPending] = useState(false);
  const [layout, setLayout] = useState<PaneLayout>(() => readyCore().emptyLayout());
  // The layout a window keydown acts on, read without re-binding the listener.
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const [error, setError] = useState<string | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  /** Tabs closed this session, newest last, for `⌘⇧T`. */
  const closedRef = useRef<TabRef[]>([]);
  // The explorer's draft row: what it will make and where. Owned here so the
  // `⌘N` chord and the panel's own buttons start the same thing.
  const [draft, setDraft] = useState<Draft | null>(null);
  const [explorerHidden, setExplorerHidden] = useState(false);
  const { focus, toggleFocus } = useFocusMode();
  const onScreen = useScreenActive();
  useScreenShown("workspace", documents != null);
  // `F2`: a count, so the explorer's rename starts once per press.
  const [renameRequest, setRenameRequest] = useState(0);
  // The chord handler is bound once; it reads the document on screen through
  // a ref rather than closing over a stale one.
  const activeDocRef = useRef<Document | undefined>(undefined);
  const folderIdsRef = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => setExplorerHidden(readHidden(store())), []);
  // The explorer's dragged width, per device like `hidden`.
  const [explorerWidth, setExplorerWidth] = useState(EXPLORER_WIDTH_DEFAULT);
  useEffect(() => setExplorerWidth(readExplorerWidth(store())), []);
  const keepExplorerWidth = useCallback((width: number) => writeExplorerWidth(store(), width), []);
  // On a phone there is no room for the explorer beside a document: at 375px
  // the two shared the width, the tree's labels truncated to a letter and the
  // PDF's own toolbar sat over the page. There the explorer is a drawer over
  // the document, closed once something is opened from it, and its state is
  // not written back — a phone closing it must not hide it on the desktop.
  const [phone, setPhone] = useState(false);
  useEffect(() => {
    const query = window.matchMedia(`(max-width: ${DESKTOP_BREAKPOINT_PX - 1}px)`);
    const sync = () => setPhone(query.matches);
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);
  const hasOpenTab = openTabs(layout).length > 0;
  // A note open here can hold typing not yet saved; an outside edit to it waits for review.
  const openNoteIds = openTabs(layout).flatMap((tab) => (hasInkView(tab.kind) ? [tab.id] : [])).join(" ");
  useEffect(() => (openNoteIds ? holdOpenNotes(openNoteIds.split(" ")) : undefined), [openNoteIds]);
  useEffect(() => {
    if (phone && hasOpenTab) setExplorerHidden(true);
    // Only when the width crosses, or the first document arrives: the drawer
    // stays where the person put it after that.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phone, hasOpenTab]);
  const toggleExplorer = useCallback(() => {
    setExplorerHidden((current) => {
      if (!phone) writeHidden(store(), !current);
      return !current;
    });
  }, [phone]);
  const createMode = useWikilinkCreateMode();
  // One handle per open document, so the pane's image button reaches the
  // editor in the tab it sits over. The boxes outlive their editors: a handle
  // is null until the lazily-loaded editor mounts and null again once it is
  // gone, which is what Insert → Image from file… checks for.
  const handles = useRef(new Map<string, EditorHandleRef>());
  const handleFor = useCallback((tab: TabRef): EditorHandleRef => {
    const key = readyCore().tabKey(tab);
    let handle = handles.current.get(key);
    if (!handle) {
      handle = { current: null };
      handles.current.set(key, handle);
    }
    return handle;
  }, []);
  const hostCallbacks = useRef(
    new Map<string, { onSave: SaveBody; onMetrics: (metrics: DocumentMetrics) => void }>(),
  );
  const [metrics, setMetrics] = useState<Record<string, DocumentMetrics>>({});
  // A closed tab's editor unmounts, so its handle and metrics go with it; a
  // tab switch hides rather than unmounts, and keeps both.
  useEffect(() => {
    const open = readyCore().openTabKeys(layout);
    for (const key of handles.current.keys()) if (!open.has(key)) handles.current.delete(key);
    for (const key of hostCallbacks.current.keys()) if (!open.has(key)) hostCallbacks.current.delete(key);
    setMetrics((current) => keepOpen(current, open));
  }, [layout]);
  // Saves are debounced inside the editor, so a window closed a keystroke after
  // typing can have a write still in flight. Counted rather than a boolean:
  // several panes can be saving at once.
  const [pending, setPending] = useState(0);
  // A write that failed leaves the document dirty — "Saved" would be a lie.
  const [dirty, setDirty] = useState(false);
  // Read by the close guard, which is registered once.
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;
  const pendingRef = useRef(0);
  const { bodies: hydrated, hydrate } = useNoteBodies(setDocuments, setError);
  // One save of a note at a time, each naming the body the last one stored.
  // Made once and kept: a new one would drop the queues of saves in flight.
  // `hydrated` is `useNoteBodies`'s ref map, the same map every render.
  const noteSavesRef = useRef<NoteSaves | null>(null);
  noteSavesRef.current ??= new NoteSaves(hydrated);
  const noteSaves = noteSavesRef.current;
  // Each reload's number: late Overleaf rows apply only to the newest load.
  const loadRef = useRef(0);
  const reload = useCallback(async () => {
    const load = ++loadRef.current;
    const data = await loadWorkspace(hydrated);
    const put = (next: WorkspaceData) => {
      setDocuments(next.documents);
      setCompletions(next.completions);
      setTree(next.tree);
      setListsTree(next.listsTree);
      setMembership(next.membership);
    };
    put(data);
    setOverleafPending(Boolean(data.withOverleaf));
    data.withOverleaf?.().then(
      (next) => {
        if (load !== loadRef.current) return;
        put(next);
        setOverleafPending(false);
      },
      (err: unknown) => {
        if (load !== loadRef.current) return;
        setOverleafPending(false);
        setError(formatError(err));
      },
    );
    return data;
  }, [hydrated]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        // The restored tabs' note bodies load alongside the workspace, not
        // after it, so the tabs open with their text rather than a loader.
        const saved = readLayout(store(), projectId);
        closedRef.current = readClosedTabs(store(), projectId);
        for (const tab of readyCore().closedTabs(saved, readyCore().emptyLayout())) {
          if (hasLazyBody(tab.kind)) hydrate(tab);
        }
        const data = await reload();
        if (cancelled) return;
        const loaded = data.documents;
        // Restore last session's panes, minus tabs whose entity is gone — a
        // layout outlives the documents in it. A tab restored with no mode was
        // never switched by hand, so it takes its document's opening mode: the
        // same answer a click on it in the explorer gets.
        const open = new Set(loaded.map((doc) => readyCore().tabKey(doc)));
        const bodyOf = new Map(loaded.map((doc) => [readyCore().tabKey(doc), doc.body]));
        // An Overleaf tab whose rows are still coming is kept, not pruned.
        const late = (tab: TabRef) => Boolean(data.withOverleaf) && tab.kind === "overleaf";
        let restored = readyCore().pruneLayout(saved, (tab) => readyCore().isPreviewTab(tab) || open.has(readyCore().tabKey(tab)) || late(tab));
        // `?open=kind:id` is how another screen hands a document over — the
        // note screen's Edit on a handwritten note, which only this screen can
        // write in. It opens on top of the restored panes, then leaves the URL
        // so a reload does not open it again.
        const requested = requestedTab();
        if (requested && open.has(readyCore().tabKey(requested))) {
          restored = readyCore().openTab(restored, requested);
          writeLayout(store(), restored, projectId);
        }
        if (requested) window.history.replaceState(null, "", window.location.pathname);
        setLayout(readyCore().hydrateTabModes(restored, (tab) => openModeFor(tab.kind, bodyOf.get(readyCore().tabKey(tab)) ?? "")));
      } catch (err) {
        if (!cancelled) setError(formatError(err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [reload, hydrate, projectId]);

  const apply = useCallback((next: PaneLayout) => {
    const gone = readyCore().closedTabs(layoutRef.current, next);
    if (gone.length > 0) {
      closedRef.current = [...closedRef.current, ...gone].slice(-CLOSED_TABS_KEPT);
      writeClosedTabs(store(), closedRef.current, projectId);
    }
    writeLayout(store(), next, projectId);
    setLayout(next);
    return next;
  }, [projectId]);
  const openDoc = useCallback((doc: Document) => void apply(readyCore().openTab(layoutRef.current, openingTab(doc.kind, doc.id, doc.body))), [apply]);
  useReturnRefresh(reload, openDoc, setError);

  const byKey = useMemo(
    () => new Map((documents ?? []).map((doc) => [readyCore().tabKey(doc), doc])),
    [documents],
  );

  // The preview pane shows the last document focused outside it, so it keeps
  // its page while the person clicks into it.
  const previewOfRef = useRef<TabRef | undefined>(undefined);
  const previewOf = readyCore().previewSource(layout, previewOfRef.current);
  previewOfRef.current = previewOf;

  const labelFor = useCallback(
    (tab: TabRef) => {
      if (readyCore().isPreviewTab(tab)) {
        return previewOf ? `Preview · ${byKey.get(readyCore().tabKey(previewOf))?.title || "Untitled"}` : "Preview";
      }
      return byKey.get(readyCore().tabKey(tab))?.title || "Untitled";
    },
    [byKey, previewOf],
  );

  const documentsRef = useRef(documents);
  documentsRef.current = documents;

  const save = useCallback(
    async (tab: TabRef, body: string, meta?: { sessionDigests?: readonly string[]; baseBody?: string }): Promise<string | void> => {
      // A body may only go back to the store once the full one has come in.
      // The editor is not mounted before that, but an editor that saved the
      // 320-character preview would overwrite the note with it — a loss the
      // store cannot undo — so the door is barred here as well.
      const doc = documentsRef.current?.find((d) => d.kind === tab.kind && d.id === tab.id);
      if (hasLazyBody(tab.kind) && doc && !doc.hydrated) {
        setError("This note is still loading; the edit was not saved.");
        return;
      }
      const container = getContainer();
      pendingRef.current += 1;
      setPending(pendingRef.current);
      try {
        // Which use case writes a body, as a lookup rather than an
        // `if (kind === …)` chain. It cannot live in `ui/kind.ts` — the values
        // are container calls, and that table is pure data — but it is the same
        // kind of per-kind column, and it is the one an ink note adds a row to.
        // A note's save names the body its edit was built on (the canvas says
        // which; else the last stored body, else the loaded one), so an edit
        // someone else saved since is merged in or kept as a copy, never
        // overwritten. It resolves the stored body, which differs when merged.
        const saveNote = (id: string, next: string) =>
          noteSaves.run(id, doc?.body, async (chained) => {
            const base = meta?.baseBody ?? chained;
            const saved = await container.vault.manageVaultPage.update(id, {
              body: next,
              ...(base !== undefined ? { baseBody: base } : {}),
              ...(meta?.sessionDigests ? { sessionDigests: meta.sessionDigests } : {}),
            });
            if (saved.conflictCopyId) {
              setError(
                "Someone else changed this note at the same time. Your text was saved; theirs is kept as a conflict copy beside it.",
              );
              void reload();
            }
            return saved.body;
          });
        const writers: Record<string, (id: string, next: string) => Promise<unknown>> = {
          vault_page: saveNote,
          // An ink note is a vault page whose body starts with the ink header (§4.1).
          ink_page: saveNote,
          paper: (id, next) => container.papers.updatePaper.setSummary(id, next),
          report_section: (id, next) => container.report.manageReportSection.setNotes(id, next),
          // A log entry is markdown, so the editor's text *is* the entry's body.
          // The kind is not ours to write: see LogbookFacade.saveEntryBody.
          log_entry: (id, next) => container.logbook.saveEntryBody(id, next),
        };
        const result = await writers[tab.kind]?.(tab.id, body);
        const stored = typeof result === "string" ? result : body;
        setDirty(false);
        // A note's queue keeps its stored body; another kind keeps the one sent.
        if (hasLazyBody(tab.kind) && typeof result !== "string") hydrated.set(tab.id, body);
        setDocuments((current) =>
          (current ?? []).map((doc) =>
            doc.kind === tab.kind && doc.id === tab.id ? { ...doc, body: stored, hydrated: true } : doc,
          ),
        );
        return stored;
      } catch (err) {
        setDirty(true);
        setError(formatError(err));
        // The live editor and the canvas (the callers that pass `meta`)
        // must know the save failed: they retry, or take back a saved-body mark, and
        // keeps the edit dirty, and compaction must not trust the body.
        // Others fire and forget, so for them the notice is the report.
        if (meta) throw err;
      } finally {
        pendingRef.current -= 1;
        setPending(pendingRef.current);
      }
    },
    [hydrated, noteSaves, reload],
  );

  // The browser only honours the guard if the handler is registered before the
  // close is attempted, so it lives here rather than being added when a save
  // starts.
  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (pendingRef.current <= 0 && !dirtyRef.current) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);
  // The same count, for "Update now", which restarts the app without a close (S13).
  useEffect(() => registerUnsavedWork(() => pendingRef.current + (dirtyRef.current ? 1 : 0)), []);

  const active = readyCore().activeTabRef(layout);
  const activeKeyOf = active ? readyCore().tabKey(active) : undefined;

  const { links, tags } = useLinkTargets(documents);

  const openLink = useCallback(
    (tab: TabRef, how: LinkOpen = "here") => {
      // A wikilink in Read mode opens the target's tab. There is no
      // click-to-edit at the caret: source and rendered positions do not map,
      // and pretending they do is where live-preview editors go wrong.
      apply(layoutForLink(layout, tab, how));
    },
    [apply, layout],
  );

  // A new note, from the explorer's button, the new-note chord, a "Create
  // note" completion row or a click on an unresolved link. Made through the
  // same use case `/notes` uses, reloaded so the tree and the link lists see
  // it, then opened as a tab. Titles are unique, so a title that exists
  // already opens rather than fails.
  const createNote = useCallback(
    async (
      input: { title: string; parentId?: string; ink?: boolean; folder?: boolean; canvas?: boolean },
      opts: { open?: boolean } = {},
    ) => {
      const wanted = readyCore().normalizeTitleKey(input.title);
      const existing = (documents ?? []).find(
        (doc) => isCreatableKind(doc.kind) && readyCore().normalizeTitleKey(doc.title) === wanted,
      );
      // An ink note is born with its header and no text layer; the host writes
      // the first page's chunk when there is a first stroke.
      const body = input.ink ? readyCore().writeInkNoteBody(readyCore().defaultInkNoteMeta(), "") : undefined;
      const id = existing
        ? existing.id
        : (
            await getContainer().vault.manageVaultPage.add({
              title: input.title,
              parentId: input.parentId,
              ...(body !== undefined ? { body } : {}),
              ...(input.folder ? { folder: true } : {}),
              // A canvas starts as an empty board; the vault writes its body.
              ...(input.canvas ? { kind: "canvas" as const } : {}),
            })
          ).id;
      if (!existing) await reload();
      const kind = existing ? existing.kind : input.ink ? "ink_page" : "vault_page";
      if (opts.open !== false) apply(readyCore().openTab(layout, { kind, id }));
    },
    [apply, documents, layout, reload],
  );

  const duplicateDoc = useCallback(
    async (doc: Document) => {
      const plan = duplicatePlan(doc, documents ?? []);
      if (!plan) return;
      const { id } = await getContainer().vault.manageVaultPage.add({ ...plan, parentId: plan.parentId ?? undefined });
      await reload();
      apply(readyCore().openTab(layoutRef.current, { kind: doc.kind === "ink_page" ? "ink_page" : "vault_page", id }));
    },
    [apply, documents, reload],
  );

  // `⌘D`: a copy of the note on screen, beside it, opened.
  const duplicateActive = useCallback(async () => {
    const doc = activeDocRef.current;
    if (doc) await duplicateDoc(doc);
  }, [duplicateDoc]);

  /**
   * The explorer's draft row, submitted. A note or folder goes through
   * `createNote` — a folder *is* a note, one that will hold children — and a
   * section through the report's use case. A failure (a duplicate title, an
   * empty one) rejects, and the panel prints it under the row.
   */
  const createFromDraft = useCallback(
    async (target: Draft, title: string) => {
      if (target.root === "report") {
        const section = await getContainer().report.manageReportSection.add({
          title,
          parentId: target.parentId ?? undefined,
        });
        await reload();
        apply(readyCore().openTab(layout, { kind: "report_section", id: section.id }));
        return;
      }
      const makes = draftMakes(target.kind);
      await createNote(
        { title, parentId: target.parentId ?? undefined, ink: makes.ink, folder: makes.folder, canvas: makes.canvas },
        { open: makes.opens },
      );
    },
    [apply, createNote, layout, reload],
  );

  const renameNode = useCallback(
    async (node: WorkspaceTreeNode, title: string) => {
      if (!node.id) return;
      // Which surface owns this kind is the table's answer, not a condition
      // here: a section is renamed by the report, every other document by the
      // vault (§3.3).
      if (kindOwner(node.kind) === "report") {
        await getContainer().report.manageReportSection.setTitle(node.id, title);
      } else {
        const oldTitle =
          documentsRef.current?.find((d) => d.kind === node.kind && d.id === node.id)?.title ?? node.label;
        const vault = getContainer().vault;
        await vault.manageVaultPage.update(node.id, { title });
        // N1: the notes that linked to the old title follow the rename.
        const noteIds = (documentsRef.current ?? []).filter((d) => d.kind === "vault_page").map((d) => d.id);
        const changed = await relinkRenamed(noteIds, oldTitle, title, {
          getBody: async (id) => (await vault.getPage(id))?.body ?? null,
          saveBody: async (id, body, baseBody) => {
            await noteSaves.run(id, baseBody, async () => (await vault.manageVaultPage.update(id, { body, baseBody })).body);
          },
        });
        if (changed.length > 0) {
          showToast(`Updated links in ${changed.length} note${changed.length === 1 ? "" : "s"}`);
        }
      }
      await reload();
    },
    [noteSaves, reload],
  );

  // N2: how many notes link to a row, for the hint beside its rename box.
  const linksHere = useCallback(
    (node: WorkspaceTreeNode) => (node.id ? linksHereCount(documentsRef.current ?? [], node.id) : 0),
    [],
  );

  const moveNode = useCallback(
    async (node: WorkspaceTreeNode, parentId: string | null) => {
      if (!node.id) return;
      if (kindOwner(node.kind) === "report") {
        await getContainer().report.manageReportSection.setParent(node.id, parentId);
      } else {
        await getContainer().vault.manageVaultPage.update(node.id, { parentId });
      }
      await reload();
    },
    [reload],
  );

  // N5: the explorer's Delete, with Undo (rule D-07): the delete runs when the toast closes.
  const deleteNode = useCallback(
    (node: WorkspaceTreeNode) => {
      const id = node.id;
      if (!id) return;
      removeLater({
        key: `explorer:${node.key}`,
        message: deletedMessage(node.label, "Note"),
        remove: () => getContainer().vault.manageVaultPage.remove(id),
        onDeleted: () => void reload(),
      });
    },
    [reload],
  );

  const createFromLink = useCallback(
    (title: string, opts?: { open?: boolean }) => {
      void createNote({ title }, opts).catch((err) => setError(formatError(err)));
    },
    [createNote],
  );

  // One save and one metrics callback per open document, kept across renders,
  // so the memoised hosts of other tabs skip this tab's keystrokes (0.9.6 N2).
  // `save` only reads the tab's kind and id, which its key fixes.
  const saveRef = useRef(save);
  saveRef.current = save;
  const callbacksFor = useCallback((tab: TabRef) => {
    const key = readyCore().tabKey(tab);
    let callbacks = hostCallbacks.current.get(key);
    if (!callbacks) {
      callbacks = {
        onSave: (body, meta) => saveRef.current(tab, body, meta),
        onMetrics: (next) => setMetrics((current) => ({ ...current, [key]: next })),
      };
      hostCallbacks.current.set(key, callbacks);
    }
    return callbacks;
  }, []);
  // Only the previewed document's live text, so typing elsewhere leaves
  // renderDocument as it was.
  const previewText = previewOf ? metrics[readyCore().tabKey(previewOf)]?.text : undefined;

  const renderDocument = useCallback(
    (tab: TabRef) => {
      if (readyCore().isPreviewTab(tab)) {
        const source = previewOf ? byKey.get(readyCore().tabKey(previewOf)) : undefined;
        if (!previewOf || !source?.hydrated) {
          return <PaneNote message="Open a note to preview it." actions={[{ label: "New note", run: () => setDraft({ kind: creationKindFor(undefined), ...creationTarget(creationKindFor(undefined), undefined, folderIdsRef.current) }) }]} />;
        }
        return (
          <DocumentHost
            key={readyCore().tabKey(previewOf)}
            tab={previewOf}
            mode="read"
            body={previewText ?? source.body}
            links={links}
            onSave={(body: string) => save(previewOf, body)}
            onOpenLink={openLink}
            onCreateNote={createMode === "create" ? createFromLink : undefined}
            onError={setError}
          />
        );
      }
      const key = readyCore().tabKey(tab);
      const doc = byKey.get(key);
      if (!doc && overleafPending && tab.kind === "overleaf") {
        return <ScreenLoader status="Loading Overleaf…" showTips={false} compact />;
      }
      if (!doc) {
        return (
          <PaneNote
            message="This document is no longer in the workspace."
            actions={[
              { label: "Close tab", run: () => apply(readyCore().pruneLayout(layoutRef.current, (t) => readyCore().tabKey(t) !== key)) },
              { label: "Find a note", run: () => setPaletteOpen(true) },
            ]}
          />
        );
      }
      if (!doc.hydrated) return <HydratingDocument tab={tab} hydrate={hydrate} />;
      if (isCanvasDocument(doc)) {
        return <CanvasDocument key={key} doc={doc} documents={documents ?? []} onSave={(body, base) => save(tab, body, { baseBody: base })} onOpen={openDoc} />;
      }
      return (
        <DocumentHost
          tab={tab}
          mode={readyCore().tabMode(tab)}
          body={doc.body}
          links={links}
          completions={completions}
          tags={tags}
          onSave={callbacksFor(tab).onSave}
          onMetrics={callbacksFor(tab).onMetrics}
          onOpenLink={openLink}
          onCreateNote={createMode === "create" ? createFromLink : undefined}
          handleRef={handleFor(tab)}
          onError={setError}
          inlinePreview={false}
        />
      );
    },
    [byKey, documents, openDoc, links, completions, tags, openLink, save, createMode, createFromLink, handleFor, callbacksFor, hydrate, previewOf, previewText, overleafPending, apply],
  );

  // Insert ▾ → Picture in Text: a picture on disk at the caret of the focused
  // editor. Drag and paste already work inside the editor; this is the third way in.
  const onInsertImage = useCallback(
    (tab: TabRef, file: File) => {
      const handle = handleFor(tab).current;
      // Null only in the moment before the lazily-loaded editor has mounted.
      if (!handle) {
        setError("The editor is still loading — try that again in a moment.");
        return;
      }
      setError(null);
      handle.insertFiles([file]);
    },
    [handleFor],
  );

  // One mount per open document, not per visible tab, so the same note in two
  // panes is the same editor twice rather than two documents.
  const documentNodes = useMemo(() => readyCore().flattenTree(tree), [tree]);
  folderIdsRef.current = useMemo(() => readyCore().folderIdsOf(tree), [tree]);

  const { outline, jumpToHeading } = useOutline(activeKeyOf ? metrics[activeKeyOf]?.text ?? byKey.get(activeKeyOf)?.body ?? "" : "");

  // The explorer's sections. Files is the mirror folder; Reading lists is a
  // view over the same documents; Outline is a view over the one on screen.
  const sections: ExplorerSection[] = useMemo(
    () => [
      { id: "files", title: "Files", tree },
      { id: "lists", title: "Reading lists", tree: listsTree },
      { id: "outline", title: "Outline", tree: outline, collapsedByDefault: true },
    ],
    [tree, listsTree, outline],
  );

  // Breadcrumbs are per pane, because a split shows two documents and each
  // one has its own path.
  const crumbsFor = useCallback(
    (tab: TabRef) => {
      // The preview shows another document, so it shows that one's path.
      const shown = readyCore().isPreviewTab(tab) ? previewOf : tab;
      return shown ? breadcrumbs({ kind: shown.kind, id: shown.id }, tree, listsTree) : [];
    },
    [tree, listsTree, previewOf],
  );
  // A canvas is a note kept as `.canvas`, so its suffix is the file's, not the note kind's.
  const suffixFor = useCallback(
    (tab: TabRef) => {
      const doc = byKey.get(readyCore().tabKey(tab));
      return doc && isCanvasDocument(doc) ? ".canvas" : readyCore().kindSuffix(tab.kind);
    },
    [byKey],
  );


  const openNode = useCallback(
    (node: WorkspaceTreeNode, options: { split: boolean }) => {
      if (!node.id || !isDocumentKind(node.kind) || node.folder) return;
      const tab = openingTab(node.kind, node.id, byKey.get(readyCore().tabKey({ kind: node.kind, id: node.id }))?.body);
      apply(readyCore().openTab(options.split ? readyCore().splitPane(layout, layout.focusedPaneId, "row") : layout, tab));
      setPaletteOpen(false);
    },
    [apply, layout, byKey],
  );

  /** The newest closed tab whose document still exists and is not open again already. */
  const reopenTab = useCallback(() => {
    const open = readyCore().openTabKeys(layoutRef.current);
    while (closedRef.current.length > 0) {
      const tab = closedRef.current.at(-1)!;
      closedRef.current = closedRef.current.slice(0, -1);
      writeClosedTabs(store(), closedRef.current, projectId);
      if (byKey.has(readyCore().tabKey(tab)) && !open.has(readyCore().tabKey(tab))) return void apply(readyCore().openTab(layoutRef.current, tab));
    }
  }, [apply, byKey, projectId]);

  /** A workspace command, from its chord or from the palette's `>` list. */
  const runCommand = useCallback(
    (command: ScreenCommand) => {
      if (command === "quick-open") return setPaletteOpen(true);
      if (command === "duplicate-note") return void duplicateActive().catch((e) => setError(formatError(e)));
      if (command === "rename-doc") return void (setExplorerHidden(false), setRenameRequest((n) => n + 1));
      if (command === "show-shortcuts") return requestShortcuts("toggle");
      if (command === "reopen-tab") return reopenTab();
      if (command === "toggle-explorer") return toggleExplorer();
      if (command === "toggle-focus") return toggleFocus();
      if (command === "new-note") {
        // Into the on-screen note's or section's folder, else the top of Notes;
        // never Papers. The create table picks the kind, so a root sets its own.
        const doc = activeDocRef.current;
        const kind = creationKindFor(doc);
        setDraft({ kind, ...creationTarget(kind, doc, folderIdsRef.current) });
        return;
      }

      // Outside a state updater, so `apply`'s storage write runs once per chord.
      const next = readyCore().layoutForCommand(layoutRef.current, command);
      if (next !== layoutRef.current) apply(next);
    },
    [apply, duplicateActive, toggleExplorer, toggleFocus, reopenTab],
  );

  // The palette's `#`, `@` and `>` lists (N21). Tags are read from the bodies
  // loaded so far, so a tag past an unopened note's preview is not listed yet.
  const paletteExtras = useMemo(() => {
    if (!paletteOpen) return undefined;
    const nodeOf = new Map(documentNodes.map((node) => [`${node.kind}:${node.id}`, node]));
    const tagged = (documents ?? []).flatMap((doc) => {
      const node = nodeOf.get(`${doc.kind}:${doc.id}`);
      if (!node) return [];
      const tags = [...readyCore().extractHashtags(doc.body), ...(doc.tags ?? [])];
      return [{ key: node.key, title: doc.title, tags, node }];
    });
    const byNode = new Map(tagged.map((row) => [row.key, row.node]));
    return {
      tags: tagItems(tagged).map((item) => ({
        ...item,
        run: ({ split }: { split: boolean }) => {
          const node = byNode.get(item.docKey);
          if (node) openNode(node, { split });
        },
      })),
      headings: headingItems(outline).map((item) => ({ ...item, run: () => jumpToHeading(item.node) })),
      commands: PALETTE_COMMANDS.map(({ command, label }) => ({
        key: command,
        label,
        match: label,
        run: () => runCommand(command),
      })),
    };
  }, [paletteOpen, documents, documentNodes, outline, jumpToHeading, openNode, runCommand]);

  // On the window, not the shell: CodeMirror stops propagation of many keys,
  // and a shortcut must still work with focus inside it.
  useEffect(() => {
    // Hidden behind another screen (`workspace-host.tsx`): its chords are not ours.
    if (!onScreen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      // Only a chord this screen acts on is claimed: a ⌘-number with no tab
      // behind it falls through to the browser, which switches its own tabs.
      const command = commandForChord(event, readyCore().focusedTabCount(layoutRef.current));
      if (!command) return;
      if (isTypingTarget(event.target as HTMLElement | null)) return;
      // A key the document already handled (`⌘/` comment, `⌘B` bold, `⌘\`
      // clear) is the document's; elsewhere the workspace meaning applies.
      if (event.defaultPrevented) return;
      // The palette and the app sidebar own these and listen for them unhandled.
      if (command === "command-palette" || command === "workspace-search" || command === "toggle-sidebar") return;
      event.preventDefault();
      runCommand(command);
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onScreen, runCommand]);

  if (error && !documents) return <FormError>{error}</FormError>;
  if (!documents) return <ScreenLoader status="Loading workspace…" />;

  const activeDoc = activeKeyOf ? byKey.get(activeKeyOf) : undefined;
  activeDocRef.current = activeDoc;
  const activeTab = readyCore().activeTabRef(layout);
  const activeMode = activeTab ? readyCore().tabMode(activeTab) : undefined;
  const activeMetrics = activeKeyOf ? metrics[activeKeyOf] : undefined;
  const activeBody = activeMetrics?.text ?? activeDoc?.body ?? "";
  const core = readyCore();
  const stats = core.bodyStats(activeBody);

  // A canvas body is JSON: counting its words would count the JSON.
  const activeCanvas = activeDoc !== undefined && isCanvasDocument(activeDoc);
  const values: Partial<Record<SegmentKey, string>> = activeDoc
    ? {
        words: activeCanvas ? undefined : core.formatWords(stats.words),
        chars: activeCanvas ? undefined : `${core.formatCount(stats.chars)} chars`,
        cursor: activeMetrics?.cursor ? core.formatCursor(activeMetrics.cursor) : undefined,
        encoding: "UTF-8",
        language: activeCanvas ? "JSON Canvas" : "Markdown",
        branch: undefined,
      }
    : {};

  return (
    <div
      className={`workspace-shell${explorerHidden ? " is-explorer-hidden" : ""}${focus ? " is-focus" : ""}${phone ? " is-phone" : ""}`}
      style={{ "--workspace-explorer": `${explorerWidth}px` } as CSSProperties}
    >
      {focus ? (
        <span className="focus-exit">
          <IconButton size="sm" label="Exit focus" tip={`Exit focus (${readyCore().shortcutLabel("F11", isMacPlatform())})`} onClick={toggleFocus}>
            <FocusGlyph on />
          </IconButton>
        </span>
      ) : null}
      {explorerHidden ? (
        <span className="explorer-show">
          <IconButton size="sm" label="Show explorer" tip={`Show explorer (${readyCore().shortcutLabel("⌘B", isMacPlatform())})`} onClick={toggleExplorer}>
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <path d="M9 4v16" />
          </svg>
          </IconButton>
        </span>
      ) : null}
      <ExplorerPanel
        sections={sections}
        activeKey={activeKeyOf}
        activeDoc={activeDoc}
        renameRequest={renameRequest}
        listNames={membership}
        onOpen={(selection) => {
          // Opening a document reads it: a note with ink in it opens on the
          // sheet (§4.1), every other note or document in Read, and the PDF row
          // in the reader. `openModeFor` is that one answer, so this click and
          // `pane-tree`'s restore cannot disagree. The tab remembers whatever
          // mode you leave it in.
          const doc = (documents ?? []).find((d) => d.kind === selection.kind && d.id === selection.id);
          if (phone) setExplorerHidden(true);
          apply(readyCore().openTab(layout, openingTab(selection.kind, selection.id, doc?.body)));
        }}
        onStartNote={(paperId) => {
          // The paper document exists for every paper (it is the summary), so
          // "start note" is simply opening that tab — the same call the row's
          // own click makes. No new data path, and the button finally renders.
          apply(readyCore().openTab(layout, { kind: "paper", id: paperId }));
        }}
        onRelease={jumpToHeading}
        draft={draft}
        onDraft={setDraft}
        onCreate={createFromDraft}
        onRename={renameNode}
        linksHere={linksHere}
        onMove={moveNode}
        onOpenSplit={(node) => openNode(node, { split: true })}
        onDuplicate={(node) => {
          const doc = (documents ?? []).find((d) => d.kind === node.kind && d.id === node.id);
          if (doc) void duplicateDoc(doc).catch((e) => setError(formatError(e)));
        }}
        onDelete={deleteNode}
        onHide={toggleExplorer}
      />
      {explorerHidden || phone || focus ? null : (
        <ExplorerResizer width={explorerWidth} onWidth={setExplorerWidth} onCommit={keepExplorerWidth} />
      )}
      <PaneView
        focus={focus}
        layout={layout}
        labelFor={labelFor}
        renderDocument={renderDocument}
        onInsertImage={onInsertImage}
        crumbsFor={crumbsFor}
        suffixFor={suffixFor}
        onOpenCrumb={(crumb) => {
          if (!crumb.key) return;
          const [kind, ...rest] = crumb.key.split(":");
          const id = rest.join(":");
          if (kind && id) apply(readyCore().openTab(layout, { kind, id }));
        }}
        onActivate={(paneId, index) => apply(readyCore().activateTab(layout, paneId, index))}
        onClose={(paneId, index) => apply(readyCore().closeTab(layout, paneId, index))}
        onFocus={(paneId) => apply(readyCore().focusPane(layout, paneId))}
        onSplit={(paneId, direction) => apply(readyCore().splitPane(layout, paneId, direction))}
        onTabMenu={(paneId, index, command) => apply(readyCore().layoutForTabMenu(layout, paneId, index, command))}
        onTabExtra={(tab, action) => {
          if (action === "copy-link") {
            void copyText(`[[${labelFor(tab)}]]`).then((ok) => showToast(ok ? "Link copied" : "Could not copy the link"));
          } else if (action === "copy-path") {
            const path = documentNodes.find((n) => n.key === readyCore().tabKey(tab))?.path;
            if (!path) showToast("No path for this tab");
            else void copyText(path).then((ok) => showToast(ok ? "Path copied" : "Could not copy the path"));
          } else if (action === "reveal") {
            setExplorerHidden(false);
            apply(readyCore().openTab(layoutRef.current, tab));
          } else {
            reopenTab();
          }
        }}
        onToggleFocus={toggleFocus}
        onDropTab={(from, toPaneId, toIndex) => apply(readyCore().moveTab(layout, from, toPaneId, toIndex))}
        onRatio={(split: PaneSplit, ratio) => apply(readyCore().setRatio(layout, split, ratio))}
        onTogglePreview={() => apply(readyCore().togglePreview(layout))}
        onSetMode={(tab, mode) => apply(readyCore().setTabMode(layout, tab, mode))}
      />
      <StatusBar
        save={saveState({ pending, dirty })}
        segments={
          activeDoc
            ? segmentsFor(activeMode === "ink" && hasInkView(activeDoc.kind) ? "ink_page" : activeDoc.kind)
            : []
        }
        values={values}
      />
      {error ? <WorkspaceError message={error} onDismiss={() => setError(null)} /> : null}
      {paletteOpen ? (
        <QuickOpenDialog
          documents={documentNodes}
          extras={paletteExtras}
          onPick={openNode}
          onClose={() => setPaletteOpen(false)}
        />
      ) : null}
    </div>
  );
}
