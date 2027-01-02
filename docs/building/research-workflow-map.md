# WeaveForge Researcher Workflow Map (Living Roadmap)

> **Interactive Visual Flow:** Open [`docs/research-flow.html`](../research-flow.html) in any browser for the full interactive scientific research lifecycle diagram (nonlinear phases, 3 decision gates, 6 feedback/failure/rebuttal loops, continuous rails, and clickable stage-by-stage WeaveForge coverage & gaps).

This Markdown checklist mirrors the visual flow in [`docs/research-flow.html`](../research-flow.html) so gaps and shipped checkboxes stay easy to diff in PRs.

---

## Non-Linear Scientific Research Flow

```mermaid
flowchart TB
    subgraph P1["1. Problem & Scope"]
      S0["Seed & Project Setup"] --> Q["Research Question & Falsifiable Hypothesis"]
    end

    subgraph P2["2. Literature & Synthesis Loop"]
      D["Discover, Clip & Bulk-Enrich"] --> T["Snowball, Screen & Prioritize"]
      T --> R["3-Pass Deep Read, Ink & Snip"]
      R --> SY["Synthesize: Matrix & Graph"]
      R -.->|"Cited-by / refs"| D
      SY --> G1{"Gate 1: Novelty\nIs the gap real?"}
    end

    Q --> D
    G1 -.->|"Already solved -> pivot"| Q

    subgraph P3["3. Method & Experiments Loop"]
      M["Method, Theory & Plan"] --> E["Code, Track & Run"]
      E --> A["Compare, Ablate & Export"]
      A --> G2{"Gate 2: Evidence\nHolds & reproducible?"}
    end

    G1 -->|"Real gap"| M
    G2 -.->|"Weak ablations -> redesign"| M
    G2 -.->|"Surprising anomaly -> check lit"| SY

    subgraph P4["4. Writing, Review & Archival"]
      W["Outline & Side-by-Side Write"] --> L["Dual Markdown <-> LaTeX & Overleaf"]
      L --> G3{"Gate 3: Readiness\nCites, DOIs & budget clean?"}
      G3 -.->|"Fix cites/metadata"| L
      G3 -->|"Ready"| RV["Advisor Review, Submit & Rebut"]
      RV --> AR["Publish & Local-First Archive"]
    end

    G2 -->|"Solid results"| W
    RV -.->|"R&R / new ablations"| E
    AR -.->|"Seeds next paper"| S0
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
- [x] Side-by-side PDF + Report/Note editing natively in **Workspace** (`v1.0.6`)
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
- [x] **Dual Markdown & LaTeX editing in Report sections** — instant **Markdown | LaTeX** toggle with sTeX syntax highlighting, `\cite{` autocomplete, 1-click Markdown → LaTeX conversion, and inline CSV → `booktabs` paste (`v1.1.0`)
- [x] **Venue LaTeX Templates** (NeurIPS, ICML, ICLR, IEEE, ACM, Thesis) in Overleaf/LaTeX export (`v1.1.0`)
- [x] **1-Click Cite-Key Normalization** (`kingma2014a`, `kingma2014b` deduplication before BibTeX export) (`v1.1.0`)
- [x] **Paste CSV/TSV → Instant Markdown or LaTeX `booktabs` Table** (`v1.1.0`)
- [x] **Pre-Submission Readiness Check** — 1-click audit on `/report` for empty sections, broken `[[links]]`, cited papers missing year/venue/DOI, and word-count budget (`v1.1.0`)

### Stage 7 — Review, Supervision & Collaboration
- [x] Project/item sharing, Supervisor view & comments, collaborative CRDT editing, AI Review queue (`/ai-review`) (`v1.0.6`)
- [x] **1-Click Shareable Read-Only Research Bundle (Offline HTML)** — self-contained HTML with TOC, rendered sections, IEEE references, collapsible BibTeX, and experiment table (`v1.1.0`)

### Stage 8 — Archival
- [x] Local-first plain Markdown/YAML workspace folder, full user data export (`v1.0.6`)
