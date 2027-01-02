/**
 * Pure metadata extraction helpers for the WeaveForge Browser Clipper.
 * Runs in both the extension popup and Node unit tests.
 */

const ARXIV_RE = /arxiv\.org\/(?:abs|pdf|html)\/(\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+\/\d{7})/i;
const DOI_RE = /\b(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)\b/;

const SCHOLARLY_DOMAINS = [
  "semanticscholar.org",
  "openalex.org",
  "pubmed.ncbi.nlm.nih.gov",
  "openreview.net",
  "aclanthology.org",
  "ieee.org",
  "acm.org",
];

function extractValidDoi(raw) {
  const cleaned = String(raw || "")
    .trim()
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "")
    .replace(/^doi:\s*/i, "")
    .trim();
  const match = DOI_RE.exec(cleaned);
  return match ? match[1].replace(/[.,;)\]]+$/, "") : "";
}

function isScholarlyHost(url) {
  if (!url) return false;
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host.startsWith("scholar.google.")) return true;
    return SCHOLARLY_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));
  } catch {
    return false;
  }
}

function parseArxivYear(arxivId) {
  const modern = /^(\d{2})(\d{2})\.\d{4,5}(?:v\d+)?$/i.exec(arxivId);
  if (modern) {
    const yy = Number(modern[1]);
    const mm = Number(modern[2]);
    if (mm >= 1 && mm <= 12) return 2000 + yy;
    return null;
  }
  const legacy = /^[a-z-]+\/(\d{2})(\d{2})\d{3}$/i.exec(arxivId);
  if (legacy) {
    const yy = Number(legacy[1]);
    const mm = Number(legacy[2]);
    if (mm >= 1 && mm <= 12) return yy >= 91 ? 1900 + yy : 2000 + yy;
  }
  return null;
}

/** Parses structured paper & note metadata from a page snapshot. */
export function extractClipMetadata(snapshot) {
  const url = String(snapshot?.url || "").trim();
  const title = String(snapshot?.citationTitle || snapshot?.title || "").trim();
  const authors = Array.isArray(snapshot?.citationAuthors)
    ? snapshot.citationAuthors.map((a) => String(a).trim()).filter(Boolean)
    : [];

  const arxivMatch = ARXIV_RE.exec(url);
  let doi = extractValidDoi(snapshot?.citationDoi);
  if (!doi) {
    if (arxivMatch) {
      doi = `10.48550/arXiv.${arxivMatch[1].replace(/v\d+$/i, "")}`;
    } else {
      const doiMatch = DOI_RE.exec(url) || DOI_RE.exec(String(snapshot?.textSample || ""));
      if (doiMatch) doi = doiMatch[1].replace(/[.,;)\]]+$/, "");
    }
  }

  let year = null;
  const rawDate = String(snapshot?.citationDate || "").trim();
  const dateYearMatch = /\b(19|20)\d{2}\b/.exec(rawDate);
  if (dateYearMatch) {
    const parsed = Number(dateYearMatch[0]);
    if (parsed >= 1900 && parsed <= 2100) year = parsed;
  } else if (arxivMatch) {
    year = parseArxivYear(arxivMatch[1]);
  } else {
    const urlYearMatch = /\b(19|20)\d{2}\b/.exec(url);
    if (urlYearMatch) {
      const parsed = Number(urlYearMatch[0]);
      if (parsed >= 1900 && parsed <= 2100) year = parsed;
    }
  }

  const isScholarly = Boolean(
    doi || arxivMatch || authors.length > 0 || isScholarlyHost(url),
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

/** Returns true only for plain HTTP URLs targeting loopback (127.0.0.1 or localhost). */
export function isLoopbackApiUrl(value) {
  try {
    const url = new URL(String(value || ""));
    return (
      url.protocol === "http:" &&
      (url.hostname === "127.0.0.1" || url.hostname === "localhost") &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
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
