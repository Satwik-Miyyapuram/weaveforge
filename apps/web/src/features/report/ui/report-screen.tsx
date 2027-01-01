"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  type Paper,
  type ReportSection,
  type ReportSectionTreeNode,
} from "@weaveforge/core";
import { getContainer } from "@/bootstrap";
import { Modal } from "@/components/modal";
import { ScreenLoading } from "@/components/screen-loading";
import { usePinnedOwnerNames } from "@/features/sharing";
import { AddSectionForm } from "./add-section-form";
import { EmptyState } from "@/components/empty-state";
import { NavIcon } from "@/app/nav-icon";
import { useScreenData } from "@/lib/hooks/use-screen-data";
import { useDetailBack, useDetailPushFlag } from "@/lib/hooks/use-detail-back";
import { emptyArray, emptyMap } from "@/lib/parts";
import { usePinnedSharing } from "@/lib/hooks/use-pinned-sharing";
import type { ReportScreenData } from "@/features/report/application/parts";
import { SectionNote } from "./section-note";
import { rememberRecentTarget } from "@/lib/parts-2";
import { ScreenHead } from "@/components/screen-head";
import { FormError } from "@/components/form-error";
import { navTransition } from "@/lib/view-transition";
import { SectionRow, SectionCard } from "./section-card";
import { progressOf, collectSectionIds, patchSectionInTree, flattenParentOptions, sectionsEyebrow } from "./report-section-tree";
import { Button } from "@/components/button";
import { AddButton, MoreMenu } from "@/components/header-actions";
import { deferDelete, showToast, useHiddenKeys } from "@/lib/toast/index";
import { sectionKey } from "./remove-section";
import { readyCore } from "@/lib/rust-core";
import { extractCitedPapers, formatReferenceList, normalizeBibtexCiteKeys, type ReferenceStyle } from "../application/report-bibliography";
import { buildShareableResearchBundleHtml } from "../application/research-bundle-html";
import { SubmissionReadinessModal } from "./submission-readiness-modal";
import { RebuttalTrackerModal } from "./rebuttal-tracker-modal";
import { TablePasteModal } from "./table-paste-modal";

type ReportViewData = ReportScreenData & {
  ownerNames: Map<string, string>;
};

/**
 * Report sections outline. Overleaf link/export lives on `/report/overleaf`.
 */
export function ReportScreen() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const [composeOpen, setComposeOpen] = useState(false);
  const [readinessOpen, setReadinessOpen] = useState(false);
  const [readinessData, setReadinessData] = useState<{ sections: ReportSection[]; papers: Paper[] } | null>(null);
  const [rebuttalOpen, setRebuttalOpen] = useState(false);
  const [tablePasteOpen, setTablePasteOpen] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [openId, setOpenId] = useState<string | null>(null);
  const [guestSection, setGuestSection] = useState<ReportSection | null>(null);

  const isSharedView = searchParams.get("shared") === "1";
  const sectionFromUrl = searchParams.get("section");
  const appliedSectionFromUrl = useRef<string | null>(null);
  const sectionOpenGeneration = useRef(0);
  const { setPushed, consumePushed } = useDetailPushFlag();
  const goBackToList = useDetailBack("/report", "section", consumePushed);

  const openSectionById = useCallback(
    (id: string) => {
      const params = new URLSearchParams(searchParams.toString());
      params.set("section", id);
      setPushed();
      navTransition("forward", () => router.push(`/report?${params.toString()}`));
    },
    [router, searchParams, setPushed],
  );

  const loadScreen = useCallback(async (): Promise<ReportViewData> => {
    const data = await getContainer().report.loadScreenData();
    // Owner labels arrive separately — see usePinnedOwnerNames. Awaiting the
    // lab directory here delayed the whole screen by ~1.8s.
    return { ...data, ownerNames: emptyMap<string, string>() };
  }, []);

  const { data, loading, error: loadError, reload: load, setData } = useScreenData("report", loadScreen);

  usePinnedOwnerNames(data, setData);
  const hiddenKeys = useHiddenKeys();

  useEffect(() => {
    setError(loadError);
  }, [loadError]);

  const tree = data?.tree ?? emptyArray<ReportSectionTreeNode>();
  const flat = data?.flat ?? emptyArray<ReportSection>();
  const pinnedSharedBy = data?.pinnedSharedBy ?? emptyMap<string, string>();
  const reportCanComment = data?.reportCanComment ?? emptyMap<string, boolean>();
  const reportCanEdit = data?.reportCanEdit ?? emptyMap<string, boolean>();
  const ownerNames = data?.ownerNames ?? emptyMap<string, string>();

  const ownedIds = useMemo(
    () => new Set(tree.flatMap((n) => collectSectionIds(n))),
    [tree],
  );

  const pinnedSections = useMemo(
    () => flat.filter((s) => pinnedSharedBy.has(s.id) && !ownedIds.has(s.id)),
    [flat, pinnedSharedBy, ownedIds],
  );

  const toggleCollapse = useCallback((sectionId: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(sectionId)) next.delete(sectionId);
      else next.add(sectionId);
      return next;
    });
  }, []);

  const ownedFlat = useMemo(() => flat.filter((s) => ownedIds.has(s.id)), [flat, ownedIds]);

  useEffect(() => {
    if (!sectionFromUrl) {
      appliedSectionFromUrl.current = null;
      setGuestSection(null);
      setOpenId(null);
      return;
    }
    const owned = flat.some((s) => s.id === sectionFromUrl);
    const shared = isSharedView || pinnedSharedBy.has(sectionFromUrl);
    if (!owned && !shared) {
      appliedSectionFromUrl.current = null;
      setGuestSection(null);
      setOpenId(null);
      return;
    }
    if (appliedSectionFromUrl.current === sectionFromUrl) {
      setOpenId(sectionFromUrl);
      return;
    }
    const requestedId = sectionFromUrl;
    const generation = ++sectionOpenGeneration.current;
    let cancelled = false;
    setOpenId(requestedId);
    void getContainer()
      .report.getSection(requestedId)
      .then((s) => {
        if (cancelled || generation !== sectionOpenGeneration.current) return;
        if (!s) {
          appliedSectionFromUrl.current = null;
          setGuestSection(null);
          setOpenId(null);
          return;
        }
        appliedSectionFromUrl.current = requestedId;
        setGuestSection(s);
        setOpenId(requestedId);
      })
      .catch(() => {
        if (cancelled || generation !== sectionOpenGeneration.current) return;
        appliedSectionFromUrl.current = null;
        setGuestSection(null);
        setOpenId(null);
      });
    return () => {
      cancelled = true;
    };
  }, [sectionFromUrl, flat, isSharedView, pinnedSharedBy]);

  const closeSection = useCallback(() => {
    sectionOpenGeneration.current += 1;
    setOpenId(null);
    setGuestSection(null);
    appliedSectionFromUrl.current = null;
    goBackToList();
  }, [goBackToList]);

  const replaceSection = useCallback(
    (s: ReportSection) => {
      setData((prev) =>
        prev
          ? {
              ...prev,
              flat: prev.flat.map((x) => (x.id === s.id ? s : x)),
              tree: patchSectionInTree(prev.tree, s),
            }
          : prev,
      );
      setGuestSection((g) => (g?.id === s.id ? s : g));
    },
    [setData],
  );

  const { isReadOnly: isReadOnlySection, sharedOwnerName } = usePinnedSharing({ isSharedView, pinnedSharedBy, ownerNames, canEdit: reportCanEdit });

  const done = ownedFlat.filter((s) => s.status === "done").length;
  const pct = ownedFlat.length ? Math.round((done / ownedFlat.length) * 100) : 0;
  const parentOptions = useMemo(() => flattenParentOptions(tree), [tree]);

  const openSection = openId
    ? flat.find((s) => s.id === openId) ?? (guestSection?.id === openId ? guestSection : null)
    : null;

  useEffect(() => {
    if (!openSection) return;
    rememberRecentTarget(getContainer().projects.context.projectId, {
      kind: "section",
      id: openSection.id,
      title: openSection.title,
      href: `/report?section=${encodeURIComponent(openSection.id)}`,
    });
  }, [openSection]);

  if (openSection) {
    async function exportShareableHtmlBundle() {
    try {
      const c = getContainer();
      const [papers, expData, hydrated] = await Promise.all([
        c.papers.listPapers(),
        c.experiments.loadScreenData().catch(() => ({ experiments: [] })),
        Promise.all(
          ownedFlat.map((s) =>
            s.notes !== undefined ? Promise.resolve(s) : c.report.getSection(s.id).then((full) => full ?? s),
          ),
        ),
      ]);
      const cited = extractCitedPapers(hydrated, papers);
      const bib = cited.length > 0 ? readyCore().libraryBibtex(cited) : "";
      const html = buildShareableResearchBundleHtml({
        projectTitle: "WeaveForge Research Bundle",
        sections: hydrated,
        papers,
        experiments: expData.experiments,
        bibtexText: bib,
      });
      const blob = new Blob([html], { type: "text/html;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "weaveforge-research-bundle.html";
      a.click();
      URL.revokeObjectURL(url);
      showToast(`Exported shareable HTML bundle (${hydrated.length} sections, ${cited.length} refs)`);
    } catch {
      showToast("Could not export research bundle");
    }
  }

  return (
      <section className="screen report-screen">
        <SectionNote
          key={openSection.id}
          section={openSection}
          progress={progressOf(tree, openSection.id)}
          readOnly={isReadOnlySection(openSection.id)}
          sharedByName={sharedOwnerName(openSection.id)}
          sharedContent={isSharedView || pinnedSharedBy.has(openSection.id)}
          canComment={reportCanComment.get(openSection.id) ?? false}
          onBack={closeSection}
          onReplace={replaceSection}
          onChanged={() => void load()}
        />
      </section>
    );
  }

  if (loading) {
    return <ScreenLoading status="Loading report…" />;
  }

  async function exportUsedBibliography(mode: "bib-copy" | "bib-download" | ReferenceStyle) {
    try {
      const c = getContainer();
      const [papers, hydrated] = await Promise.all([
        c.papers.listPapers(),
        Promise.all(
          ownedFlat.map((s) =>
            s.notes !== undefined ? Promise.resolve(s) : c.report.getSection(s.id).then((full) => full ?? s),
          ),
        ),
      ]);
      const cited = extractCitedPapers(hydrated, papers);
      if (cited.length === 0) {
        showToast("No cited papers found in your report sections yet.");
        return;
      }
      if (mode === "bib-copy" || mode === "bib-download") {
        const bib = normalizeBibtexCiteKeys(readyCore().libraryBibtex(cited));
        if (mode === "bib-download") {
          const blob = new Blob([bib], { type: "application/x-bibtex;charset=utf-8" });
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = "references.bib";
          a.click();
          URL.revokeObjectURL(url);
          showToast(`Downloaded references.bib (${cited.length} cited paper${cited.length === 1 ? "" : "s"})`);
        } else {
          await navigator.clipboard.writeText(bib);
          showToast(`Copied used .bib (${cited.length} cited paper${cited.length === 1 ? "" : "s"})`);
        }
        return;
      }
      const formatted = formatReferenceList(cited, mode);
      await navigator.clipboard.writeText(formatted);
      showToast(`Copied ${cited.length} ${mode.toUpperCase()} reference${cited.length === 1 ? "" : "s"}`);
    } catch {
      showToast("Could not export bibliography");
    }
  }

  async function exportShareableHtmlBundle() {
    try {
      const c = getContainer();
      const [papers, expData, hydrated] = await Promise.all([
        c.papers.listPapers(),
        c.experiments.loadScreenData().catch(() => ({ experiments: [] })),
        Promise.all(
          ownedFlat.map((s) =>
            s.notes !== undefined ? Promise.resolve(s) : c.report.getSection(s.id).then((full) => full ?? s),
          ),
        ),
      ]);
      const cited = extractCitedPapers(hydrated, papers);
      const bib = cited.length > 0 ? readyCore().libraryBibtex(cited) : "";
      const html = buildShareableResearchBundleHtml({
        projectTitle: "WeaveForge Research Bundle",
        sections: hydrated,
        papers,
        experiments: expData.experiments,
        bibtexText: bib,
      });
      const blob = new Blob([html], { type: "text/html;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "weaveforge-research-bundle.html";
      a.click();
      URL.revokeObjectURL(url);
      showToast(`Exported shareable HTML bundle (${hydrated.length} sections, ${cited.length} refs)`);
    } catch {
      showToast("Could not export research bundle");
    }
  }

  return (
    <section className="screen report-screen">
      <ScreenHead title="Report" eyebrow={sectionsEyebrow(ownedFlat.length, tree.filter((n) => ownedIds.has(n.section.id)))}>
        <AddButton label="New section" onClick={() => setComposeOpen(true)} />
        {ownedFlat.length > 0 && (
          <MoreMenu
            items={[
              {
                id: "copy-used-bib",
                label: "Copy used .bib",
                title: "Copy BibTeX for only the papers cited in this report",
                onSelect: () => void exportUsedBibliography("bib-copy"),
              },
              {
                id: "download-used-bib",
                label: "Download references.bib",
                title: "Download a .bib file containing only the papers cited in this report",
                onSelect: () => void exportUsedBibliography("bib-download"),
              },
              {
                id: "copy-refs-ieee",
                label: "Copy References (IEEE)",
                title: "Copy numbered IEEE reference list for cited papers",
                onSelect: () => void exportUsedBibliography("ieee"),
              },
              {
                id: "copy-refs-apa",
                label: "Copy References (APA)",
                title: "Copy APA reference list for cited papers",
                onSelect: () => void exportUsedBibliography("apa"),
              },
              {
                id: "export-html-bundle",
                label: "Export shareable HTML bundle",
                title: "Download a self-contained offline HTML report with references and experiments for supervisors or co-authors",
                onSelect: () => void exportShareableHtmlBundle(),
              },
              {
                id: "pre-submit-check",
                label: "Pre-submission check & Venue LaTeX",
                title: "Audit empty sections, unresolved citations, missing metadata, and export NeurIPS/ICML/ICLR/IEEE/ACM/Thesis main.tex",
                onSelect: () => {
                  const c = getContainer();
                  void Promise.all([
                    c.papers.listPapers(),
                    Promise.all(
                      ownedFlat.map((s) =>
                        s.notes !== undefined ? Promise.resolve(s) : c.report.getSection(s.id).then((full) => full ?? s),
                      ),
                    ),
                  ])
                    .then(([papers, sections]) => {
                      setReadinessData({ sections, papers });
                      setReadinessOpen(true);
                    })
                    .catch(() => showToast("Could not load pre-submission data"));
                },
              },
              {
                id: "rebuttal-tracker",
                label: "Reviewer responses",
                title: "Track peer-review & supervisor comments and export a formatted Response to Reviewers letter",
                onSelect: () => setRebuttalOpen(true),
              },
              {
                id: "csv-to-table",
                label: "CSV → Markdown / LaTeX table",
                title: "Paste CSV or TSV rows from pandas or Excel to convert into a Markdown or booktabs LaTeX table",
                onSelect: () => setTablePasteOpen(true),
              },
            ]}
          />
        )}
      </ScreenHead>

      {readinessOpen && readinessData && (
        <SubmissionReadinessModal
          sections={readinessData.sections}
          papers={readinessData.papers}
          onClose={() => setReadinessOpen(false)}
        />
      )}

      {rebuttalOpen && (
        <RebuttalTrackerModal
          projectId={getContainer().projects.context.projectId}
          sections={ownedFlat}
          onClose={() => setRebuttalOpen(false)}
        />
      )}

      {tablePasteOpen && <TablePasteModal onClose={() => setTablePasteOpen(false)} />}

      {composeOpen && (
        <Modal
          title="New section"
          onClose={() => setComposeOpen(false)}
        >
          <AddSectionForm
            parentOptions={parentOptions}
            onAdded={() => {
              setComposeOpen(false);
              void load();
            }}
          />
        </Modal>
      )}

      {ownedFlat.length > 0 && (
        <div className="card progress-card">
          <div className="progress-top">
            <span>{done} of {ownedFlat.length} sections done</span>
            <strong>{pct}%</strong>
          </div>
          <div className="progress-bar">
            <span style={{ width: `${pct}%` }} />
          </div>
        </div>
      )}

      {error && <FormError>{error}</FormError>}
      {!error && tree.length === 0 && pinnedSections.length === 0 && (
        <EmptyState
          variant="first-run"
          icon={<NavIcon name="doc" />}
          title="No sections yet"
          body="The report is the outline your thesis gets written into. Add the sections you already know — introduction, method, results — and the notes and runs you have made start having somewhere to go."
          action={
            <Button
              variant="primary"
              onClick={() => setComposeOpen(true)}
            >
              New section
            </Button>
          }
        />
      )}

      {tree.length > 0 && (
        <ul className="section-tree">
          {tree.map((node) => (
            <SectionRow
              key={node.section.id}
              node={node}
              depth={0}
              readOnly={isReadOnlySection(node.section.id)}
              sharedByName={sharedOwnerName(node.section.id)}
              collapsed={collapsed}
              onToggleCollapse={toggleCollapse}
              onOpen={openSectionById}
              onChanged={load}
              onError={setError}
            />
          ))}
        </ul>
      )}

      {pinnedSections.length > 0 && (
        <>
          <h4 className="settings-group vault-pinned-label">Shared with you</h4>
          <ul className="section-tree">
            {pinnedSections.filter((s) => !hiddenKeys.has(sectionKey(s.id))).map((s) => (
              <li key={s.id} id={`section-${s.id}`} className="section-node">
                <SectionCard
                  section={s}
                  readOnly
                  isPinned
                  sharedByName={sharedOwnerName(s.id)}
                  onOpen={openSectionById}
                  onUnpin={() =>
                    deferDelete({
                      keys: [sectionKey(s.id)],
                      message: `"${s.title}" removed from your report`,
                      commit: async () => {
                        await getContainer().sharing.unpinShared("report_section", s.id);
                        await load();
                      },
                    })
                  }
                />
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

