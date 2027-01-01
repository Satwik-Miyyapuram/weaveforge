/**
 * Pure metadata extraction helpers for the WeaveForge Browser Clipper.
 * Runs in both the extension popup and Node unit tests.
 */

const ARXIV_RE = /arxiv\.org\/(?:abs|pdf|html)\/(\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+\/\d{7})/i;
const DOI_RE = /\b(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)\b/;

/** Parses structured paper & note metadata from a page snapshot. */
export function extractClipMetadata(snapshot) {
  const url = String(snapshot?.url || "").trim();
  const title = String(snapshot?.citationTitle || snapshot?.title || "").trim();
  const authors = Array.isArray(snapshot?.citationAuthors)
    ? snapshot.citationAuthors.map((a) => String(a).trim()).filter(Boolean)
    : [];

  let doi = String(snapshot?.citationDoi || "").trim();
  if (!doi) {
    const arxivMatch = ARXIV_RE.exec(url);
    if (arxivMatch) {
      doi = `10.48550/arXiv.${arxivMatch[1].replace(/v\d+$/i, "")}`;
    } else {
      const doiMatch = DOI_RE.exec(url) || DOI_RE.exec(String(snapshot?.textSample || ""));
      if (doiMatch) doi = doiMatch[1].replace(/[.,;)\]]+$/, "");
    }
  }

  let year = null;
  const rawDate = String(snapshot?.citationDate || "").trim();
  const yearMatch = /\b(19|20)\d{2}\b/.exec(rawDate) || /\b(19|20)\d{2}\b/.exec(url);
  if (yearMatch) {
    const parsed = Number(yearMatch[0]);
    if (parsed >= 1900 && parsed <= 2100) year = parsed;
  }

  const isScholarly = Boolean(
    doi ||
      ARXIV_RE.test(url) ||
      authors.length > 0 ||
      /semanticscholar\.org|openalex\.org|scholar\.google\.|pubmed\.ncbi|openreview\.net|aclanthology\.org|ieee\.org/i.test(
        url,
      ),
  );

  const selection = String(snapshot?.selection || "").trim();
  const excerpt = selection || String(snapshot?.textSample || "").trim().slice(0, 1500);
  const noteBody = [
    url ? `Source: ${url}` : "",
    excerpt ? `\n${excerpt}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  return {
    isScholarly,
    paper: { title, authors, year, doi, url },
    note: { title: title || url, body: noteBody },
  };
}

/** Parses project names returned by WeaveForge's `list_projects` MCP tool. */
export function parseProjectNames(mcpText) {
  const lines = String(mcpText || "").split(/\r?\n/);
  const names = [];
  for (const line of lines) {
    if (!line.includes(" | ")) continue;
    const name = line.split(" | ")[0].trim();
    if (name && !name.startsWith("[") && !name.startsWith("<<") && !names.includes(name)) {
      names.push(name);
    }
  }
  return names;
}
