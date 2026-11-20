"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { ReaderAnnotation } from "@weaveforge/core";
import { getContainer } from "@/bootstrap";
import { logToApp } from "@/lib/error-report/app-log";
import { describeRejection } from "@/lib/format-error";
import { readyCore } from "@/lib/rust-core";
import type { AnnotationBacklinkHit } from "@weaveforge/wasm";
import type { ReportSectionOption } from "../annotation-sidebar";

/** How long to wait before each new try at a failed load (I24). */
export const CONTEXT_RETRY_MS = [1_000, 4_000, 15_000] as const;

/** One row of the pin table: which annotation is pinned to which section. */
export interface AnnotationPin {
  annotationKey: string;
  reportSectionId: string;
  paperId: string;
}

export interface AnnotationContext {
  reportSections: ReportSectionOption[];
  /** Section per annotation key, for the sidebar's pin control. */
  pinsByKey: Map<string, string | null>;
  /**
   * Record a pin locally after it has been written.
   *
   * Both the map the sidebar reads and the list the backlinks are derived from
   * have to move together; a caller that updated one of them left the other
   * disagreeing until the next load.
   */
  applyPin: (annotationKey: string, sectionId: string | null, paperId: string) => void;
  backlinkHits: AnnotationBacklinkHit[];
}

/**
 * Everything around an annotation that lives outside the PDF: the report
 * sections it can be pinned to, the pins themselves, and the notes and sections
 * that already quote it.
 *
 * Lifted out of the reader because none of it touches rendering — it is loaded
 * once per paper, derived when the annotation list changes, and read only by
 * the sidebar. The pin map is returned with its setter so a pin can be applied
 * optimistically by the caller that writes it.
 */
export function useAnnotationContext(
  paperId: string | undefined,
  annotations: readonly ReaderAnnotation[],
): AnnotationContext {
  const [reportSections, setReportSections] = useState<ReportSectionOption[]>([]);
  const [pinsList, setPinsList] = useState<AnnotationPin[]>([]);
  const [vaultBacklinkPages, setVaultBacklinkPages] = useState<
    { id: string; title: string; body: string }[]
  >([]);
  // Derived from the one pin list, so the map and the backlinks cannot disagree.
  const pinsByKey = useMemo(
    () => new Map<string, string | null>(pinsList.map((p) => [p.annotationKey, p.reportSectionId])),
    [pinsList],
  );
  const backlinkHits = useMemo(
    () =>
      paperId
        ? readyCore().findAnnotationBacklinks({
            annotations,
            pins: pinsList,
            sections: reportSections,
            vaultPages: vaultBacklinkPages,
          })
        : [],
    [paperId, annotations, pinsList, reportSections, vaultBacklinkPages],
  );

  useEffect(() => {
    if (!paperId) {
      setReportSections([]);
      setPinsList([]);
      setVaultBacklinkPages([]);
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Each part loads on its own (I24): pins that fail to load no longer take
    // the sections and the note backlinks down with them, and a failed load is
    // tried again rather than leaving the sidebar empty until the paper reopens.
    const load = async (attempt: number) => {
      // Called inside `then`, so a container that is not ready yet is a
      // failed part like any other, not a throw past allSettled.
      const ready = Promise.resolve();
      const [sections, pins, vaultPages] = await Promise.allSettled([
        ready.then(() => getContainer().papers.listReportSections()),
        ready.then(() => getContainer().papers.listAnnotationPinsForPaper(paperId)),
        ready.then(() => getContainer().vault.listPages()),
      ]);
      if (cancelled) return;
      if (sections.status === "fulfilled")
        setReportSections(sections.value.map((s) => ({ id: s.id, title: s.title || "Untitled section" })));
      else if (attempt === 0) setReportSections([]);
      if (pins.status === "fulfilled")
        setPinsList(
          pins.value.map((p) => ({
            annotationKey: p.annotationKey,
            reportSectionId: p.reportSectionId,
            paperId: p.paperId,
          })),
        );
      else if (attempt === 0) setPinsList([]);
      if (vaultPages.status === "fulfilled")
        setVaultBacklinkPages(
          vaultPages.value.map((p) => ({ id: p.id, title: p.title || "Untitled note", body: p.body ?? "" })),
        );
      else if (attempt === 0) setVaultBacklinkPages([]);
      const failed = [sections, pins, vaultPages].find((r) => r.status === "rejected");
      if (!failed) return;
      const err = failed.reason;
      logToApp({
        level: "warn",
        source: "reader",
        message: `Could not load annotation pins, report sections or note backlinks (try ${attempt + 1})`,
        detail: err instanceof Error ? (err.stack ?? err.message) : describeRejection(err),
      });
      const wait = CONTEXT_RETRY_MS[attempt];
      if (wait !== undefined) timer = setTimeout(() => void load(attempt + 1), wait);
    };
    void load(0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [paperId]);

  const applyPin = useCallback(
    (annotationKey: string, sectionId: string | null, forPaper: string) => {
      setPinsList((prev) => {
        const without = prev.filter((pin) => pin.annotationKey !== annotationKey);
        if (!sectionId) return without;
        return [...without, { annotationKey, reportSectionId: sectionId, paperId: forPaper }];
      });
    },
    [],
  );

  return { reportSections, pinsByKey, applyPin, backlinkHits };
}
