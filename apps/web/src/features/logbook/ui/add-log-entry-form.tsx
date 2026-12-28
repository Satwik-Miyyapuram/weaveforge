"use client";

import { useEffect, useRef, useState } from "react";
import { projectScopedKey, usePersistedState, useSubmit } from "@/lib/hooks/parts";
import { localIsoDate, type LogEntry, type LogKind } from "@weaveforge/core";
import { getContainer } from "@/bootstrap";
import { Select } from "@/components/select";
import { FormError } from "@/components/form-error";
import { bestEffort } from "../application/log-side-effects";
import {
  EMPTY_LOG_DRAFT,
  appendToEntryBody,
  findEntryForDay,
  saveLogDraft,
  type LogDraft,
} from "../application/log-draft";
import { Button } from "@/components/button";
import { ModalActions } from "@/components/modal";
import { MarkdownField } from "@/components/markdown-field";
import { logImageUpload } from "./log-image-upload";
import { readyCore } from "@/lib/rust-core";
import { showToast } from "@/lib/toast/index";
import { formatError } from "@/lib/format-error";
import { useProject } from "@/features/projects";

/**
 * Add-log-entry form. UI only: it collects input and delegates to the
 * AddLogEntry use-case via the container. No persistence or business rules
 * live here (SRP).
 */
export function AddLogEntryForm({ onAdded, onCancel }: { onAdded?: () => void; onCancel?: () => void }) {
  const projectId = useProject().current?.id;
  // The unsent draft is kept per project, so closing the modal does not lose it.
  const [draft, setDraft] = usePersistedState<LogDraft>(
    projectScopedKey("log-draft", projectId),
    EMPTY_LOG_DRAFT,
  );
  const { body, kind } = draft;
  const setBody = (next: string) => setDraft({ ...draft, body: next });
  const setKind = (next: LogKind) => setDraft({ ...draft, kind: next });
  // Read by the async draft action, which may resolve after more typing.
  const latestBody = useRef(body);
  latestBody.current = body;

  const [imageError, setImageError] = useState<string | null>(null);
  // The entry has no file until Create, so its pictures stage as a draft's and move beside it on save.
  const [imagePaste] = useState(() => logImageUpload(null, setImageError));

  // Today's entry, if one exists: saving then appends to it rather than
  // creating a second entry for the same day.
  const [today, setToday] = useState<LogEntry | undefined>(undefined);
  useEffect(() => {
    let cancelled = false;
    getContainer()
      .logbook.loadEntries()
      .then((entries) => {
        if (!cancelled) setToday(findEntryForDay(entries, localIsoDate(new Date())));
      })
      .catch(() => {
        // Offline: no today entry to offer, so saving creates one.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Which save the next submit runs: the form's default is append when today has an entry.
  const intent = useRef<"append" | "create">("create");

  const { busy, error, submit } = useSubmit(async () => {
    const logbook = getContainer().logbook;
    const saved = await saveLogDraft(
      {
        loadEntries: () => logbook.loadEntries(),
        update: (id, patch) => logbook.addLogEntry.update(id, patch),
        add: (draft) => logbook.addLogEntry.add(draft),
      },
      { body, kind },
      localIsoDate(new Date()),
      intent.current === "append",
    );
    const { appended } = saved;
    // The saved entry stands even if its pictures cannot move: their staged refs still read.
    let entry = saved.entry;
    await bestEffort("Moving pictures", async () => {
      entry = await logbook.adoptDraftImages(saved.entry);
    });
    await bestEffort("Git push", () => logbook.pushLog(entry));
    if (!appended) await bestEffort("Chat post", () => logbook.notifyNewLog(entry));
    setDraft(EMPTY_LOG_DRAFT);
    onAdded?.();
  });

  function onFormSubmit(e: React.FormEvent) {
    intent.current = today ? "append" : "create";
    return submit(e);
  }

  /** Today's reading as a draft below what is typed; nothing is saved until Create. */
  async function draftFromReading() {
    setImageError(null);
    try {
      const c = getContainer();
      // On demand: the papers feature would otherwise ship with /log (bundle budget).
      const [{ draftReadingLog }, list, marks] = await Promise.all([
        import("@/features/papers"),
        c.papers.listPapers(),
        c.logbook.listReadingMarks(),
      ]);
      const draft = draftReadingLog(list, marks, new Date());
      if (!draft) return showToast("No reading recorded today");
      setBody(appendToEntryBody(latestBody.current, draft));
    } catch (err) {
      setImageError(formatError(err));
    }
  }

  return (
    <form className="add-form" onSubmit={onFormSubmit}>
      <div className="field">
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <label id="log-new-body">What did you do?</label>
          <Button variant="ghost" size="sm" onClick={() => void draftFromReading()} disabled={busy}>
            Draft from today&apos;s reading
          </Button>
        </div>
        <MarkdownField
          value={body}
          onChange={setBody}
          placeholder="Today I… (markdown supported)"
          labelledBy="log-new-body"
          className="log-body-editor"
          imagePaste={imagePaste}
        />
      </div>
      <div className="field">
        <label htmlFor="kind">Kind</label>
        <Select
          id="kind"
          value={kind}
          onChange={(e) => setKind(e.target.value as LogKind)}
        >
          {readyCore().LOG_KINDS.map((k) => (
            <option key={k} value={k}>
              {k.charAt(0).toUpperCase() + k.slice(1)}
            </option>
          ))}
        </Select>
      </div>
      {today && <p className="hint-text">Today already has an entry.</p>}
      {(error ?? imageError) && <FormError>{error ?? imageError}</FormError>}
      <ModalActions>
        {onCancel && (
          <Button variant="ghost" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
        )}
        {today ? (
          <>
            <Button
              type="button"
              onClick={() => {
                intent.current = "create";
                void submit();
              }}
              disabled={busy || !body.trim()}
            >
              New separate entry
            </Button>
            <Button type="submit" variant="primary" disabled={busy || !body.trim()}>
              {busy ? "Saving…" : "Append to today"}
            </Button>
          </>
        ) : (
          <Button type="submit" variant="primary" disabled={busy || !body.trim()}>
            {busy ? "Creating…" : "Create"}
          </Button>
        )}
      </ModalActions>
    </form>
  );
}
