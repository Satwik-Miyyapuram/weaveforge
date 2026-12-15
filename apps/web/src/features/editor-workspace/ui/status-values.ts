import { readyCore } from "@/lib/rust-core";
import { fileViewFor } from "@/lib/file-views";
import type { Document } from "../application/parts";
import { rawDocumentExtension, type DocumentMetrics } from "./document-host";
import type { SegmentKey } from "./status-bar";

/** The status bar's text for the document in front, or none when no document is open. */
export function statusValues(
  doc: Pick<Document, "kind" | "path" | "body"> | undefined,
  metrics: DocumentMetrics | undefined,
): Partial<Record<SegmentKey, string>> {
  if (!doc) return {};
  const core = readyCore();
  const stats = core.bodyStats(metrics?.text ?? doc.body ?? "");
  // A raw file's body (canvas JSON, base YAML) is not prose: counting its words would count the syntax.
  const raw = rawDocumentExtension(doc) !== undefined;
  return {
    words: raw ? undefined : core.formatWords(stats.words),
    chars: raw ? undefined : `${core.formatCount(stats.chars)} chars`,
    cursor: metrics?.cursor ? core.formatCursor(metrics.cursor) : undefined,
    encoding: "UTF-8",
    language: raw ? (fileViewFor(doc)?.label ?? "Plain text") : "Markdown",
    branch: undefined,
  };
}
