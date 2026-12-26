"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useVisibleInterval } from "@/lib/hooks/use-visible-interval";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import {
  EXPERIMENT_STATUSES,
  type Experiment,
  type ExperimentStatus,
} from "@weaveforge/core";
import { getContainer } from "@/bootstrap";
import { readyCore, typedCore } from "@/lib/rust-core";
import { isOfflineBuild } from "@/deployment/build-target";
import { recordOpened } from "@/features/dashboard/application/recent-opened";
import { useProject } from "@/features/projects";
import { BackButton } from "@/components/back-button";
import { DetailHeaderExtras } from "@/components/detail-header-extras";
import { ScreenLoader } from "@/components/weaveforge-loader";
// The papers index carries the papers screen; the link helper alone does not.
import { paperHref } from "@/features/papers/lib/parts";
import { NoteComments, ShareButton } from "@/features/sharing";
import { CommentsIcon } from "@/components/view-icons";
import {
  RecordActivity,
  RecordAsideToggle,
  RecordEmpty,
  RecordFacts,
  RecordSection,
  recordDate,
  useRecordAside,
} from "@/components/record";

import { formatError } from "@/lib/format-error";
import { AttachArtifactsButton } from "./attach-artifacts-button";
import { useScreenActive } from "@/lib/hooks/use-screen-active";
import { Artifacts, MetricCurves, usePaperTitle } from "./experiment-panels";
import { StatusSelect } from "@/components/status-select";
import { FormError } from "@/components/form-error";
import { Button, IconLink } from "@/components/button";
import { MoreMenu } from "@/components/header-actions";
import { deletedMessage, removeLater } from "@/lib/toast/index";
import { experimentIdFromRoute } from "./route-id";
import { Markdown } from "@/components/markdown/markdown";
import { MarkdownField } from "@/components/markdown-field";


export function ExperimentDetailScreen({ id: idProp }: { id?: string }) {
  const router = useRouter();
  const params = useParams();
  const id = experimentIdFromRoute(idProp ?? (typeof params.id === "string" ? params.id : ""));
  const [exp, setExp] = useState<Experiment | null>(null);
  const projectId = useProject().current?.id ?? null;
  // Home's Continue strip: this run is the one last opened.
  const openedId = exp?.id, openedName = exp?.name;
  useEffect(() => {
    if (openedId && openedName) recordOpened(projectId, { kind: "experiment", href: readyCore().experimentHref(openedId, isOfflineBuild()), title: openedName });
  }, [projectId, openedId, openedName]);
  const [error, setError] = useState<string | null>(null);
  // Kept apart from `error`, which means "this experiment could not be loaded"
  // and replaces the whole screen. A failed upload must not do that.
  const [attachError, setAttachError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const { open: asideOpen, toggle: toggleAside } = useRecordAside();
  const resultRef = useRef<HTMLDivElement>(null);
  const paperTitle = usePaperTitle(exp?.relatedPaper);

  // Lets a late response for a previous experiment be dropped.
  const currentId = useRef(id);
  currentId.current = id;
  useEffect(() => {
    setExp(null);
    setLoading(true);
    setError(null);
  }, [id]);

  const load = useCallback(async () => {
    if (!id) {
      setError("Experiment not found.");
      setExp(null);
      setLoading(false);
      return;
    }
    const forId = id;
    try {
      const e = await getContainer().experiments.getExperiment(id);
      if (currentId.current !== forId) return;
      if (!e) {
        setError("Experiment not found.");
        setExp(null);
      } else {
        setExp(e);
        setError(null);
      }
    } catch (err) {
      if (currentId.current !== forId) return;
      setError(formatError(err));
    } finally {
      if (currentId.current === forId) setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  // A hidden kept screen does not poll; the timer restarts when it is shown.
  const onScreen = useScreenActive();
  const live = exp?.status === "running" && !readyCore().isStaleRunningExperiment(exp);
  // Hidden window or a kept screen out of view: no polling (0.9.6 L4, M-kept screens).
  useVisibleInterval(live && onScreen, () => void load(), 5000);

  const [resultDraft, setResultDraft] = useState<string | null>(null);
  // The result note the draft opened with. A running experiment reloads every few seconds, so
  // `exp.resultNote` may already hold an outside edit; saving against it would overwrite that edit.
  const resultBase = useRef("");
  const openResultDraft = (note: string) => {
    resultBase.current = note;
    setResultDraft(note);
  };
  const [resultError, setResultError] = useState<string | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [dupBusy, setDupBusy] = useState(false);
  const [cmdCopied, setCmdCopied] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (copyTimer.current) clearTimeout(copyTimer.current);
  }, []);
  async function copyRunCommand() {
    if (!exp?.runCommand) return;
    try {
      await navigator.clipboard.writeText(exp.runCommand);
    } catch {
      setStatusError("Could not copy to the clipboard.");
      return;
    }
    setCmdCopied(true);
    if (copyTimer.current) clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setCmdCopied(false), 2000);
  }
  async function saveResult() {
    if (!exp || resultDraft === null) return;
    try {
      setExp(await getContainer().experiments.manageExperiment.setResultNote(exp.id, resultDraft, resultBase.current));
      setResultDraft(null);
      setResultError(null);
    } catch (err) {
      setResultError(formatError(err));
      // Changed on disk (mine is in a conflict copy): the draft reopens on the result as it is now, as an
      // editor remounts on the disk text, so the next save neither hits the same conflict nor hides the
      // outside edit; the user re-applies from the copy.
      if (err instanceof Error && err.name === "ConflictError") {
        const fresh = await getContainer().experiments.getExperiment(exp.id).catch(() => null);
        if (fresh) {
          setExp(fresh);
          openResultDraft(fresh.resultNote ?? "");
        }
      }
    }
  }

  async function setStatus(status: ExperimentStatus) {
    if (!exp) return;
    try {
      setExp(await getContainer().experiments.manageExperiment.setStatus(exp.id, status));
      setStatusError(null);
    } catch (err) {
      setStatusError(formatError(err));
    }
  }

  // Back where the reader came from, or to the list when the page was opened
  // directly (a link, a reload) and there is nowhere to go back to.
  const goBackToList = useCallback(() => {
    if (typeof window !== "undefined" && window.history.length > 1) router.back();
    else router.push(readyCore().experimentsListHref());
  }, [router]);

  if (loading) {
    return (
      <section className="screen">
        <ScreenLoader status="Loading experiment…" />
      </section>
    );
  }
  if (error || !exp) {
    return (
      <section className="screen">
        <BackButton label="Experiments" onClick={goBackToList} />
        <FormError>{error ?? "Experiment not found."}</FormError>
      </section>
    );
  }

  const config = exp.config ?? {};
  const configRows = Object.entries(config);
  const metricRows = Object.entries(exp.metrics ?? {});
  const hasArtifacts = (exp.artifacts?.length ?? 0) > 0;
  const started = recordDate(exp.startedAt ?? exp.createdAt);
  const finished = recordDate(exp.finishedAt);
  const meta = [
    started ? `Started ${started}` : null,
    finished ? `Finished ${finished}` : null,
    exp.branch ? `Branch ${exp.branch}` : null,
    exp.commitSha ? `Commit ${readyCore().shortSha(exp.commitSha)}` : null,
  ].filter(Boolean).join(" / ");
  const activity = [
    exp.finishedAt ? { at: recordDate(exp.finishedAt), what: `Marked ${exp.status}` } : null,
    exp.startedAt ? { at: recordDate(exp.startedAt), what: "Run started" } : null,
    { at: recordDate(exp.createdAt), what: "Created" },
  ].filter((e): e is { at: string; what: string } => e !== null && e.at !== "");
  // A files-mode id is a workspace path; only a server id has a short "Run" id.
  const shortId = readyCore().experimentShortId(exp.id);

  return (
    <section className="screen exp-detail screen--wide">
      <article className="record">
        <nav className="record-bar" aria-label="Experiment">
          <BackButton label="Experiments" onClick={goBackToList} />
          {shortId && <span className="record-mono record-bar-id">Run {shortId}</span>}
          <StatusSelect
            value={exp.status}
            statuses={EXPERIMENT_STATUSES}
            onChange={(st) => void setStatus(st)}
            label="Run status"
          />
          {live && (
            <span className="live-dot" title="Run in progress — auto-refreshing every 5s">● live</span>
          )}
          <div className="record-actions">
            <DetailHeaderExtras />
            <ShareButton resourceType="experiment" resourceId={exp.id} title={`Share: ${exp.name}`} showLabel />
            <IconLink label="Comment" href="#record-comments">
              <CommentsIcon />
            </IconLink>
            <MoreMenu
              items={[
                {
                  id: "duplicate",
                  label: dupBusy ? "Duplicating…" : "Duplicate as baseline",
                  disabled: dupBusy,
                  onSelect: () => {
                    setDupBusy(true);
                    setStatusError(null);
                    void getContainer()
                      .experiments.manageExperiment.add({
                        name: `${exp.name} (copy)`,
                        hypothesis: exp.hypothesis || undefined,
                        branch: exp.branch || undefined,
                        commitSha: exp.commitSha || undefined,
                        repoUrl: exp.repoUrl || undefined,
                        config: exp.config,
                        status: "planned",
                      })
                      .then((copy) => {
                        router.push(readyCore().experimentHref(copy.id, isOfflineBuild()));
                      })
                      .catch((err) => setStatusError(formatError(err)))
                      .finally(() => setDupBusy(false));
                  },
                },
                { id: "sep", label: "", kind: "separator" },
                {
                  id: "delete",
                  label: "Delete experiment",
                  danger: true,
                  onSelect: () => {
                    removeLater({
                      key: `experiment:${exp.id}`,
                      message: deletedMessage(exp.name, "Experiment"),
                      remove: () => getContainer().experiments.manageExperiment.remove(exp.id),
                      onHidden: goBackToList,
                    });
                  },
                },
              ]}
            />
          </div>
        </nav>
        {statusError && <FormError>{statusError}</FormError>}

        <header className="record-head">
          <h1 className="record-title">{exp.name}</h1>
          {exp.hypothesis && <Markdown className="record-by record-hypothesis">{exp.hypothesis}</Markdown>}
          {meta && !asideOpen && <p className="record-mono record-meta">{meta}</p>}
        </header>

        <div className={`record-grid${asideOpen ? "" : " record-grid--aside-shut"}`}>
          <div className="record-main">
            <RecordSection label="Metrics" tag={live ? "Live" : undefined}>
              <MetricCurves experimentId={exp.id} live={live} chartHeight={300} />
            </RecordSection>

            <RecordSection
              label="Figures & artifacts"
              tag={
                <AttachArtifactsButton
                  experimentId={exp.id}
                  onAttached={setExp}
                  onError={setAttachError}
                />
              }
            >
              {attachError && <FormError>{attachError}</FormError>}
              {hasArtifacts ? (
                <Artifacts urls={exp.artifacts} detail />
              ) : (
                <RecordEmpty>Nothing attached yet. Runs log their own; add one here.</RecordEmpty>
              )}
            </RecordSection>

            <RecordSection
              label="Result"
              tag={
                resultDraft === null ? (
                  <Button variant="ghost" size="sm" onClick={() => openResultDraft(exp.resultNote ?? "")}>
                    {exp.resultNote ? "Edit" : "Write result"}
                  </Button>
                ) : undefined
              }
            >
              {resultError && <FormError>{resultError}</FormError>}
              {resultDraft !== null ? (
                <div
                  className="exp-result-edit"
                  // Capture: the editor would take Ctrl+Enter as a new line first.
                  onKeyDownCapture={(e) => {
                    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void saveResult(); }
                    if (e.key === "Escape") setResultDraft(null);
                  }}
                >
                  <MarkdownField
                    value={resultDraft}
                    placeholder="What came out of this run? Does it confirm the hypothesis?"
                    onChange={setResultDraft}
                    className="md-field"
                  />
                  <div className="exp-result-actions">
                    <Button onClick={() => setResultDraft(null)}>Cancel</Button>
                    <Button variant="primary" onClick={() => void saveResult()}>Save result</Button>
                  </div>
                </div>
              ) : exp.resultNote ? (
                <div ref={resultRef}>
                  <Markdown className="record-abstract">{exp.resultNote}</Markdown>
                </div>
              ) : (
                <RecordEmpty>No result written yet. Write one here, or the SDK&apos;s <code>run.finish(note=…)</code> fills it in.</RecordEmpty>
              )}
            </RecordSection>

            {exp.runCommand && (
              <RecordSection
                label="Run command"
                tag={
                  <Button size="sm" onClick={() => void copyRunCommand()}>
                    {cmdCopied ? "Copied" : "Copy"}
                  </Button>
                }
              >
                <pre className="exp-run-cmd">{exp.runCommand}</pre>
              </RecordSection>
            )}

            <NoteComments
              resourceType="experiment"
              resourceId={exp.id}
              canComment
              isOwner
              contentRef={resultRef}
              contentKey={exp.resultNote ?? ""}
            />
          </div>

          <aside className="record-aside">
            <RecordAsideToggle open={asideOpen} onToggle={toggleAside} />
            {asideOpen && (
            <>
            <RecordSection label="Record">
              <RecordFacts
                rows={[
                  started ? ["Started", started] : null,
                  finished ? ["Finished", finished] : null,
                  exp.branch ? ["Branch", exp.branch] : null,
                  exp.commitSha
                    ? [
                        "Commit",
                        readyCore().commitUrl(exp.repoUrl, exp.commitSha) ? (
                          <a href={readyCore().commitUrl(exp.repoUrl, exp.commitSha)} target="_blank" rel="noreferrer">
                            {readyCore().shortSha(exp.commitSha)}
                          </a>
                        ) : (
                          readyCore().shortSha(exp.commitSha)
                        ),
                      ]
                    : null,
                  readyCore().repoWebUrl(exp.repoUrl)
                    ? ["Repo", <a key="repo" href={readyCore().repoWebUrl(exp.repoUrl)} target="_blank" rel="noreferrer">Open ↗</a>]
                    : null,
                  paperTitle && exp.relatedPaper
                    ? ["Paper", <Link key="paper" href={paperHref(exp.relatedPaper)}>{paperTitle}</Link>]
                    : null,
                ]}
              />
            </RecordSection>

            {metricRows.length > 0 && (
              <RecordSection label="Final metrics">
                <RecordFacts rows={metricRows.map(([k, v]) => [k, typedCore().formatMetricCell(k, v)] as const)} />
              </RecordSection>
            )}

            {configRows.length > 0 && (
              <RecordSection label="Config" tag={`${configRows.length}`}>
                <RecordFacts
                  rows={configRows.map(
                    ([k, v]) => [k, typeof v === "object" && v !== null ? JSON.stringify(v) : String(v)] as const,
                  )}
                />
              </RecordSection>
            )}

            {activity.length > 0 && (
              <RecordSection label="Activity">
                <RecordActivity events={activity} />
              </RecordSection>
            )}
            </>
            )}
          </aside>
        </div>
      </article>
    </section>
  );
}
