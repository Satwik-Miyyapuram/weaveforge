"use client";

import { readyCore } from "@/lib/rust-core";
import { useEffect, useMemo, useRef, useState } from "react";
import { useScreenActive } from "@/lib/hooks/use-screen-active";
import {
  type Paper, type PaperRelation, type RelationType, type ReportSection, type VaultPage } from "@weaveforge/core";
import { getContainer } from "@/bootstrap";
import { Select } from "@/components/select";
import { Button, CloseButton, IconButton } from "@/components/button";
import { CloseIcon } from "@/components/view-icons";
import { formatError } from "@/lib/format-error";
import { FormError } from "@/components/form-error";
import { removeRelationLater } from "./remove-relation";
import { relationPhrase } from "./relation-phrase";
import { Chip } from "@/components/controls";
import { Markdown } from "@/components/markdown/markdown";
import { showToast } from "@/lib/toast";
import {
  fetchCitationSnowball,
  type SnowballPaper,
  type SnowballResult,
} from "../application/citation-snowball";

/** Related concepts shown per concept, most frequent first. */
const RELATED_CONCEPT_LIMIT = 12;

interface StoredAnnotation {
  text?: string;
  comment?: string;
  color?: string;
  tags?: string[];
}

/**
 * What to call a paper the graph refers to.
 *
 * The panel is given the papers currently on the canvas, so an edge can point
 * at one that a filter has hidden or that has since been removed. Its id names
 * nothing a reader can act on, so say that it is not here instead. Long titles
 * are cut with an ellipsis, so a cut title cannot be mistaken for the whole
 * one.
 */
/** Relations listed before "Show all n". */
const RELATIONS_SHOWN = 8;

function paperLabel(papers: Paper[], id: string, max = 40): string {
  const title = papers.find((p) => p.id === id)?.title;
  if (!title) return "a paper not in this view";
  return title.length > max ? `${title.slice(0, max - 1)}…` : title;
}

/** Side panel for a selected paper, note, report section, or concept node. */
export function GraphSidePanel({
  paper,
  note,
  section,
  conceptName,
  papers,
  notes,
  relations,
  tagToPapers,
  tagToNotes,
  onClose,
  onFocusLocal,
  localActive = false,
  onRefresh,
  onSelectPaper,
  onSelectNote,
  onSelectConcept,
}: {
  paper: Paper | null;
  note: VaultPage | null;
  section?: ReportSection | null;
  conceptName: string | null;
  papers: Paper[];
  notes: VaultPage[];
  relations: PaperRelation[];
  tagToPapers: Map<string, string[]>;
  tagToNotes: Map<string, string[]>;
  onClose: () => void;
  onFocusLocal?: () => void;
  localActive?: boolean;
  onRefresh: () => void;
  onSelectPaper: (id: string) => void;
  onSelectNote: (id: string) => void;
  onSelectConcept: (name: string) => void;
}) {
  const visible = Boolean(paper || note || section || conceptName);
  const screenActive = useScreenActive();

  useEffect(() => {
    if (!visible || !screenActive) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [visible, screenActive, onClose]);

  if (!visible) return null;

  const kindLabel = paper ? "Paper" : note ? "Note" : section ? "Report" : "Concept";

  return (
    <aside
      className="graph-side-panel card"
      role="region"
      aria-label={`${kindLabel} details`}
    >
      <div className="graph-side-head">
        <span className="graph-side-chips">
          <span className="graph-side-kind">{kindLabel}</span>
          {paper && <span className="status-pill">{readyCore().enumLabel("paperStatus", paper.status)}</span>}
          {section && <span className="status-pill">{readyCore().humanise(section.status)}</span>}
        </span>
        {onFocusLocal && !localActive && (
          <Button variant="ghost" size="sm" onClick={onFocusLocal}>
            Focus local
          </Button>
        )}
        <CloseButton label="Close panel" onClick={onClose} />
      </div>
      {paper && (
        <PaperPanel
          paper={paper}
          relations={relations}
          papers={papers}
          onRefresh={onRefresh}
          onSelectPaper={onSelectPaper}
          onSelectConcept={onSelectConcept}
        />
      )}
      {note && !paper && !section && (
        <NotePanel note={note} onSelectConcept={onSelectConcept} />
      )}
      {section && !paper && !note && <SectionPanel section={section} />}
      {conceptName && !paper && !note && !section && (
        <ConceptPanel
          name={conceptName}
          papers={papers}
          notes={notes}
          tagToPapers={tagToPapers}
          tagToNotes={tagToNotes}
          onSelectPaper={onSelectPaper}
          onSelectNote={onSelectNote}
          onSelectConcept={onSelectConcept}
          onMerged={onRefresh}
        />
      )}
    </aside>
  );
}

/** @internal exported for tests */
export function PaperPanel({
  paper,
  relations,
  papers,
  onRefresh,
  onSelectPaper,
  onSelectConcept,
}: {
  paper: Paper;
  relations: PaperRelation[];
  papers: Paper[];
  onRefresh: () => void;
  onSelectPaper: (id: string) => void;
  onSelectConcept: (name: string) => void;
}) {
  const [linking, setLinking] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [snowballBusy, setSnowballBusy] = useState(false);
  const [snowballError, setSnowballError] = useState<string | null>(null);
  const [snowball, setSnowball] = useState<SnowballResult | null>(null);
  const [snowballTab, setSnowballTab] = useState<"citedBy" | "references">("citedBy");
  const [addingId, setAddingId] = useState<string | null>(null);
  const snowballAbortRef = useRef<AbortController | null>(null);
  const snowballReqIdRef = useRef(0);
  const touching = relations.filter((e) => e.fromPaper === paper.id || e.toPaper === paper.id);

  useEffect(() => {
    snowballReqIdRef.current += 1;
    snowballAbortRef.current?.abort();
    snowballAbortRef.current = null;
    setSnowballBusy(false);
    setSnowball(null);
    setSnowballError(null);
    return () => {
      snowballReqIdRef.current += 1;
      snowballAbortRef.current?.abort();
      snowballAbortRef.current = null;
    };
  }, [paper.id]);

  async function runSnowball() {
    snowballAbortRef.current?.abort();
    const ac = new AbortController();
    snowballAbortRef.current = ac;
    const reqId = ++snowballReqIdRef.current;
    setSnowballBusy(true);
    setSnowballError(null);
    try {
      const res = await fetchCitationSnowball(paper, papers, { signal: ac.signal });
      if (ac.signal.aborted || reqId !== snowballReqIdRef.current) return;
      setSnowball(res);
      if (res.citedBy.length === 0 && res.references.length > 0) {
        setSnowballTab("references");
      }
    } catch (err) {
      if (ac.signal.aborted || reqId !== snowballReqIdRef.current) return;
      setSnowballError(`Could not load citations: ${formatError(err)}`);
    } finally {
      if (reqId === snowballReqIdRef.current) {
        setSnowballBusy(false);
      }
    }
  }

  async function addSnowballPaper(item: SnowballPaper, direction: "citedBy" | "references") {
    setAddingId(item.openalexId);
    try {
      const c = getContainer();
      const added = await c.papers.addPaper.addManual({
        title: item.title,
        authors: item.authors,
        year: item.year,
        doi: item.doi,
        url: item.url,
      });
      await c.graph.addRelation
        .add({
          fromPaper: direction === "references" ? paper.id : added.id,
          toPaper: direction === "references" ? added.id : paper.id,
          relation: "cites",
          source: "manual",
        })
        .catch(() => undefined);
      setSnowball((prev) =>
        prev
          ? {
              references: prev.references.filter((p) => p.openalexId !== item.openalexId),
              citedBy: prev.citedBy.filter((p) => p.openalexId !== item.openalexId),
            }
          : null,
      );
      showToast(`Added “${item.title}” to library & graph`);
      onRefresh();
    } catch (err) {
      setSnowballError(`Could not add paper: ${formatError(err)}`);
    } finally {
      setAddingId(null);
    }
  }

  async function autoLinkPaper() {
    setLinking(true);
    setLinkError(null);
    try {
      await getContainer().graph.linkCitations.forPaper(paper);
      onRefresh();
    } catch (err) {
      // Said here rather than left unhandled with a button that just comes back (P2-226).
      setLinkError(`Could not link citations: ${formatError(err)}`);
    } finally {
      setLinking(false);
    }
  }

  /**
   * Unlink one relation from here.
   *
   * Deleting an edge used to mean clicking it on the canvas — a target a few
   * pixels wide, and one that sits off-screen whenever either end is out of
   * view. The panel already lists the relations, so the row carries the action.
   */
  function removeRelation(id: string) {
    removeRelationLater(id, onRefresh);
  }

  return (
    <div className="graph-side-body">
      <h3 className="graph-side-title">{paper.title}</h3>
      {paper.authors.length > 0 && (
        <p className="muted graph-side-meta">{paper.authors.join(", ")}</p>
      )}
      {paper.tags.length > 0 && (
        <div className="tag-chips">
          {paper.tags.map((t) => (
            <Chip key={t} onClick={() => onSelectConcept(t)}>
              #{t}
            </Chip>
          ))}
        </div>
      )}
      <div className="graph-side-actions">
        <Button variant="primary" href={`/papers?paper=${encodeURIComponent(paper.id)}`}>
          Open in Papers
        </Button>
        <Button onClick={() => void autoLinkPaper()} disabled={linking}>
          {linking ? "Linking…" : "Auto-link citations"}
        </Button>
        <Button onClick={() => void runSnowball()} disabled={snowballBusy}>
          {snowballBusy ? "Snowballing…" : "Snowball citations"}
        </Button>
      </div>
      {linkError && <FormError>{linkError}</FormError>}
      {snowballError && <FormError>{snowballError}</FormError>}
      {snowball && (
        <div className="graph-side-section" data-testid="graph-snowball-panel">
          <div className="graph-side-label">
            Citation snowball (OpenAlex)
          </div>
          <div className="graph-side-actions">
            <Button
              size="sm"
              variant={snowballTab === "citedBy" ? "primary" : "ghost"}
              onClick={() => setSnowballTab("citedBy")}
            >
              Cited by ({snowball.citedBy.length})
            </Button>
            <Button
              size="sm"
              variant={snowballTab === "references" ? "primary" : "ghost"}
              onClick={() => setSnowballTab("references")}
            >
              References ({snowball.references.length})
            </Button>
          </div>
          {(snowballTab === "citedBy" ? snowball.citedBy : snowball.references).length === 0 ? (
            <p className="muted">No unadded papers found in this direction.</p>
          ) : (
            <ul className="graph-side-list">
              {(snowballTab === "citedBy" ? snowball.citedBy : snowball.references).map((item) => (
                <li key={item.openalexId} className="graph-side-rel">
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 500, fontSize: "0.85rem", lineHeight: 1.3 }}>
                      {item.title}
                    </div>
                    <div className="muted" style={{ fontSize: "0.75rem" }}>
                      {[
                        item.authors[0] ? `${item.authors[0]}${item.authors.length > 1 ? " et al." : ""}` : null,
                        item.year ? String(item.year) : null,
                        typeof item.citedByCount === "number" ? `${item.citedByCount} cites` : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </div>
                  </div>
                  <Button
                    size="sm"
                    disabled={addingId === item.openalexId}
                    onClick={() => void addSnowballPaper(item, snowballTab)}
                  >
                    {addingId === item.openalexId ? "Adding…" : "+ Add"}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {touching.length > 0 && (
        <div className="graph-side-section">
          <div className="graph-side-label">Relations · {touching.length}</div>
          <ul className="graph-side-list">
            {(showAll ? touching : touching.slice(0, RELATIONS_SHOWN)).map((e) => {
              const outgoing = e.fromPaper === paper.id;
              const otherId = outgoing ? e.toPaper : e.fromPaper;
              return (
                <li key={e.id} className="graph-side-rel">
                  <span className="graph-side-rel-kind" style={{ borderColor: readyCore().graphPalette().relation[e.relation] }}>
                    {relationPhrase(e.relation, outgoing)}
                  </span>
                  <Button variant="link" onClick={() => onSelectPaper(otherId)}>
                    {paperLabel(papers, otherId)}
                  </Button>
                  {e.source === "auto" && <span className="muted"> (auto)</span>}
                  <span className="graph-side-rel-remove">
                    <CloseButton
                      size="sm"
                      label={`Delete relation with ${paperLabel(papers, otherId)}`}
                      tip="Delete relation"
                      onClick={() => removeRelation(e.id)}
                    />
                  </span>
                </li>
              );
            })}
          </ul>
          {touching.length > RELATIONS_SHOWN && (
            <Button size="sm" variant="ghost" onClick={() => setShowAll((v) => !v)} aria-expanded={showAll}>
              {showAll ? "Show fewer" : `Show all ${touching.length}`}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function NotePanel({
  note,
  onSelectConcept,
}: {
  note: VaultPage;
  onSelectConcept: (name: string) => void;
}) {
  const uniqueTags = readyCore().extractHashtags(`${note.title}\n${note.body}`);

  return (
    <div className="graph-side-body">
      <h3 className="graph-side-title">{note.title}</h3>
      {uniqueTags.length > 0 && (
        <div className="tag-chips">
          {uniqueTags.map((t) => (
            <Chip key={t} onClick={() => onSelectConcept(t)}>
              #{t}
            </Chip>
          ))}
        </div>
      )}
      <div className="graph-side-actions">
        <Button variant="primary" href={`/notes?page=${encodeURIComponent(note.id)}`}>
          Open in Notes
        </Button>
      </div>
    </div>
  );
}

function SectionPanel({ section }: { section: ReportSection }) {
  return (
    <div className="graph-side-body">
      <h3 className="graph-side-title">{section.title}</h3>
      {section.sectionNo && <p className="muted">§ {section.sectionNo}</p>}
      <p className="muted">{section.wordCount} words</p>
      <div className="graph-side-actions">
        <Button variant="primary" href={`/report?section=${encodeURIComponent(section.id)}`}>
          Open in Report
        </Button>
      </div>
    </div>
  );
}

function ConceptPanel({
  name,
  papers,
  notes,
  tagToPapers,
  tagToNotes,
  onSelectPaper,
  onSelectNote,
  onSelectConcept,
  onMerged,
}: {
  name: string;
  papers: Paper[];
  notes: VaultPage[];
  tagToPapers: Map<string, string[]>;
  tagToNotes: Map<string, string[]>;
  onSelectPaper: (id: string) => void;
  onSelectNote: (id: string) => void;
  onSelectConcept: (name: string) => void;
  onMerged: () => void;
}) {
  const [mergeOpen, setMergeOpen] = useState(false);
  const [mergeInto, setMergeInto] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const linkedPapers = useMemo(() => {
    const idSet = new Set(tagToPapers.get(name) ?? []);
    return papers.filter((p) => idSet.has(p.id));
  }, [papers, tagToPapers, name]);
  const linkedNotes = useMemo(() => {
    const idSet = new Set(tagToNotes.get(name) ?? []);
    return notes.filter((n) => idSet.has(n.id));
  }, [notes, tagToNotes, name]);
  const linkedCount = linkedPapers.length + linkedNotes.length;

  const relatedConcepts = useMemo(
    () => readyCore().relatedConcepts(name, linkedPapers, linkedNotes, RELATED_CONCEPT_LIMIT),
    [linkedPapers, linkedNotes, name],
  );

  const evidence = useMemo(() => {
    const out: { paper: Paper; ann: StoredAnnotation }[] = [];
    for (const p of linkedPapers) {
      const anns = (p.metadata?.annotations as StoredAnnotation[] | undefined) ?? [];
      for (const a of anns) {
        const tags = [
          ...(a.tags ?? []),
        ];
        if (tags.some((t) => t.toLowerCase() === name.toLowerCase())) {
          out.push({ paper: p, ann: a });
        }
      }
    }
    return out.slice(0, 6);
  }, [linkedPapers, name]);

  const allConcepts = useMemo(() => {
    const set = new Set<string>();
    for (const p of papers) for (const t of p.tags) set.add(t);
    return [...set].filter((t) => t !== name).sort();
  }, [papers, name]);

  async function merge() {
    if (!mergeInto) return;
    setBusy(true);
    setError(null);
    try {
      const { manageTags, tags } = getContainer().graph;
      const keep = await tags.findByName(mergeInto);
      const drop = await tags.findByName(name);
      if (!keep || !drop) throw new Error("Tag not found.");
      await manageTags.mergeConcepts(keep.id, drop.id);
      setMergeOpen(false);
      onMerged();
      onSelectConcept(mergeInto);
    } catch (err) {
      setError(formatError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="graph-side-body">
      <h3 className="graph-side-title" style={{ color: readyCore().tagColor(name) }}>#{name}</h3>
      <p className="muted">{linkedCount} item{linkedCount === 1 ? "" : "s"}</p>
      <div className="graph-side-actions">
        <Button onClick={() => setMergeOpen((v) => !v)}>
          Merge alias…
        </Button>
      </div>
      {mergeOpen && (
        <div className="graph-merge-box">
          <label className="muted" htmlFor="merge-into">Merge into</label>
          <Select
            id="merge-into"
            value={mergeInto}
            onChange={(e) => setMergeInto(e.target.value)}
            aria-label="Merge into"
            searchable
          >
            <option value="">Pick concept…</option>
            {allConcepts.map((t) => (
              <option key={t} value={t}>#{t}</option>
            ))}
          </Select>
          {error && <FormError>{error}</FormError>}
          <Button variant="primary" disabled={!mergeInto || busy} onClick={() => void merge()}>
            {busy ? "Merging…" : "Merge"}
          </Button>
        </div>
      )}
      {linkedPapers.length > 0 && (
        <div className="graph-side-section">
          <div className="muted">Papers</div>
          <ul className="graph-side-list">
            {linkedPapers.map((p) => (
              <li key={p.id}>
                <Button variant="link" onClick={() => onSelectPaper(p.id)}>
                  {p.title}
                </Button>
                <span className="muted"> · {readyCore().enumLabel("paperStatus", p.status)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {linkedNotes.length > 0 && (
        <div className="graph-side-section">
          <div className="muted">Notes</div>
          <ul className="graph-side-list">
            {linkedNotes.map((n) => (
              <li key={n.id}>
                <Button variant="link" onClick={() => onSelectNote(n.id)}>
                  {n.title}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {relatedConcepts.length > 0 && (
        <div className="graph-side-section">
          <div className="muted">Co-occurring</div>
          <div className="tag-chips">
            {relatedConcepts.map(([t, n]) => (
              <Chip key={t} onClick={() => onSelectConcept(t)}>
                #{t} <span className="muted">({n})</span>
              </Chip>
            ))}
          </div>
        </div>
      )}
      {evidence.length > 0 && (
        <div className="graph-side-section">
          <div className="muted">Annotation evidence</div>
          <ul className="annotation-list">
            {evidence.map(({ paper: p, ann }, i) => (
              <li key={i} className="annotation">
                {ann.color && <span className="annotation-swatch" style={{ background: ann.color }} aria-hidden />}
                <div className="annotation-body">
                  <Button variant="link" size="sm" onClick={() => onSelectPaper(p.id)}>
                    {paperLabel(papers, p.id, 48)}
                  </Button>
                  {ann.text && <p className="annotation-text">{ann.text}</p>}
                  {ann.comment && <Markdown className="annotation-comment">{ann.comment}</Markdown>}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** Popover for a selected relation edge. */
export function EdgeDetailPopover({
  edge,
  papers,
  position,
  onClose,
  onDeleted,
}: {
  edge: PaperRelation;
  papers: Paper[];
  position: { x: number; y: number };
  onClose: () => void;
  onDeleted: () => void;
}) {
  function remove() {
    removeRelationLater(edge.id, onDeleted);
    onClose();
  }

  return (
    <div
      className="graph-edge-popover card"
      style={{ left: position.x, top: position.y }}
      role="dialog"
      aria-label="Relation edge"
    >
      <div className="graph-edge-popover-head">
        <span className="legend-swatch" style={{ background: readyCore().graphPalette().relation[edge.relation as RelationType] }} />
        <strong>{readyCore().enumLabel("relation", edge.relation)}</strong>
        <IconButton label="Close panel" onClick={onClose}><CloseIcon /></IconButton>
      </div>
      <p className="muted graph-edge-popover-path">
        {paperLabel(papers, edge.fromPaper, 36)} → {paperLabel(papers, edge.toPaper, 36)}
      </p>
      {edge.note && <Markdown>{edge.note}</Markdown>}
      <p className="muted">Source: {edge.source}</p>
      <Button onClick={remove}>Delete relation</Button>
    </div>
  );
}
