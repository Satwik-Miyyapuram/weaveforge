"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import type { LintFinding, WikiPagePlan } from "@weaveforge/core";
import { getContainer } from "@/bootstrap";
import { readyCore } from "@/lib/rust-core";
import { Modal, ModalActions } from "@/components/modal";
import { formatError } from "@/lib/format-error";
import {
  activeProviderLabel,
  onProviderChange,
} from "@/features/ai-assistant/application/parts";
import {
  applyMerge,
  previewMerge,
  previewWikiBuild,
  wikiSourceDocuments,
  proposeMissingPages,
  proposeWikiPages,
  regenerateWikiIndex,
  runWikiLint,
  wikiOverview,
  type WikiBuildPreview,
} from "../application/wiki-build";
import { FormError } from "@/components/form-error";
import { ScreenHead } from "@/components/screen-head";
import { ScreenLoader } from "@/components/weaveforge-loader";
import { WikiPagesCard, type WikiPageRow } from "./wiki-pages";
import { Button } from "@/components/button";
import { RowButton } from "@/components/controls";
import { AddButton, MoreMenu } from "@/components/header-actions";

/** Health rows count each fix step by what it finds. */
const STEP_NOUN: Record<string, [string, string]> = {
  duplicate: ["duplicate page", "duplicate pages"],
  "near-duplicate": ["near-duplicate title", "near-duplicate titles"],
  "dead-link": ["broken link", "broken links"],
  empty: ["empty page", "empty pages"],
  orphan: ["unlinked page", "unlinked pages"],
};

/**
 * Wiki: draft concept pages from what you have written, and keep them healthy.
 *
 * The build step never writes. It previews what it would create, and approval
 * happens in the review queue like any other assistant write — so a run that
 * proposes forty pages is a list you can read, not forty pages that appeared.
 */
export function WikiScreen() {
  const router = useRouter();
  const [preview, setPreview] = useState<WikiBuildPreview | null>(null);
  const [lint, setLint] = useState<Awaited<ReturnType<typeof runWikiLint>> | null>(null);
  const [busy, setBusy] = useState<"scan" | "queue" | "lint" | "index" | "fix" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [queued, setQueued] = useState<number | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [merge, setMerge] = useState<{ primaryId: string; secondaryId: string } | null>(null);
  const [provider, setProvider] = useState(activeProviderLabel);
  const [indexed, setIndexed] = useState<string | null>(null);
  const [sources, setSources] = useState<{ id: string; title: string }[] | null>(null);
  const [scope, setScope] = useState<Set<string>>(new Set());
  const [pages, setPages] = useState<WikiPageRow[]>([]);
  const [pagesLoading, setPagesLoading] = useState(true);
  const [pagesError, setPagesError] = useState<string | null>(null);
  const [pagesKey, setPagesKey] = useState(0);
  const [query, setQuery] = useState("");
  // On a phone the draft card folds behind the header's "Draft new pages" button.
  const [draftOpen, setDraftOpen] = useState(false);
  const draftRef = useRef<HTMLDivElement>(null);
  const [openStep, setOpenStep] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    setPagesLoading(true);
    setPagesError(null);
    void wikiOverview()
      .then((overview) => {
        if (!current) return;
        setPages(overview.pages);
        setLint(overview.lint);
      })
      .catch((err) => {
        if (!current) return;
        setPagesError(formatError(err));
      })
      .finally(() => {
        if (current) setPagesLoading(false);
      });
    return () => {
      current = false;
    };
  }, [pagesKey]);

  // The provider is configured in Settings, which is a different tree; without
  // this the copy here would keep claiming the scan runs on-device after the
  // user has pointed at a model.
  useEffect(() => onProviderChange(() => setProvider(activeProviderLabel())), []);

  const refreshLint = useCallback(async () => {
    setBusy("lint");
    setError(null);
    try {
      setLint(await runWikiLint());
    } catch (err) {
      setError(formatError(err));
    } finally {
      setBusy(null);
    }
  }, []);

  /** Show the documents so a scan can be narrowed before it costs anything. */
  async function chooseSources() {
    setBusy("scan");
    setError(null);
    try {
      const documents = await wikiSourceDocuments();
      setSources(documents.map((doc) => ({ id: doc.id, title: doc.title })));
      setScope(new Set(documents.map((doc) => doc.id)));
    } catch (err) {
      setError(formatError(err));
    } finally {
      setBusy(null);
    }
  }

  async function scan(sourceIds?: readonly string[]) {
    setBusy("scan");
    setError(null);
    setQueued(null);
    try {
      const result = await previewWikiBuild(undefined, sourceIds);
      setPreview(result);
      // Everything proposed starts selected: the common case is accepting the
      // scan, and unticking a few is less work than ticking most.
      setSelected(new Set(result.plans.map((plan) => plan.title)));
    } catch (err) {
      setError(formatError(err));
    } finally {
      setBusy(null);
    }
  }

  async function queue() {
    if (!preview) return;
    setBusy("queue");
    setError(null);
    try {
      const chosen = preview.plans.filter((plan) => selected.has(plan.title));
      setQueued(await proposeWikiPages(chosen));
      setPreview(null);
    } catch (err) {
      setError(formatError(err));
    } finally {
      setBusy(null);
    }
  }

  async function rebuildIndex() {
    setBusy("index");
    setError(null);
    try {
      const { pages } = await regenerateWikiIndex();
      setIndexed(`Index rebuilt — ${pages} page${pages === 1 ? "" : "s"} listed.`);
    } catch (err) {
      setError(formatError(err));
    } finally {
      setBusy(null);
    }
  }

  /** Queue a page for every link that points at one that does not exist. */
  async function fixDeadLinks(targets: readonly string[]) {
    setBusy("fix");
    setError(null);
    try {
      const queued = await proposeMissingPages(targets);
      setIndexed(`Queued ${queued} missing page${queued === 1 ? "" : "s"} for review.`);
    } catch (err) {
      setError(formatError(err));
    } finally {
      setBusy(null);
    }
  }

  /** ⋯ Draft new pages: shows the Draft card (hidden on a phone until asked for) and brings it into view. */
  function openDraft() {
    setDraftOpen(true);
    requestAnimationFrame(() => draftRef.current?.scrollIntoView({ block: "nearest" }));
  }

  function toggle(plan: WikiPagePlan) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(plan.title)) next.delete(plan.title);
      else next.add(plan.title);
      return next;
    });
  }

  async function createWikiPage() {
    setError(null);
    try {
      const existing = await getContainer().vault.listPages();
      const taken = new Set(existing.map((p) => readyCore().normalizeTitleKey(p.title)));
      const title = readyCore().uniqueTitle("New concept", taken);
      const page = await getContainer().vault.manageVaultPage.add({
        title,
        body: `# ${title}\n\n#wiki\n`,
      });
      router.push(`/notes?page=${encodeURIComponent(page.id)}`);
    } catch (err) {
      setError(formatError(err));
    }
  }

  return (
    <section className="screen wiki-screen">
      <ScreenHead
        title="Wiki"
        eyebrow={`${pages.length} page${pages.length === 1 ? "" : "s"}`}
        search={{ value: query, onChange: setQuery, label: "Search pages" }}
      >
        <Button disabled={busy !== null} onClick={openDraft}>
          Scan notes…
        </Button>
        <AddButton label="New wiki page" disabled={busy !== null} onClick={() => void createWikiPage()} />
        <MoreMenu
          items={[
            { id: "recheck", label: "Re-check", disabled: busy !== null, onSelect: () => void refreshLint() },
            { id: "rebuild", label: "Rebuild index page", disabled: busy !== null, onSelect: () => void rebuildIndex() },
            { id: "review", label: "Open review queue", onSelect: () => router.push("/ai-review") },
          ]}
        />
      </ScreenHead>

      {error && <FormError>{error}</FormError>}
      {pagesError && (
        <div>
          <FormError>{pagesError}</FormError>
          <Button variant="ghost" size="sm" onClick={() => setPagesKey((k) => k + 1)}>
            Retry
          </Button>
        </div>
      )}

      {pagesLoading && pages.length === 0 && !lint ? (
        <ScreenLoader status="Loading wiki…" />
      ) : (
      <div className="wiki-layout">
      <WikiPagesCard pages={pages} query={query} />
      <div
        ref={draftRef}
        className={draftOpen || sources || preview ? "card add-form wiki-draft is-open" : "card add-form wiki-draft"}
        data-tag-tone="2"
      >
        <h3 className="settings-group">Draft new pages</h3>
        <p className="muted">
          Finds repeated concepts in notes and papers.{" "}
          {provider ? (
            <>
              Uses <strong>{provider.label}</strong> · {provider.model}.
            </>
          ) : (
            <>Runs on this device.</>
          )}
        </p>
        <div className="screen-actions">
          <Button variant="primary" disabled={busy !== null} onClick={() => void scan()}>
            {busy === "scan" && !sources ? "Scanning…" : "Scan everything"}
          </Button>
          {/* With a model configured a scan costs the user money per document,
              so narrowing it has to be reachable before running, not after. */}
          <Button variant={sources ? "cancel" : "secondary"}
            disabled={busy !== null}
            onClick={() => (sources ? setSources(null) : void chooseSources())}
          >
            {sources ? "Cancel" : "Choose what to scan…"}
          </Button>
        </div>

        {sources && (
          <>
            <p className="muted">
              {scope.size} of {sources.length} selected.{" "}
              <Button variant="ghost" size="sm" onClick={() => setScope(new Set())}>
                Select none
              </Button>{" "}
              <Button
                variant="ghost" size="sm"
               
                onClick={() => setScope(new Set(sources.map((source) => source.id)))}
              >
                Select all
              </Button>
            </p>
            <ul className="wiki-plan-list wiki-source-list">
              {sources.map((source) => (
                <li key={source.id}>
                  <label className="field-inline">
                    <input className="wf-check"
                      type="checkbox"
                      checked={scope.has(source.id)}
                      onChange={() =>
                        setScope((prev) => {
                          const next = new Set(prev);
                          if (next.has(source.id)) next.delete(source.id);
                          else next.add(source.id);
                          return next;
                        })
                      }
                    />
                    <span>{source.title}</span>
                  </label>
                </li>
              ))}
            </ul>
            <div className="screen-actions">
              <Button
                variant="primary"
               
                disabled={busy !== null || scope.size === 0}
                onClick={() => void scan([...scope])}
              >
                {busy === "scan" ? "Scanning…" : `Scan ${scope.size} document${scope.size === 1 ? "" : "s"}`}
              </Button>
            </div>
          </>
        )}

        {queued !== null && (
          <p className="muted">
            Queued {queued} page{queued === 1 ? "" : "s"} for review.{" "}
            <Link href="/ai-review">Review them now</Link>.
          </p>
        )}

        {preview && (
          <>
            <p className="muted">
              Scanned {preview.documentsScanned} document{preview.documentsScanned === 1 ? "" : "s"}
              {preview.extractorId === "model" ? " with your model" : " on this device"}.{" "}
              {preview.plans.length} new page{preview.plans.length === 1 ? "" : "s"} to propose
              {preview.alreadyCovered > 0 && `, ${preview.alreadyCovered} already covered`}.
            </p>

            {preview.plans.length === 0 ? (
              <p className="muted">
                {preview.alreadyCovered > 0
                  ? "Nothing new to add — the wiki already covers what was found."
                  : "No concept comes up often enough to need a page yet."}
              </p>
            ) : (
              <>
                <ul className="wiki-plan-list">
                  {preview.plans.map((plan) => (
                    <li key={plan.title}>
                      <label className="field-inline">
                        <input className="wf-check"
                          type="checkbox"
                          checked={selected.has(plan.title)}
                          onChange={() => toggle(plan)}
                        />
                        <span>
                          <strong>{plan.title}</strong>
                          <span className="jump-to-meta">
                            {" "}
                            · {plan.mentions} mention{plan.mentions === 1 ? "" : "s"} in{" "}
                            {plan.sourceDocumentIds.length} document
                            {plan.sourceDocumentIds.length === 1 ? "" : "s"}
                          </span>
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
                <div className="screen-actions">
                  <Button
                    variant="primary"
                   
                    disabled={busy !== null || selected.size === 0}
                    onClick={() => void queue()}
                  >
                    {busy === "queue" ? "Queueing…" : `Send ${selected.size} for review`}
                  </Button>
                </div>
              </>
            )}
          </>
        )}
      </div>

      <div className="card add-form wiki-health" data-tag-tone="3">
        <h3 className="settings-group">Health</h3>
        {lint && lint.report.findings.length === 0 && (
          <p className="muted">Nothing to fix.</p>
        )}
        {lint && lint.steps.length > 0 && (
          <ul className="dashboard-list wiki-health-rows">
            {lint.steps.map((step) => {
              const [one, many] = STEP_NOUN[step.kind] ?? [step.description, step.description];
              return (
                <li key={step.kind}>
                  <RowButton
                    aria-expanded={openStep === step.kind}
                    onClick={() => setOpenStep((open) => (open === step.kind ? null : step.kind))}
                  >
                    <span className="home-row-text">
                      {step.findings.length} {step.findings.length === 1 ? one : many}
                    </span>
                    <span className="home-row-action">Fix</span>
                  </RowButton>
                </li>
              );
            })}
          </ul>
        )}
        {lint?.steps
          .filter((step) => step.kind === openStep)
          .map((step) => (
              <div key={step.kind} className={`wiki-step wiki-step--${step.kind}`}>
                <h4 className="settings-group wiki-step-head">
                  <span className="wiki-step-title">{step.description}</span>
                  <span className="wiki-step-count">{step.findings.length}</span>
                </h4>
                {step.kind === "dead-link" && (
                  <div className="screen-actions">
                    <Button variant="link"
                      disabled={busy !== null}
                      onClick={() =>
                        void fixDeadLinks([
                          ...new Set(
                            step.findings
                              .map((finding) => finding.target)
                              .filter((target): target is string => !!target),
                          ),
                        ])
                      }
                    >
                      {busy === "fix" ? "Queueing…" : "Queue a page for each missing link"}
                    </Button>
                  </div>
                )}
                <ul className="wiki-lint-list">
                  {step.findings.slice(0, 20).map((finding: LintFinding, index) => (
                    <li key={`${finding.pageId}-${index}`} data-severity={finding.severity}>
                      {finding.message}
                      {finding.relatedPageId && (
                        <Button variant="link"
                          onClick={() =>
                            setMerge({ primaryId: finding.relatedPageId!, secondaryId: finding.pageId })
                          }
                        >
                          Merge…
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
                {step.findings.length > 20 && (
                  <p className="muted jump-to-meta">…and {step.findings.length - 20} more.</p>
                )}
              </div>
          ))}
        <div className="screen-actions wiki-health-actions">
          <Button disabled={busy !== null} onClick={() => void refreshLint()}>
            {busy === "lint" ? "Checking…" : "Re-check"}
          </Button>
          <Button disabled={busy !== null} onClick={() => void rebuildIndex()}>
            {busy === "index" ? "Rebuilding…" : "Rebuild index page"}
          </Button>
        </div>
        {indexed && <p className="muted">{indexed}</p>}
      </div>
      </div>
      )}
      {merge && (
        <MergeDialog
          primaryId={merge.primaryId}
          secondaryId={merge.secondaryId}
          onClose={() => setMerge(null)}
          onMerged={() => {
            setMerge(null);
            setPagesKey((k) => k + 1);
          }}
        />
      )}
    </section>
  );
}

/**
 * Confirm a merge by showing what it produces.
 *
 * Contradictions are called out specifically, because they are the one thing a
 * merge cannot decide: both statements survive, and someone has to choose.
 */
function MergeDialog({
  primaryId,
  secondaryId,
  onClose,
  onMerged,
}: {
  primaryId: string;
  secondaryId: string;
  onClose: () => void;
  onMerged: () => void;
}) {
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof previewMerge>>>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /*
   * The pair can change while a preview is being computed, and two previews
   * do not necessarily settle in the order they were asked for. Showing a
   * stale one here is not a cosmetic glitch: the modal is the only place the
   * user reads which page survives and which statements conflict before
   * confirming an irreversible merge.
   */
  useEffect(() => {
    let current = true;
    setPreview(null);
    void previewMerge(primaryId, secondaryId)
      .then((p) => {
        if (current) setPreview(p);
      })
      .catch((err) => {
        if (current) setError(formatError(err));
      });
    return () => {
      current = false;
    };
  }, [primaryId, secondaryId]);

  return (
    <Modal title="Merge pages" onClose={onClose}>
      {error && <FormError>{error}</FormError>}
      {!preview ? (
        <p className="muted">Preparing…</p>
      ) : (
        <>
          <p className="muted">
            “{preview.secondaryTitle}” is folded into “{preview.primaryTitle}”, which keeps the
            title. Links to the old name keep working — it is recorded as an alias.
          </p>

          {preview.result.contradictions.length > 0 && (
            <FormError>
              {preview.result.contradictions.length} statement
              {preview.result.contradictions.length === 1 ? "" : "s"} disagree. Both sides are kept
              under “Conflicting notes” for you to resolve — the merge will not pick one.
            </FormError>
          )}

          <pre className="wiki-merge-preview">{preview.result.body}</pre>

          <ModalActions>
            <Button variant="cancel" onClick={onClose}>
              Cancel
            </Button>
            <Button
              variant="primary"
             
              disabled={busy}
              onClick={() => {
                setBusy(true);
                setError(null);
                void applyMerge(primaryId, secondaryId, preview.result, preview.expected)
                  .then(onMerged)
                  .catch((err) => {
                    setError(formatError(err));
                    setBusy(false);
                  });
              }}
            >
              {busy ? "Merging…" : "Merge"}
            </Button>
          </ModalActions>
        </>
      )}
    </Modal>
  );
}
