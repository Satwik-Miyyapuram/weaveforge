# WeaveForge Researcher Workflow Map (Living Roadmap)

This document maps the **complete end-to-end researcher lifecycle** (from Day 1 project setup to camera-ready submission, rebuttal, and archival) against what WeaveForge already implements and what remains to be built. Update checkboxes (`[x]` / `[ ]`) and add gaps here as features ship so we never have to re-map the workspace from scratch.

---

## End-to-End Flow

```mermaid
flowchart LR
    S0["0. Setup & Import"] --> S1["1. Discover & Capture"]
    S1 --> S2["2. Triage & Screen"]
    S2 --> S3["3. Deep Read & Ink"]
    S3 --> S4["4. Synthesize & Graph"]
    S4 --> S5["5. Plan & Run Experiments"]
    S5 --> S6["6. Draft & Cite"]
    S6 --> S7["7. Review & Collaborate"]
    S7 --> S8["8. Submit, Rebut & Archive"]
    S8 -.->|"Follow-up / R&R"| S1
```

---

## Stage-by-Stage Capability & Gap Checklist

### Stage 0 — Project Setup, Migration & Integrations
- [x] Interactive first-run onboarding (`OnboardingWizard`), local folders, multi-project switcher (`v1.0.6`)
- [x] Zotero cloud + local Zotero 7 loopback sync, BibTeX import, OneNote import (`v1.0.6`)
- [x] GitHub/GitLab repo links, Overleaf sign-in/Git sync, local MCP server (34 tools) (`v1.0.6`)
- [x] Cross-platform installers: Windows (`x64`/`arm64`), macOS (`arm64`), Linux (`x64`), Android, iOS (`v1.0.6`)
- [x] **Bulk metadata & open-access PDF enrichment** — batch-enrich papers missing venue, year, abstract, DOI, or OA PDF link via OpenAlex/Crossref (`v1.1.0`)

### Stage 1 — Literature Discovery & Capture
- [x] Unified search (OpenAlex, Semantic Scholar, arXiv), paste DOI/arXiv/URL, drag-and-drop PDF (`v1.0.6`)
- [x] **Paste raw BibTeX directly in Add Paper** (e.g. from Google Scholar "Cite → BibTeX") (`v1.1.0`)
- [x] 1-click MV3 Browser Clipper (`apps/browser-clipper/`) for arXiv/DOI/PubMed/IEEE/ACM/OpenReview + web notes (`v1.1.0` branch)
- [x] Interactive Citation Snowballing in Graph (OpenAlex Cited-by & References + 1-click Add & link) (`v1.1.0` branch)
- [x] Automated Paper Watchlist / Saved Literature Alerts (OpenAlex) (`v1.1.0` branch)

### Stage 2 — Triage, Screening & Systematic Review
- [x] Nested reading lists, drag reorder, dual-reviewer PRISMA screening + LaTeX screening figure (`v1.0.6`)
- [x] Custom project paper fields, inline Table view, AI review fill proposals (`v1.0.6`)
- [x] Lit-Review Matrix export: Authors & Venue columns + Copy LaTeX (`booktabs`), Markdown, Copy/Download CSV (`v1.1.0` branch)
- [x] **Scoped Reading-List & Filtered Papers `.bib` / `.ris` export** (`v1.1.0`)
- [x] **Reading Progress (`p. N / M`) on Paper Cards + Priority Queue (`High / Normal / Low`)** (`v1.1.0`)

### Stage 3 — Deep Reading, Annotation & Handwriting
- [x] Native PDFium reader, highlights/underlines/comments, quotation types, pin to report sections (`v1.0.6`)
- [x] Pen & highlighter ink, expandable Writing Margin, dark PDF mode, clickable citation popovers, `get_ink_notes` MCP vision/OCR (`v1.0.6`)
- [x] PDF Figure, Table & Equation Snip → cropped PNG + editable caption + clickable page backlink (`v1.1.0` branch)
- [x] **Reading-to-Writing Split Mode** — open any Report section beside the PDF with live editing + 1-click **Insert into section** from highlights & figure snips (`v1.1.0`)
- [x] **Cross-Paper Highlights & Snips Hub** — filterable view of all highlights across the project by tag/color/quotation-type/paper with 1-click copy quote+cite & jump to page (`v1.1.0`)

### Stage 4 — Knowledge Synthesis, Notes & Search
- [x] Markdown notes (`[[wikilinks]]`, `#tags`, KaTeX, callouts, live visual editor), Wiki concept pages (`v1.0.6`)
- [x] Knowledge Graph (papers, notes, tags, reports, runs, local neighborhood, auto-link citations) (`v1.0.6`)
- [x] Freeform Canvas (with Excalidraw import/export + ink) and Daily/Project Logbook (`v1.0.6`)
- [x] Hybrid BM25 + local ONNX semantic search (`Ctrl+K`) (`v1.0.6`)
- [x] Full-Text PDF Passage Search in `Ctrl+K` → jump straight to `/reader?paper=<id>&page=<index>` (`v1.1.0` branch)

### Stage 5 — Planning, Code & Experiments
- [x] Milestones/Plan timeline, Git branch & commit browser with 1-click Track as experiment (`v1.0.6`)
- [x] Experiments (Cards + Compare table, uPlot curves, EMA smoothing, Python SDK + offline relay inbox) (`v1.0.6`)
- [x] Experiment Runs LaTeX (`booktabs` + `\textbf{}` best metric), CSV export in `⋯`, and Chart PNG export (`v1.1.0` branch)
- [x] **Submission / Deadline Countdown** — prominent countdown badges for upcoming conference/thesis deadlines on Plan & Home (`v1.1.0`)

### Stage 6 — Writing, Citations & LaTeX / Overleaf
- [x] Hierarchical Report outline with status & word-count targets, SectionNote editor (`@` & `[[` autocomplete) (`v1.0.6`)
- [x] Markdown→LaTeX converter, Overleaf live editor & Git sync, Overleaf ZIP export, bibliography linter (`v1.0.6`)
- [x] Report Used-Only `.bib` & Formatted Reference List (IEEE / APA) in `⋯` (`v1.1.0` branch)
- [x] **Venue LaTeX Templates** (NeurIPS, ICML, ICLR, IEEE, ACM, Thesis) in Overleaf/LaTeX export (`v1.1.0`)
- [x] **1-Click Cite-Key Normalization** (`kingma2014a`, `kingma2014b` deduplication before BibTeX export) (`v1.1.0`)
- [x] **Paste CSV/TSV → Instant Markdown or LaTeX `booktabs` Table** (`v1.1.0`)
- [x] **Pre-Submission Readiness Check** — 1-click audit on `/report` for empty sections, broken `[[links]]`, cited papers missing year/venue/DOI, and word-count budget (`v1.1.0`)

### Stage 7 — Review, Supervision & Collaboration
- [x] Project/item sharing, Supervisor view & comments, collaborative CRDT editing, AI Review queue (`/ai-review`) (`v1.0.6`)
- [x] **1-Click Shareable Read-Only Research Bundle (Offline HTML)** — self-contained HTML with TOC, rendered sections, IEEE references, collapsible BibTeX, and experiment table (`v1.1.0`)

### Stage 8 — Peer Review, Rebuttal & Archival
- [x] Local-first plain Markdown/YAML workspace folder, full user data export (`v1.0.6`)
- [x] **Reviewer / Rebuttal Response Tracker** — track reviewer/supervisor comments (`R1.1`, `R1.2`, …), link to addressing Report section or Experiment, and export formatted Response to Reviewers (Markdown/LaTeX) (`v1.1.0`)
