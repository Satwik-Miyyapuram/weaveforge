"use client";

import { useCallback, useEffect, useState } from "react";
import type { ActivityLogEntry } from "../application/parts";
import { getContainer } from "@/bootstrap";
import { Button } from "@/components/button";
import { DocumentBody } from "@/components/document-body";
import { DocumentModeSwitch } from "@/components/document-mode-switch";
import { InlineError } from "@/components/form-error";
import { formatError } from "@/lib/format-error";
import { paperHref } from "@/features/papers";

interface ActivityCenterProps {
  entries: ActivityLogEntry[];
  onClear?: () => void;
}

/** Lightweight sync/task log for the reader loop. */
export function ActivityCenter({ entries, onClear }: ActivityCenterProps) {
  return (
    <aside className="reader-activity" aria-label="Activity center">
      <div className="reader-activity-head">
        <strong>Activity</strong>
        {onClear && entries.length > 0 && (
          <Button variant="ghost" size="sm" onClick={onClear}>
            Clear
          </Button>
        )}
      </div>
      {entries.length === 0 ? (
        <p className="muted">No recent reader tasks yet.</p>
      ) : (
        <ul className="reader-activity-list">
          {entries.map((e) => (
            <li key={e.id}>
              <span className="muted">{new Date(e.at).toLocaleTimeString()}</span>
              <span className="reader-activity-kind">{e.kind}</span>
              <span>{e.message}</span>
            </li>
          ))}
        </ul>
      )}
    </aside>
  );
}

interface ReaderSplitPanelProps {
  kind: "report" | "vault";
  title: string;
  bodyPreview: string;
  href: string;
  onClose: () => void;
}

export function ReaderSplitPanel({ kind, title, bodyPreview, href, onClose }: ReaderSplitPanelProps) {
  return (
    <aside className="reader-split-panel" aria-label={kind === "report" ? "Report section" : "Vault note"}>
      <div className="reader-split-head">
        <div>
          <p className="eyebrow">{kind === "report" ? "Report" : "Vault"}</p>
          <h2>{title}</h2>
        </div>
        <Button variant="link" onClick={onClose}>
          Close
        </Button>
      </div>
      <pre className="reader-split-body">{bodyPreview || "Nothing to preview yet."}</pre>
      <Button href={href}>
        Open full {kind === "report" ? "section" : "note"}
      </Button>
    </aside>
  );
}

const NOTE_MODES = ["edit", "ink"] as const;

/** Live editable Paper Note mounted directly beside the PDF in `/reader` (READER-2). */
export function ReaderPaperNoteSplit({
  paperId,
  paperTitle,
  onClose,
}: {
  paperId: string;
  paperTitle: string | null;
  onClose: () => void;
}) {
  const [body, setBody] = useState<string | null>(null);
  const [mode, setMode] = useState<"edit" | "ink">("edit");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    void getContainer()
      .papers.getPaper(paperId)
      .then((paper) => {
        if (cancelled) return;
        setBody(paper?.summary ?? "");
      })
      .catch((err) => {
        if (!cancelled) setError(formatError(err));
      });
    return () => {
      cancelled = true;
    };
  }, [paperId]);

  const saveBody = useCallback(
    async (next: string) => {
      try {
        await getContainer().papers.updatePaper.setSummary(paperId, next);
        setBody(next);
        setError(null);
      } catch (err) {
        setError(formatError(err));
      }
    },
    [paperId],
  );

  return (
    <aside className="reader-split-panel reader-paper-note-split" aria-label="Paper note">
      <div className="reader-split-head">
        <div>
          <p className="eyebrow">Paper note</p>
          <h2>{paperTitle ?? "Notes"}</h2>
        </div>
        <div className="reader-split-head-actions">
          <DocumentModeSwitch modes={NOTE_MODES} mode={mode} onMode={setMode} />
          <Button variant="ghost" size="sm" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
      {error && <InlineError>{error}</InlineError>}
      <div className="reader-split-editor">
        {body === null ? (
          <p className="muted">Loading paper note…</p>
        ) : (
          <DocumentBody
            tab={{ kind: "paper", id: paperId }}
            mode={mode}
            body={body}
            onSave={saveBody}
            onError={setError}
          />
        )}
      </div>
      <div className="reader-split-foot">
        <Button variant="ghost" size="sm" href={paperHref(paperId)}>
          Open full paper
        </Button>
      </div>
    </aside>
  );
}
