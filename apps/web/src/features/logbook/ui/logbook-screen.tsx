"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type LabSnapshot, localIsoDate, type LogEntry, type LogKind } from "@weaveforge/core";
import { getContainer } from "@/bootstrap";
import { removeLater, useHiddenKeys } from "@/lib/toast/index";
import { Modal } from "@/components/modal";
import { ChevronLeftIcon, ChevronRightIcon, FilterIcon } from "@/components/view-icons";
import { Popover } from "@/components/popover";
import { FilterSheetBody } from "@/components/filter-row";
import { ScreenLoading } from "@/components/screen-loading";
import { AddLogEntryForm } from "./add-log-entry-form";
import { Select } from "@/components/select";
import { LogMarkdown } from "./log-markdown";
import { logImageUpload } from "./log-image-upload";
import { EntityCard } from "@/components/entity-card";
import { EntityCardMenu } from "@/components/entity-card-menu";
import { ClearFiltersButton, EmptyState } from "@/components/empty-state";
import { useScreenSearch } from "@/lib/hooks/use-screen-search";
import { NavIcon } from "@/app/nav-icon";
import { CollabBodyHost } from "@/features/collab";
import { useScreenData } from "@/lib/hooks/use-screen-data";
import { emptyArray } from "@/lib/parts";
import { formatError } from "@/lib/format-error";
import { ScreenHead } from "@/components/screen-head";
import { FormError } from "@/components/form-error";
import { MarkdownField } from "@/components/markdown-field";
import { statusLabel } from "@/components/status-select";
import { bestEffort, removeLogEntry } from "../application/log-side-effects";
import { Button, IconButton } from "@/components/button";
import { RowButton } from "@/components/controls";
import { AddButton, MoreMenu } from "@/components/header-actions";
import { PastCheckIns, checkInAudienceNote } from "./past-check-ins";
import { calendarLegend, calendarStartMonth } from "../lib/calendar-legend";
import { useProfile } from "@/features/org/profile";
import { readyCore } from "@/lib/rust-core";

/**
 * Logbook screen. Presentation + view-state only; all data access goes through
 * the repository obtained from the container.
 */
export function LogbookScreen() {
  const [addOpen, setAddOpen] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState<LogKind | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [pickedMonth, setPickedMonth] = useState<Date | null>(null);
  const [quickText, setQuickText] = useState("");
  const [quickBusy, setQuickBusy] = useState(false);
  const [quickError, setQuickError] = useState<string | null>(null);

  const loadEntries = useCallback(() => getContainer().logbook.loadEntries(), []);
  const { data, loading, error, reload: load } = useScreenData("logbook", loadEntries);
  const allEntries = data ?? emptyArray<LogEntry>();
  const hiddenKeys = useHiddenKeys();
  const entries = useMemo(
    () => allEntries.filter((e) => !hiddenKeys.has(logKey(e.id))),
    [allEntries, hiddenKeys],
  );
  const [checkIns, setCheckIns] = useState<LabSnapshot[]>([]);
  const [checkInsError, setCheckInsError] = useState<string | null>(null);
  const loadCheckIns = useCallback(async () => {
    try {
      setCheckIns(await getContainer().org.listMyLabSnapshots());
      setCheckInsError(null);
    } catch (err) {
      // Offline or signed out: keep what was shown, and say why it is empty.
      setCheckInsError(formatError(err));
    }
  }, []);
  useEffect(() => {
    void loadCheckIns();
  }, [loadCheckIns]);
  const match = useScreenSearch(search, "log");
  const days = useMemo(
    () =>
      groupByDay(
        match(kind ? entries.filter((e) => e.kind === kind) : entries, (e) => e.id, (e) => `${e.kind} ${e.body}`),
      ),
    [entries, kind, match],
  );

  const dayKeys = useMemo(() => groupByDay(entries).map(([day]) => day), [entries]);
  // Mock B: open on the latest month with entries until the reader pages away.
  const month = pickedMonth ?? calendarStartMonth(dayKeys, new Date());
  const monthName = month.toLocaleDateString(undefined, { month: "long" });
  const weekCutoff = useMemo(() => {
    const d = new Date();
    d.setDate(d.getDate() - 7);
    return localIsoDate(d);
  }, []);
  const thisWeekCount = useMemo(
    () => entries.filter((e) => (e.createdAt ?? "").slice(0, 10) >= weekCutoff).length,
    [entries, weekCutoff],
  );

  async function submitQuick(e: React.FormEvent) {
    e.preventDefault();
    const text = quickText.trim();
    if (!text || quickBusy) return;
    setQuickBusy(true);
    setQuickError(null);
    try {
      await getContainer().logbook.addLogEntry.add({ body: text, kind: "daily" });
      setQuickText("");
      await load();
    } catch (err) {
      setQuickError(formatError(err));
    } finally {
      setQuickBusy(false);
    }
  }

  if (loading) {
    return <ScreenLoading status="Loading logbook…" />;
  }

  return (
    <section className="screen log-screen">
      <ScreenHead
        eyebrow={
          entries.length > 0
            ? `${entries.length} ${entries.length === 1 ? "entry" : "entries"}${thisWeekCount > 0 ? ` · ${thisWeekCount} this week` : ""}`
            : undefined
        }
        search={entries.length > 0 ? { value: search, onChange: setSearch, label: "Search log" } : undefined}
      >
        <AddButton label="New entry" onClick={() => setAddOpen(true)} />
        <MoreMenu items={[{ id: "check-in", label: "Send check-in", onSelect: () => setPublishOpen(true) }]} />
      </ScreenHead>

      {addOpen && (
        <Modal title="New entry" onClose={() => setAddOpen(false)}>
          <AddLogEntryForm onCancel={() => setAddOpen(false)} onAdded={() => { setAddOpen(false); void load(); }} />
        </Modal>
      )}

      {publishOpen && (
        <Modal title="Send check-in" onClose={() => setPublishOpen(false)}>
          <PublishLabSnapshotForm onPublished={() => { setPublishOpen(false); void loadCheckIns(); }} />
        </Modal>
      )}

      {(error ?? quickError) && <FormError>{error ?? quickError}</FormError>}
      {/* Phone only (mock B): search, the calendar behind the month button, and the kind filter. */}
      {entries.length > 0 && (
        <div className="filter-row log-phone-bar">
          <div className="filter-phone">
            <input
              className="search-input"
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search log"
              aria-label="Search log"
            />
            <Popover portal label={monthName} ariaLabel="Calendar">
              {(close) => <LogCalendar entries={entries} month={month} onMonth={setPickedMonth} onJump={close} />}
            </Popover>
            <Button aria-haspopup="dialog" onClick={() => setFiltersOpen(true)}>
              <FilterIcon />
              {kind ? "Filters · 1" : "Filters"}
            </Button>
          </div>
        </div>
      )}
      {filtersOpen && (
        <Modal title="Filters" onClose={() => setFiltersOpen(false)} className="filter-sheet">
          <FilterSheetBody
            facets={[{
              id: "log-kind",
              label: "Kind",
              values: kind ? [kind] : [],
              onChange: (next) => setKind(next.length === 1 ? (next[0] as LogKind) : null),
              options: readyCore().LOG_KINDS.map((k) => ({ value: k, label: statusLabel(k) })),
            }]}
            resultsLabel="Done"
            onClose={() => setFiltersOpen(false)}
          />
        </Modal>
      )}
      {!error && entries.length === 0 && (
        <EmptyState
          variant="first-run"
          icon={<NavIcon name="calendar" />}
          title="No log entries yet"
          body="The logbook is the part you will be glad of in month seven: what you tried today, and what it told you. One line is enough to start."
          action={
            <Button variant="primary" onClick={() => setAddOpen(true)}>
              New entry
            </Button>
          }
        />
      )}
      {/* The overview panel sits beside entries; without any, sent check-ins show here. */}
      {!error && entries.length === 0 && checkIns.length > 0 && (
        <PastCheckIns snapshots={checkIns} error={checkInsError} />
      )}

      {entries.length > 0 && days.length === 0 && (
        <EmptyState
          variant="no-results"
          body="No entries match."
          action={<ClearFiltersButton onClear={() => { setSearch(""); setKind(null); }} />}
        />
      )}
      {entries.length > 0 && (
        <div className="log-layout">
          <div style={{ minWidth: 0, display: "grid", gap: 12, alignContent: "start" }}>
            <form
              onSubmit={(e) => void submitQuick(e)}
              style={{ display: "flex", gap: 8, alignItems: "center" }}
            >
              <input
                className="search-input"
                style={{ flex: 1, minWidth: 0 }}
                placeholder="Today I… (press Enter to log)"
                aria-label="Quick log entry"
                value={quickText}
                disabled={quickBusy}
                onChange={(e) => setQuickText(e.target.value)}
              />
              <Button type="submit" size="sm" variant="primary" disabled={quickBusy || !quickText.trim()}>
                {quickBusy ? "Saving…" : "Log"}
              </Button>
            </form>
            {kind && (
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span className="state-chip" data-state="active">Kind: {statusLabel(kind)}</span>
                <Button variant="ghost" size="sm" onClick={() => setKind(null)}>Clear</Button>
              </div>
            )}
            <ol className={`log-timeline ${entries.length > 20 ? "long-list" : ""}`}>
              {days.map(([date, dayEntries], i) => (
                <li key={date} id={`log-day-${date}`} className="log-day">
                  <DayMark
                    date={date}
                    showMonth={date.slice(0, 7) !== (i === 0 ? localIsoDate(new Date()) : days[i - 1]![0]).slice(0, 7)}
                  />
                  <ul className="log-list">
                    {dayEntries.map((e) => (
                      <LogItem key={e.id} entry={e} onChanged={load} />
                    ))}
                  </ul>
                </li>
              ))}
            </ol>
          </div>
          <aside className="log-side" aria-label="Logbook overview">
            <LogCalendar entries={entries} month={month} onMonth={setPickedMonth} />
            <LogKinds entries={entries} active={kind} onPick={setKind} />
            <PastCheckIns snapshots={checkIns} error={checkInsError} />
          </aside>
        </div>
      )}
    </section>
  );
}

function PublishLabSnapshotForm({ onPublished }: { onPublished: () => void }) {
  const [title, setTitle] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { profile } = useProfile();
  const audienceNote = checkInAudienceNote(profile);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await getContainer().org.publishLabSnapshot({ title, note: note || undefined });
      onPublished();
    } catch (err) {
      setError(formatError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="add-form" onSubmit={(event) => void submit(event)}>
      <p className="muted">
        Freezes this project&rsquo;s current milestones and log entries for your supervisor.
      </p>
      {audienceNote && <p className="muted">{audienceNote}</p>}
      <label>
        Title
        <input
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          required
          placeholder="Week 12 check-in"
        />
      </label>
      <div className="field">
        <label id="checkin-note">Note to supervisor (optional)</label>
        <MarkdownField
          labelledBy="checkin-note"
          value={note}
          onChange={setNote}
          placeholder="What should they focus on?"
          className="md-field"
        />
      </div>
      {error && <FormError>{error}</FormError>}
      <Button type="submit" variant="primary" disabled={busy || !title.trim()}>
        {busy ? "Sending…" : "Send check-in"}
      </Button>
    </form>
  );
}

function LogItem({ entry, onChanged }: { entry: LogEntry; onChanged: () => void }) {
  const [editing, setEditing] = useState(false);
  const hidden = useHiddenKeys().has(logKey(entry.id));
  const { headline, rest } = splitHeadline(entry.body);
  const collapsed = useMemo(() => readyCore().collapseAlert(headline, rest), [headline, rest]);
  const [expanded, setExpanded] = useState(false);

  // Rule D-07: the entry goes at once; the delete runs when the Undo toast closes.
  function remove() {
    removeLater({
      key: logKey(entry.id),
      message: "Log entry deleted",
      remove: async () => {
        const problem = await removeLogEntry(getContainer().logbook, entry);
        if (problem) throw new Error(problem);
      },
      onDeleted: onChanged,
    });
  }

  if (hidden) return null;

  if (editing) {
    return (
      <li className="card log-item">
        <EditLogForm
          entry={entry}
          onCancel={() => setEditing(false)}
          onSaved={async () => {
            setEditing(false);
            await onChanged();
          }}
        />
      </li>
    );
  }

  return (
    <>
      <EntityCard
        as="li"
        className="log-item"
        tone={entry.kind}
        // Same card as papers, notes, experiments, milestones and report
        // sections: what identifies the row on the card, the occasional and
        // destructive controls behind one ⋯. A log entry has no share type yet,
        // so the menu carries Edit and Delete and gains Share with it.
        title={headline}
        status={
          <>
            <time className="log-time" dateTime={entry.createdAt}>{timeOf(entry.createdAt)}</time>
            <span className={`status status-${entry.kind}`}>{statusLabel(entry.kind)}</span>
          </>
        }
        menu={
          <EntityCardMenu
            shareable={false}
            name={headline}
            deleteLabel="Delete log entry"
            onDelete={remove}
            extraItems={[{ id: "edit", label: "Edit", onSelect: () => setEditing(true) }]}
          />
        }
      >
        {collapsed && !expanded ? (
          <>
            <LogMarkdown className="log-body">{collapsed.shown}</LogMarkdown>
            <Button variant="ghost" size="sm" aria-expanded={false} onClick={() => setExpanded(true)}>
              Show {collapsed.hidden} more
            </Button>
          </>
        ) : (
          rest && <LogMarkdown className="log-body">{rest}</LogMarkdown>
        )}
      </EntityCard>
    </>
  );
}

/** The note editor's placeholder for a log entry (DA-102). */
const LOG_PLACEHOLDER = "Today I… (markdown supported)";

/** Names the editor by its label: a `<label for>` cannot point at CodeMirror's content. */
const labelEditor = (labelId: string) => (view: { contentDOM: HTMLElement }) => {
  view.contentDOM.setAttribute("aria-labelledby", labelId);
  // Edit swapped out the menu button, so focus would fall to the page body.
  view.contentDOM.focus();
};

/** The key a log entry hides under while its Undo toast shows. */
const logKey = (id: string) => `log:${id}`;

function EditLogForm({
  entry,
  onCancel,
  onSaved,
}: {
  entry: LogEntry;
  onCancel: () => void;
  onSaved: () => void | Promise<void>;
}) {
  const [body, setBody] = useState(entry.body);
  const [kind, setKind] = useState<LogKind>(entry.kind);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [quickText, setQuickText] = useState("");
  const [quickBusy, setQuickBusy] = useState(false);
  // The body the next save is based on (the one opened, then each one saved), and the saves still running.
  const savedBody = useRef(entry.body);
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  // The note editor's stack for this entry, with its images under its own id (S-16).
  const markdownEditing = useMemo(
    () => ({ placeholder: LOG_PLACEHOLDER, imagePaste: logImageUpload(entry.id, setError) }),
    [entry.id],
  );

  /**
   * Autosave from the collaborative editor. Deliberately does *not* call
   * `onSaved` — that closes the form, and the editor saves while the user is
   * still typing in it. Keeping the local `body` in step means the Kind select
   * can be submitted later without clobbering collaborative edits.
   */
  async function saveBody(nextBody: string) {
    setBody(nextBody);
    const logbook = getContainer().logbook;
    const updated = await saveInOrder({ body: nextBody, kind });
    await bestEffort("Git push", () => logbook.pushLog(updated));
  }

  /** Saves one after another, each based on the body the last one stored, so an outside edit since is kept. */
  function saveInOrder(input: { body: string; kind: LogKind }): Promise<LogEntry> {
    const run = saving.current.then(async () => {
      const updated = await getContainer().logbook.addLogEntry.update(entry.id, input, savedBody.current);
      savedBody.current = updated.body;
      return updated;
    });
    saving.current = run.catch(() => undefined);
    return run;
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const logbook = getContainer().logbook;
      const updated = await saveInOrder({ body, kind });
      await bestEffort("Git push", () => logbook.pushLog(updated));
      await onSaved();
    } catch (err) {
      setError(formatError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="add-form" onSubmit={submit}>
      <div className="field">
        <label id={`body-${entry.id}`}>Edit entry</label>
        <CollabBodyHost
          resourceType="log_entry"
          resourceId={entry.id}
          initialBody={body}
          onSave={saveBody}
          markdownEditing={markdownEditing}
          editorClassName="log-body-editor"
          onViewCreated={labelEditor(`body-${entry.id}`)}
        />
      </div>
      <div className="field">
        <label htmlFor={`kind-${entry.id}`}>Kind</label>
        <Select id={`kind-${entry.id}`} value={kind} onChange={(e) => setKind(e.target.value as LogKind)}>
          {readyCore().LOG_KINDS.map((k) => (
            <option key={k} value={k}>{statusLabel(k)}</option>
          ))}
        </Select>
      </div>
      {error && <FormError>{error}</FormError>}
      <div className="card-foot edit-actions log-edit-bar">
        <Button variant="cancel" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        {/* In collab mode the body is already persisted by the editor's
            autosave, so this button is about leaving the form — but it still
            submits, because the Kind select is not collaborative and would
            otherwise have no way to be saved at all. */}
        <Button type="submit" variant="primary" disabled={busy}>
          {busy ? "Saving…" : "Done"}
        </Button>
      </div>
    </form>
  );
}

/** Entries grouped by day, newest day first, in the order they arrived. */
function groupByDay(entries: readonly LogEntry[]): [string, LogEntry[]][] {
  return readyCore()
    .groupByDay(entries.map((e) => e.entryDate))
    .map((group): [string, LogEntry[]] => [group.day, group.indexes.map((i) => entries[i] as LogEntry)]);
}

/** A yyyy-mm-dd read as a local calendar date, not UTC midnight. */
function localDate(ymd: string): Date {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1);
}

/** The clock time an entry was written, as the card shows it beside its kind. */
function timeOf(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? "" : at.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

/**
 * The body's first line is the card's title and the rest its text, so a
 * one-line entry is all headline. Heading and emphasis marks are dropped.
 */
function splitHeadline(body: string): { headline: string; rest: string } {
  return readyCore().splitHeadline(body);
}

/** The timeline's gutter: the day of the month, big, and its weekday. */
/** The day number and weekday; the month too where it changes down the timeline. */
function DayMark({ date, showMonth }: { date: string; showMonth: boolean }) {
  const day = localDate(date);
  const today = localIsoDate(new Date()) === date;
  const weekday = day.toLocaleDateString(undefined, { weekday: "short" });
  return (
    <div className="log-day-mark">
      <strong>{day.getDate()}</strong>
      <span>{today ? `${weekday}, today` : weekday}</span>
      {showMonth && (
        <span className="log-day-month">{day.toLocaleDateString(undefined, { month: "short", year: "numeric" })}</span>
      )}
    </div>
  );
}

const LEGEND_LABEL = { daily: "Daily", weekly: "Weekly", both: "Both", today: "Today" } as const;

/**
 * A month, Monday first, with ‹ › to page through. A logged day wears its
 * kind's colour (split when a day has both), counts its entries when there is
 * more than one, and jumps to that day in the timeline.
 */
function LogCalendar({
  entries,
  month,
  onMonth,
  onJump,
}: {
  entries: readonly LogEntry[];
  month: Date;
  onMonth: (month: Date) => void;
  /** After a day is picked, e.g. to close the phone popover holding it. */
  onJump?: () => void;
}) {
  const now = new Date();
  const byDay = useMemo(() => new Map(groupByDay(entries)), [entries]);
  const daysInMonth = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const lead = (month.getDay() + 6) % 7;
  const cells: (number | null)[] = [
    ...Array.from({ length: lead }, () => null),
    ...Array.from({ length: daysInMonth }, (_, i) => i + 1),
  ];
  const monthKey = localIsoDate(month).slice(0, 7);
  const loggedThisMonth = [...byDay.keys()].filter((d) => d.startsWith(monthKey)).length;
  const isCurrent = month.getFullYear() === now.getFullYear() && month.getMonth() === now.getMonth();
  const kindsByDay = useMemo(
    () => new Map([...byDay].map(([ymd, list]) => [ymd, new Set(list.map((e) => e.kind))])),
    [byDay],
  );
  const legend = calendarLegend(kindsByDay, monthKey, isCurrent);
  const step = (by: number) => onMonth(new Date(month.getFullYear(), month.getMonth() + by, 1));

  const jumpTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const jumpedElRef = useRef<HTMLElement | null>(null);
  useEffect(() => () => {
    if (jumpTimerRef.current !== null) {
      clearTimeout(jumpTimerRef.current);
      jumpTimerRef.current = null;
    }
    jumpedElRef.current?.classList.remove("is-jumped");
    jumpedElRef.current = null;
  }, []);

  function jump(ymd: string) {
    onJump?.();
    const el = document.getElementById(`log-day-${ymd}`);
    if (!el) return;
    if (jumpTimerRef.current !== null) {
      clearTimeout(jumpTimerRef.current);
      jumpTimerRef.current = null;
    }
    if (jumpedElRef.current && jumpedElRef.current !== el) {
      jumpedElRef.current.classList.remove("is-jumped");
    }
    jumpedElRef.current = el;
    el.scrollIntoView({ behavior: "smooth", block: "start" });
    el.classList.add("is-jumped");
    jumpTimerRef.current = setTimeout(() => {
      jumpTimerRef.current = null;
      el.classList.remove("is-jumped");
      if (jumpedElRef.current === el) jumpedElRef.current = null;
    }, 1400);
  }

  return (
    <div className="card log-calendar">
      <div className="log-calendar-top">
        <IconButton label="Previous month" onClick={() => step(-1)}><ChevronLeftIcon /></IconButton>
        <h2>{month.toLocaleDateString(undefined, isCurrent ? { month: "long" } : { month: "long", year: "numeric" })}</h2>
        <IconButton label="Next month" disabled={isCurrent} onClick={() => step(1)}><ChevronRightIcon /></IconButton>
      </div>
      <div className="log-calendar-grid" role="group" aria-label={`Days logged this month: ${loggedThisMonth}`}>
        {["M", "T", "W", "T", "F", "S", "S"].map((d, i) => (
          <span key={`h${i}`} className="log-calendar-head" aria-hidden="true">{d}</span>
        ))}
        {cells.map((d, i) => {
          if (d == null) return <span key={`e${i}`} />;
          const ymd = localIsoDate(new Date(month.getFullYear(), month.getMonth(), d));
          const today = isCurrent && d === now.getDate();
          const dayEntries = byDay.get(ymd);
          if (!dayEntries) {
            return <span key={ymd} className={today ? "log-calendar-day is-today" : "log-calendar-day"}>{d}</span>;
          }
          const kinds = new Set(dayEntries.map((e) => e.kind));
          const names = dayEntries.map((e) => `${statusLabel(e.kind)}: ${splitHeadline(e.body).headline}`);
          return (
            <RowButton key={ymd} title={names.join("\n")} aria-label={`${ymd}: ${names.join(", ")}`} onClick={() => jump(ymd)}>
              <span
                className={["log-calendar-day", "is-logged", kinds.size > 1 ? "is-mixed" : "", today ? "is-today" : ""].filter(Boolean).join(" ")}
                data-status={kinds.has("weekly") && kinds.size === 1 ? "weekly" : "daily"}
              >
                {d}
                {dayEntries.length > 1 && <b className="log-calendar-count">{dayEntries.length}</b>}
              </span>
            </RowButton>
          );
        })}
      </div>
      {legend.length > 0 && (
        <ul className="log-calendar-legend">
          {legend.map((mark) => (
            <li key={mark}>
              <span
                className={mark === "today" ? "log-calendar-swatch is-today" : mark === "both" ? "log-calendar-swatch is-mixed" : "log-calendar-swatch"}
                data-status={mark === "daily" || mark === "weekly" ? mark : undefined}
                aria-hidden="true"
              />
              {LEGEND_LABEL[mark]}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** How many entries of each kind; picking one shows only that kind (DA-111). */
function LogKinds({
  entries,
  active,
  onPick,
}: {
  entries: readonly LogEntry[];
  active: LogKind | null;
  onPick: (kind: LogKind | null) => void;
}) {
  return (
    <div className="card log-kinds">
      <h2>Kinds</h2>
      <ul>
        {readyCore().LOG_KINDS.map((k) => (
          <li key={k}>
            <RowButton current={active === k} aria-pressed={active === k} onClick={() => onPick(active === k ? null : k)}>
              <span className={`status status-${k}`}>{statusLabel(k)}</span>
              <span className="log-kinds-count">{entries.filter((e) => e.kind === k).length}</span>
            </RowButton>
          </li>
        ))}
      </ul>
    </div>
  );
}
