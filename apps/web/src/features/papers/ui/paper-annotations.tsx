"use client";

import { useCallback, useEffect, useState } from "react";
import { type Paper, type QuotationType } from "@weaveforge/core";
import { getContainer } from "@/bootstrap";
import { formatError } from "@/lib/format-error";
import { Select } from "@/components/select";
import { QUOTATION_TYPES, QUOTATION_TYPE_LABELS } from "@/lib/parts";
import { readyCore } from "@/lib/rust-core";
import { useTransientFlag } from "@/lib/hooks/use-copy-feedback";
import type { StoredZoteroAnnotation } from "../domain/zotero";
import { Button } from "@/components/button";
import { Chip } from "@/components/controls";
import { Markdown } from "@/components/markdown/markdown";

type StoredAnnotation = StoredZoteroAnnotation;

/** Read-only list of Zotero PDF annotations cached on the paper (metadata.annotations). */
export function PaperAnnotations({ paper, readOnly }: { paper: Paper; readOnly: boolean }) {
  const anns = (paper.metadata?.["annotations"] as StoredAnnotation[] | undefined) ?? [];
  const [msg, setMsg] = useState<string | null>(null);
  const { activeKey: transientMsg, trigger: flashMsg, clear: clearFlashMsg } = useTransientFlag(1500);
  const shownMsg = transientMsg ?? msg;
  const [sections, setSections] = useState<{ id: string; title: string }[]>([]);
  const [pins, setPins] = useState<Map<string, string>>(new Map());
  const [quotationTypes, setQuotationTypes] = useState<Map<string, QuotationType>>(new Map());
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const reloadPins = useCallback(async () => {
    const papers = getContainer().papers;
    const [availableSections, currentPins, currentTypes] = await Promise.all([
      papers.listReportSections(),
      papers.listAnnotationPinsForPaper(paper.id),
      papers.listAnnotationQuotationTypesForPaper(paper.id),
    ]);
    setSections(availableSections.map(({ id, title }) => ({ id, title })));
    setPins(new Map(currentPins.map((pin) => [pin.annotationKey, pin.reportSectionId])));
    setQuotationTypes(
      new Map(currentTypes.map((row) => [row.annotationKey, row.quotationType])),
    );
  }, [paper.id]);

  useEffect(() => {
    let cancelled = false;
    void reloadPins().catch((error) => {
      if (!cancelled) setMsg(formatError(error));
    });
    return () => {
      cancelled = true;
    };
  }, [reloadPins]);

  if (anns.length === 0) return null;

  const pageAnnotations = anns.filter((a) => a.kind !== "note");
  const zoteroNotes = anns.filter((a) => a.kind === "note");

  async function copyCite(a: StoredAnnotation) {
    const quote = (a.text ?? a.comment ?? "").trim();
    if (!quote) return;
    try {
      await navigator.clipboard.writeText(readyCore().formatQuoteCiteClipboard(quote, paper.title));
      setMsg(null);
      flashMsg("Copied quote + [[cite]]");
    } catch {
      clearFlashMsg();
      setMsg("Clipboard unavailable");
    }
  }

  async function setPin(annotationKey: string, sectionId: string | null) {
    setBusyKey(annotationKey);
    setMsg(null);
    try {
      await getContainer().papers.setAnnotationPin(paper.id, annotationKey, sectionId);
      await reloadPins();
    } catch (error) {
      setMsg(formatError(error));
    } finally {
      setBusyKey(null);
    }
  }

  async function setQuotationType(annotationKey: string, value: string) {
    setBusyKey(annotationKey);
    setMsg(null);
    try {
      const next = value ? (value as QuotationType) : null;
      await getContainer().papers.setAnnotationQuotationType(paper.id, annotationKey, next);
      await reloadPins();
    } catch (error) {
      setMsg(formatError(error));
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <div className="annotations">
      {shownMsg && <div className="muted annotations-head">{shownMsg}</div>}
      {pageAnnotations.length > 0 && (
        <>
          <div className="muted annotations-head">
            Annotations ({pageAnnotations.length}) · read-only, synced from Zotero
          </div>
          <ul className="annotation-list">
            {pageAnnotations.map((a, i) => (
              <li key={a.key ?? `ann-${i}`} className="annotation">
                {a.color && (
                  <span className="annotation-swatch" style={{ background: a.color }} aria-hidden />
                )}
                <div className="annotation-body">
                  {a.key && quotationTypes.get(a.key) && (
                    <span className="annotation-quote-type muted">
                      {QUOTATION_TYPE_LABELS[quotationTypes.get(a.key)!]}
                    </span>
                  )}
                  {a.text && <p className="annotation-text">{a.text}</p>}
                  {a.comment && <Markdown className="annotation-comment">{a.comment}</Markdown>}
                  {a.page && <p className="muted">p.{a.page}</p>}
                  {a.tags && a.tags.length > 0 && (
                    <div className="tag-chips">
                      {a.tags.map((t) => (
                        <Chip key={t}>
                          #{t}
                        </Chip>
                      ))}
                    </div>
                  )}
                  {(a.text || a.comment) && (
                    <div className="annotation-actions">
                      <Button variant="ghost" size="sm" onClick={() => void copyCite(a)}>
                        Copy quote + cite
                      </Button>
                      {a.key && !readOnly && (
                        <>
                          <Select
                            className="annotation-quote-select"
                            aria-label="Quotation type"
                            value={quotationTypes.get(a.key) ?? ""}
                            disabled={busyKey === a.key}
                            onChange={(event) => void setQuotationType(a.key!, event.target.value)}
                          >
                            <option value="">Quotation type</option>
                            {QUOTATION_TYPES.map((type) => (
                              <option key={type} value={type}>
                                {QUOTATION_TYPE_LABELS[type]}
                              </option>
                            ))}
                          </Select>
                          <Select
                            className="annotation-pin-select"
                            aria-label="Pin annotation to report section"
                            value={pins.get(a.key) ?? ""}
                            disabled={busyKey === a.key}
                            onChange={(event) => void setPin(a.key!, event.target.value || null)}
                          >
                            <option value="">Unpinned</option>
                            {sections.map((section) => (
                              <option key={section.id} value={section.id}>
                                {section.title}
                              </option>
                            ))}
                          </Select>
                        </>
                      )}
                    </div>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      {zoteroNotes.length > 0 && (
        <>
          <div className="muted annotations-head">
            Notes from Zotero ({zoteroNotes.length}) · read-only
          </div>
          <ul className="annotation-list">
            {zoteroNotes.map((a, i) => (
              <li key={a.key ?? `note-${i}`} className="annotation">
                <div className="annotation-body">
                  {a.text && <p className="annotation-text">{a.text}</p>}
                  {a.comment && <Markdown className="annotation-comment">{a.comment}</Markdown>}
                  {a.tags && a.tags.length > 0 && (
                    <div className="tag-chips">
                      {a.tags.map((t) => (
                        <Chip key={t}>
                          #{t}
                        </Chip>
                      ))}
                    </div>
                  )}
                  {(a.text || a.comment) && (
                    <div className="annotation-actions">
                      <Button variant="ghost" size="sm" onClick={() => void copyCite(a)}>
                        Copy quote + cite
                      </Button>
                    </div>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
