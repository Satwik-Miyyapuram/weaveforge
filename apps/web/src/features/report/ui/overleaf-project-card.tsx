"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { IconButton } from "@/components/button";
import { EntityCard } from "@/components/entity-card";
import { PinIcon } from "@/components/view-icons";
import { registerSessionReset } from "@/lib/cache/parts";
import { readStored, writeStored } from "@/lib/safe-storage";
import { fetchWorkshopPdf, type WorkshopPdfDeps } from "@/features/overleaf/infrastructure/workshop-pdf-client";
import {
  loadOverleafThumb,
  readOverleafThumb,
  saveOverleafThumb,
  serialQueue,
  type OverleafThumbDeps,
  type ThumbStore,
} from "../lib/parts";
import type { OverleafProjectRow } from "../lib/parts";

type AuthHeaders = WorkshopPdfDeps["authHeaders"];
type Thumb = { kind: "loading" } | { kind: "image"; url: string } | { kind: "none" };

const store: ThumbStore = { get: (key) => readStored(key), set: (key, value) => writeStored(key, value) };
/** One compile at a time across every card on the page. */
const queue = serialQueue();

async function renderFirstPage(pdf: Blob): Promise<string> {
  const { renderPdfPage, toWebpBlob } = await import("@/features/ink/application/parts-3");
  const canvas = await renderPdfPage(await pdf.arrayBuffer(), 1, 360);
  let blob: Blob;
  try {
    ({ blob } = await toWebpBlob(canvas));
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

// Lives as long as the app: a project Overleaf could not compile is not asked again on every visit.
const failedThumbs = new Set<string>();
let failedThumbsResetRegistered = false;

function thumbDeps(authHeaders: AuthHeaders): OverleafThumbDeps {
  if (!failedThumbsResetRegistered) {
    failedThumbsResetRegistered = true;
    registerSessionReset(() => failedThumbs.clear());
  }
  return {
    store,
    failed: failedThumbs,
    fetchPdf: async (sessionId, projectId) => {
      let pdf: Blob | null = null;
      const result = await fetchWorkshopPdf(
        { fetch: (url, init) => fetch(url, init), authHeaders, createObjectUrl: (blob) => { pdf = blob; return ""; } },
        sessionId,
        projectId,
        null,
      );
      return result.ok ? pdf : null;
    },
    render: renderFirstPage,
  };
}

/** Called by the PDF tab with the PDF it just showed, so the card shows the latest page. */
export function rememberOverleafThumb(projectId: string, pdf: Blob): void {
  void renderFirstPage(pdf).then((url) => saveOverleafThumb(store, projectId, url), () => undefined);
}

/** A first-page preview is kept for this project. */
export function hasOverleafThumb(projectId: string): boolean {
  return Boolean(readOverleafThumb(store, projectId));
}

/** True once the element has come near the screen; stays true. */
function useSeen(ref: RefObject<HTMLElement | null>): boolean {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || seen) return;
    if (typeof IntersectionObserver === "undefined") {
      setSeen(true);
      return;
    }
    const io = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setSeen(true);
        io.disconnect();
      }
    }, { rootMargin: "200px" });
    io.observe(el);
    return () => io.disconnect();
  }, [ref, seen]);
  return seen;
}

function useOverleafThumb(projectId: string, sessionId: string | null, authHeaders: AuthHeaders, seen: boolean): Thumb {
  const [thumb, setThumb] = useState<Thumb>(() => {
    const kept = readOverleafThumb(store, projectId);
    return kept ? { kind: "image", url: kept } : { kind: sessionId ? "loading" : "none" };
  });
  useEffect(() => {
    if (!seen) return;
    let cancelled = false;
    // A card gone before its turn skips the compile.
    void queue(() => (cancelled ? Promise.resolve(null) : loadOverleafThumb(thumbDeps(authHeaders), sessionId, projectId))).then(
      (url) => { if (!cancelled) setThumb(url ? { kind: "image", url } : { kind: "none" }); },
    );
    return () => { cancelled = true; };
  }, [seen, projectId, sessionId, authHeaders]);
  return thumb;
}

/** An Overleaf project as a tile: the first page of its PDF, if any, then its name. */
export function OverleafProjectCard({
  row,
  meta,
  sessionId,
  authHeaders,
  onOpen,
  pinned,
  onTogglePin,
}: {
  row: OverleafProjectRow;
  meta: string;
  sessionId: string | null;
  authHeaders: AuthHeaders;
  onOpen: () => void;
  pinned: boolean;
  onTogglePin: () => void;
}) {
  const pageRef = useRef<HTMLDivElement>(null);
  const seen = useSeen(pageRef);
  const thumb = useOverleafThumb(row.id, sessionId, authHeaders, seen);
  // Pulses only once asked for: an unseen card waits still, so a long list does not animate off screen.
  const pulsing = thumb.kind === "loading" && seen;
  return (
    <EntityCard
      as="div"
      className={pinned ? "overleaf-card is-pinned" : "overleaf-card"}
      onActivate={onOpen}
      actions={
        <IconButton
          size="sm"
          aria-pressed={pinned}
          label={`${pinned ? "Unpin" : "Pin"} ${row.name}`}
          tip={pinned ? "Unpin from the top" : "Pin to the top"}
          onClick={(e) => { e.stopPropagation(); onTogglePin(); }}
        >
          <PinIcon className={pinned ? "overleaf-pin is-pinned" : "overleaf-pin"} />
        </IconButton>
      }
      title={
        <>
          {row.report && <span className="overleaf-star" title="Linked to this WeaveForge project">★ </span>}
          {row.name}
        </>
      }
      meta={meta}
    >
      {/* No PDF: a title-only tile; the empty page stays (zero height) so a later sign-in still loads one. */}
      <div ref={pageRef} className={thumb.kind === "none" ? "overleaf-card__page is-none" : "overleaf-card__page"} aria-hidden>
        {thumb.kind === "image" ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={thumb.url} alt="" />
        ) : thumb.kind === "loading" ? (
          <span className={pulsing ? "overleaf-card__empty is-loading" : "overleaf-card__empty"} />
        ) : null}
      </div>
    </EntityCard>
  );
}
