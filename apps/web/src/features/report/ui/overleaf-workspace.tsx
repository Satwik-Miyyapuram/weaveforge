"use client";

import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { Button } from "@/components/button";
import { CardColumns } from "@/components/card-columns";
import { FilterRow } from "@/components/filter-row";
import { FormError } from "@/components/form-error";
import { Menu, type MenuItem } from "@/components/menu";
import { Popover } from "@/components/popover";
import { desktop } from "@/lib/desktop/desktop-bridge";
import { overleafSyncAvailable } from "@/features/overleaf/application/parts";
import type { WorkshopClientDeps } from "@/features/overleaf/infrastructure/workshop-session-client";
import {
  filterOverleafProjects,
  mergeOverleafProjects,
  pickedOverleafProjects,
  type OverleafProjectRow,
} from "../lib/parts";
import { OverleafConnect } from "./overleaf-connect";
import { hasOverleafThumb, OverleafProjectCard } from "./overleaf-project-card";
import { OverleafProjectDetail } from "./overleaf-project-detail";
import { pinnedProjectsStore, shownProjectsStore, type ProjectPicksStore } from "./overleaf-project-picks";
import { linkedReportsGateway, useLinkedReports, type LinkedReportsGateway } from "./use-linked-reports";
import { browserClient, browserStore, useWorkshopSession, type WorkshopSessionStore } from "./use-workshop-session";
import { MoreIcon } from "@/components/view-icons";

/** Mock B deals the tiles into 4 columns on a desk and 2 on a phone; the phone width matches the phone chrome (below 900px). */
const PHONE = "(max-width: 899px)";
const isPhone = () => typeof window !== "undefined" && !!window.matchMedia?.(PHONE).matches;
function onPhoneChange(notify: () => void): () => void {
  if (typeof window === "undefined" || !window.matchMedia) return () => {};
  const mq = window.matchMedia(PHONE);
  mq.addEventListener("change", notify);
  return () => mq.removeEventListener("change", notify);
}

function rowMeta(row: OverleafProjectRow, signedIn: boolean): string {
  if (!row.report) return "In your Overleaf account";
  const parts = ["Linked", row.report.entry_file];
  if (signedIn && !row.inAccount) parts.push("not in the signed-in account");
  return parts.join(" · ");
}

/** What the screen header shows: the count line, the project search and the ⋯ menu. */
export type OverleafHead = {
  eyebrow: string | undefined;
  search: { value: string; onChange: (value: string) => void; label: string } | undefined;
  menu: ReactNode;
};

/**
 * The Overleaf tab: connect once, then one list of projects (the signed-in
 * account's, plus any linked reports the gateway lists, marked ★; the app's
 * own gateway lists none from 0.9.8). "Choose projects" turns the list into checkboxes for which
 * account projects show. Opening one shows Write and PDF.
 *
 * The sign-in cookie is sent once and kept by the routes (sealed on the server,
 * or in this device's keychain when `inShell`); this screen holds only the
 * session id. `workshop` false (a browser copy with no account) hides sign-in.
 */
export function OverleafWorkspace({
  client = browserClient,
  store = browserStore,
  inShell = false,
  signInWindow = desktop()?.overleafSignIn,
  canEditAsFiles = overleafSyncAvailable(),
  workshop,
  projectId,
  gateway = linkedReportsGateway,
  picks,
  pins,
  onExport,
  onlyProjectId,
  head,
}: {
  client?: WorkshopClientDeps;
  store?: WorkshopSessionStore;
  inShell?: boolean;
  /** Opens Overleaf's own sign-in in an app window; answers a session id, or null if closed. */
  signInWindow?: () => Promise<string | null>;
  /** Git pull/push into the vault is available (desktop app only). */
  canEditAsFiles?: boolean;
  /** Sign-in routes exist (see `canShowWorkshop`). */
  workshop: boolean;
  /** The open WeaveForge project; Git links belong to it. */
  projectId: string | null;
  gateway?: LinkedReportsGateway;
  /** Remembers which account projects the list shows; by default in the project's settings file. */
  picks?: ProjectPicksStore;
  /** Remembers which projects sit at the top of the list; by default in the project's settings file. */
  pins?: ProjectPicksStore;
  /** Opens the ZIP export, to start a new Overleaf project from this one. */
  onExport: () => void;
  /** Shows just this Overleaf project, as the editor's sidebar opens it: no list, no back. */
  onlyProjectId?: string;
  /** Renders the screen header from the list's count, search and menu; without it a plain row shows them. */
  head?: (h: OverleafHead) => ReactNode;
}) {
  const session = useWorkshopSession({ client, store, signInWindow, enabled: workshop });
  const linked = useLinkedReports(projectId, gateway);
  const narrow = useSyncExternalStore(onPhoneChange, isPhone, () => false);
  const [query, setQuery] = useState("");
  const [openId, setOpenId] = useState<string | null>(onlyProjectId ?? null);
  /** The ticked ids while choosing which projects show; null when not choosing. */
  const [draft, setDraft] = useState<Set<string> | null>(null);
  const picksStore = useMemo(() => picks ?? shownProjectsStore(projectId), [picks, projectId]);
  const pinsStore = useMemo(() => pins ?? pinnedProjectsStore(projectId), [pins, projectId]);
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [pinned, setPinned] = useState<Set<string>>(() => new Set());
  // A list that cannot be read shows all projects, none pinned; a failed save still applies until the tab closes.
  useEffect(() => {
    let live = true;
    picksStore.get().then((ids) => live && setPicked(ids ? new Set(ids) : null), () => {});
    pinsStore.get().then((ids) => live && setPinned(new Set(ids ?? [])), () => {});
    return () => {
      live = false;
    };
  }, [picksStore, pinsStore]);
  const pick = (next: Set<string> | null) => {
    setPicked(next);
    picksStore.set(next ? [...next] : null).catch(() => {});
  };
  const togglePin = (id: string) => {
    const next = new Set(pinned);
    if (!next.delete(id)) next.add(id);
    setPinned(next);
    pinsStore.set([...next]).catch(() => {});
  };

  const rows = useMemo(
    () => mergeOverleafProjects(session.projects, linked.reports),
    [session.projects, linked.reports],
  );
  const visible = pickedOverleafProjects(rows, picked);
  const shown = filterOverleafProjects(visible, query);
  const shownPinned = shown.filter((row) => pinned.has(row.id));
  const shownRest = shown.filter((row) => !pinned.has(row.id));
  const open = rows.find((row) => row.id === openId) ?? null;
  const signedIn = Boolean(session.sessionId);
  const loading = signedIn && session.projects === null && !session.loadFailed;
  const error = [session.error, linked.error].filter(Boolean).join(" ");

  const accountIds = rows.filter((row) => !row.report).map((row) => row.id);
  const choosing = draft !== null;
  const startChoosing = () => { setDraft(new Set(visible.filter((row) => !row.report).map((row) => row.id))); setQuery(""); };
  const toggle = (id: string) => setDraft((was) => {
    const next = new Set(was);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  const finishChoosing = () => {
    if (draft) pick(accountIds.every((id) => draft.has(id)) ? null : draft);
    setDraft(null);
  };

  const menuItems: MenuItem[] = [
    ...(signedIn && accountIds.length > 0 && !choosing
      ? [{ id: "choose", label: "Choose projects", onSelect: startChoosing }]
      : []),
    ...(signedIn ? [{ id: "account", kind: "header" as const, label: "Signed in to Overleaf" }] : []),
    ...(signedIn ? [{ id: "disconnect", label: "Disconnect", danger: true, onSelect: () => void session.disconnect() }] : []),
  ];
  const accountMenu = menuItems.length > 0 && (
    <Popover trigger="icon" label={<MoreIcon />} ariaLabel="Overleaf account" align="right">
      {(close) => <Menu onClose={close} ariaLabel="Overleaf account" items={menuItems} />}
    </Popover>
  );

  const listing = !open && rows.length > 0;
  const withPreview = useMemo(() => rows.filter((row) => hasOverleafThumb(row.id)).length, [rows]);
  const headParts: OverleafHead = {
    eyebrow: listing ? `${rows.length} projects · ${withPreview} with preview` : undefined,
    search: listing ? { value: query, onChange: setQuery, label: "Search projects" } : undefined,
    menu: accountMenu || null,
  };
  const headRow = head ? head(headParts) : (headParts.search || headParts.menu) && (
    <div className="overleaf-head">
      {headParts.search && (
        <input
          className="overleaf-project-list__search"
          type="search"
          aria-label="Search projects"
          placeholder="Search projects"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      )}
      {headParts.menu}
    </div>
  );

  const cardList = (list: OverleafProjectRow[]) => (
    <CardColumns
      className="overleaf-cards"
      items={list}
      getKey={(row) => row.id}
      gap={8}
      minColumnWidth={narrow ? 150 : 210}
      renderItem={(row) => (
        <OverleafProjectCard
          row={row}
          meta={rowMeta(row, signedIn)}
          sessionId={session.sessionId}
          authHeaders={client.authHeaders}
          onOpen={() => setOpenId(row.id)}
          pinned={pinned.has(row.id)}
          onTogglePin={() => togglePin(row.id)}
        />
      )}
    />
  );

  const connect = workshop && !signedIn && (
    <OverleafConnect session={session} hasSignInWindow={Boolean(signInWindow)} inShell={inShell} canEditAsFiles={canEditAsFiles} />
  );

  const status = (
    <>
      {error && <FormError>{error}</FormError>}
      {session.loadFailed && (
        <div>
          <Button size="sm" variant="primary" onClick={session.retry}>Retry</Button>
        </div>
      )}
      {loading && <p className="muted" role="status">Loading projects…</p>}
    </>
  );

  const detail = (row: OverleafProjectRow, onBack?: () => void) => (
    <OverleafProjectDetail
      key={row.id}
      row={row}
      session={session}
      client={client}
      inShell={inShell}
      canEditAsFiles={canEditAsFiles}
      onUnlink={linked.unlink}
      onLinksChanged={() => void linked.reload()}
      onError={linked.setError}
      onBack={onBack}
    />
  );

  if (onlyProjectId) {
    return (
      <section className="overleaf-workspace" aria-label="Overleaf project">
        {status}
        {!signedIn && connect}
        {open
          ? detail(open)
          : session.projects !== null && <p className="muted">This project is not in your Overleaf account or linked to this project.</p>}
      </section>
    );
  }

  return (
    <section className="overleaf-workspace" aria-label="Overleaf projects">
      {headRow}
      {status}
      {signedIn ? null : connect && linked.reports.length > 0 ? (
        <details className="overleaf-conn-details">
          <summary>Sign in to Overleaf to write live and see the PDF</summary>
          {connect}
        </details>
      ) : (
        connect
      )}

      {head && listing && !choosing && (
        <FilterRow
          label="Filter projects"
          search={{ value: query, onChange: setQuery, label: "Search projects" }}
          resultsLabel={`Show ${shown.length} ${shown.length === 1 ? "project" : "projects"}`}
          facets={[]}
        />
      )}
      {open ? (
        detail(open, () => setOpenId(null))
      ) : rows.length === 0 && !loading ? (
        <div className="overleaf-empty">
          <h2>No Overleaf projects yet</h2>
          <p className="muted">
            {signedIn ? "This Overleaf account has no projects. " : ""}
            Start one from this project&apos;s report as a ZIP.
          </p>
          <div className="linked-overleaf-form__actions">
            <Button variant="primary" onClick={onExport}>Export for Overleaf</Button>
          </div>
        </div>
      ) : rows.length > 0 ? (
        <div className="overleaf-project-list">
          {choosing && (
            <div className="overleaf-project-list__head">
              <h2>Choose projects to show</h2>
              <Button size="sm" variant="ghost" onClick={() => setDraft(new Set(accountIds))}>All</Button>
              <Button size="sm" variant="ghost" onClick={() => setDraft(new Set())}>None</Button>
              <Button size="sm" variant="cancel" onClick={() => setDraft(null)}>Cancel</Button>
              <Button size="sm" variant="primary" onClick={finishChoosing}>Done</Button>
            </div>
          )}
          {choosing ? (
            <ul className="overleaf-picks">
              {filterOverleafProjects(rows, query).map((row) => (
                <li key={row.id}>
                  <label className="overleaf-pick">
                    <input
                      type="checkbox"
                      className="wf-check"
                      checked={Boolean(row.report) || draft.has(row.id)}
                      disabled={Boolean(row.report)}
                      onChange={() => toggle(row.id)}
                    />
                    <span>
                      <strong>
                        {row.report && <span className="overleaf-star" title="Linked to this WeaveForge project">★ </span>}
                        {row.name}
                      </strong>
                      <small>{row.report ? "Linked, always shown" : "In your Overleaf account"}</small>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          ) : visible.length === 0 ? (
            <p className="muted">No projects shown. Use Choose projects to pick some.</p>
          ) : shown.length === 0 ? (
            <p className="muted">No projects match “{query.trim()}”.</p>
          ) : (
            cardList([...shownPinned, ...shownRest])
          )}
          {!choosing && visible.length > 0 && visible.length < rows.length && (
            <p className="muted overleaf-project-list__hint">{`${rows.length - visible.length} hidden`}</p>
          )}
        </div>
      ) : null}
    </section>
  );
}
