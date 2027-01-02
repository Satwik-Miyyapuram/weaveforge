# WeaveForge ML Research & Paper Workflow Map (Living Roadmap)

> **Interactive Visual Flows:**
> - **Research Flow:** Open [`docs/research-flow.html`](../research-flow.html) in any browser for the interactive workflow aligned with the **`research-gates`** (5 standalone gates + `new-paper.md` interrupt) and **`ml-paper-writing`** (inside-out 7-step drafting + 3-persona critic loop) skills, with clickable WeaveForge `v1.1.0` coverage and `v1.2` product gaps.
> - **Architecture Flow:** Open [`docs/atlas.html`](../atlas.html) (and [`docs/building/architecture-map.md`](./architecture-map.md)) for the auto-generated codebase architecture flow.

This Markdown map mirrors [`docs/research-flow.html`](../research-flow.html) so shipped `v1.1.0` capabilities and remaining `v1.2` gaps stay easy to diff in PRs.

---

## Core Invariants (`research-gates` + `ml-paper-writing`)

1. **Each gate stands alone:** You may enter directly at Gate 1, 2, 3, 4, or 5. An open earlier gate never blocks a later gate; `done elsewhere` is recorded separately from `passed`. "Ready to submit" checks `1 2 3 4 5` separately.
2. **Strict intra-test order:** Always **lock stop rules -> check leaks -> run test -> read result**. Never lower a threshold after seeing scores.
3. **Three deep literature searches:** Search deeply at **Gates 1, 2, and 5**; keep reading small and bounded in between. When a new rival paper appears at any stage, follow `new-paper.md` (audit appendices and prompts, check venue concurrent-work rules and rerun code before dropping a question).
4. **Inside-out paper writing:** Write from evidence outward (**Claims + Figures + Table 1 -> Topic-Sentence Skeleton -> Setup -> Method/Theory -> Results -> Related Work -> Intro, Limits & Abstract LAST**), followed by `paper_check.py` and the 3-persona Critic Loop (`Remaining majors: 0`).
5. **Plain words first, always:** Say every idea in everyday English before adding a specialist term; delete unneeded jargon, lock one name per concept, and never use em dashes.

---

## End-to-End Flow

```mermaid
flowchart TB
    subgraph G1["Gate 1: Question (Standalone · Deep Search #1)"]
      P1["1.1 Failure (1.failure) & Problem Model (1.model)\nPark method ideas in method-parking-lot.md"] --> P2["1.2 Deep Search #1 (1.papers)\nAudit appendices/prompts · eight.md (1.eight)"]
      P2 --> P3["1.3 Lock Stop Rules (1.rules) -> Pilot (1.pilot, 1.simple)\nsimple, best, told, model · Human 1.outside"]
      P3 --> D1{"Gate 1: Question\nReal failure & non-trivial gap?"}
      D1 -.->|"Too small / solved -> pivot"| P1
    end

    subgraph G23["Gate 2: Method & Gate 3: Theory (Standalone · Deep Search #2)"]
      M1["2.1 Check 2.limits (told/best) · Smallest method\nparts.md (2.parts) · assumptions.md (2.assume) · Search #2"] --> D2{"Gate 2: Method\nBeats simple rule & parts earned?"}
      D2 -.->|"No gain / redesign"| M1
      D2 -->|"Pass"| T1["3.1 Theory & Proofs (Optional)\n3.proofs · 3.example · drop 1 assumption · 3.known · 3.checker"]
      T1 --> D3{"Gate 3: Theory\nSound, new, or skip 3?"}
      D2 -.->|"skip 3 (no proofs)"| D3
    end

    D1 -->|"Pass"| M1

    subgraph G45["Gate 4: Test & Gate 5: Evidence (Standalone · Deep Search #3)"]
      W1["4.1 Lock stop rules -> 4.claim & 4.leaks (irrelevant-only probe)\n4.two (small + realistic) · 4.sources · 4.expert"] --> D4{"Gate 4: Test\nLeak-free & measures claim?"}
      D4 -.->|"Leak / shortcut"| W1
      D4 -->|"Leak-free"| E1["5.1 4-Step Experiments: Falsifier -> 5.fair -> Ablations -> 5.limits5\n5.spread (paired 95% CI / IQM) · 5.compute · Search #3 <=14d"]
      E1 --> D5{"Gate 5: Evidence\n5.claims & check 1 2 3 4 5 pass?"}
    end

    D3 -->|"Pass / skip 3"| W1
    D5 -.->|"Falsified / weak ablations -> redesign"| M1

    subgraph WR["Inside-Out Writing (ml-paper-writing Steps 1-7)"]
      S1["Steps 1-2: claims.csv, Figures, Table 1 + Captions\nskeleton.md (20-30 plain topic sentences)"] --> S2["Steps 3-5: Setup -> 3-Layer Theory (notation.md)\nSub-RQ Results (Claim -> Numbers -> Caveat) · MD <-> LaTeX"]
      S2 --> S3["Steps 6-7: 3-Para Related Work -> 4-Para Intro\nLimits & 4-Sentence Abstract <=200w LAST · terms.txt audit"]
      S3 --> S4["Pre-Critic & Venue Rules: Raw logs, .bib, notation.md\npaper_check.py · -0.5p float slack · Blind review & AI disclosure"]
    end

    D5 -->|"Freeze exp 7-9d early"| S1

    subgraph CR["Critic Loop, Submit & Archive"]
      C1["3-Persona Critic Loop: 30s Reader, Expert, Outsider\nICML 1-4 scores · [major] vs [minor] · Settled log"] --> D6{"Submit Gate\nRemaining majors: 0 & 0 LaTeX errs?"}
      D6 -.->|"Fix text / claim"| S2
      D6 -.->|"Missing evidence -> run exp"| E1
      D6 -->|"0 majors"| SB["Outside Human Read, Advisor Bundle, Venue Submit & R&R"]
      SB -.->|"R&R ablations"| E1
      SB --> AR["Publish & Plain-Text Archive (vault, gates.jsonl, trail.md, .bib)"]
    end

    S4 --> C1
```

---

## Gate-by-Gate Coverage (`v1.1.0`) & Product Gaps (`v1.2` Candidates)

### Gate 1: Question (`1.failure`, `1.model`, `1.papers`, `1.eight`, `1.rules`, `1.pilot`, `1.simple`, `1.outside`)
- [x] Plain Markdown/YAML notes (`/notes`, `/wiki`), freeform `/canvas`, and `/plan` milestones for `failure.md`, `problem-model.md`, `eight.md`, and `method-parking-lot.md` (`v1.0.6`)
- [x] Unified federated search (OpenAlex, Semantic Scholar, arXiv), 1-click MV3 Browser Clipper, raw BibTeX paste, and Bulk Metadata & OA PDF Enricher (`v1.1.0`)
- [x] Interactive Citation Snowballing in `/graph` (OpenAlex Cited-by & References), PRISMA screening, Reading Progress (`p. N`), and Priority Queue (`v1.1.0`)
- [x] Native PDFium reader with Ink Writing Margin, Figure/Table/Eq Snips, Cross-Paper Highlights Hub (with paginated Show more), Full-Text PDF Passage Search (`Ctrl+K`), and Lit-Review Extraction Matrix (`v1.1.0`)
- [x] 1-click Shareable Offline HTML Research Bundle for zero-friction outside human review (`1.outside`) (`v1.1.0`)
- [ ] **v1.2 gap:** Guided Gate 1 template separating `failure.md` / `problem-model.md` / `method-parking-lot.md` with solution-leakage check before locking the question
- [ ] **v1.2 gap:** Search-query log (`closer: yes|no`) tracking 2 consecutive dry searches + built-in `read_depth` (`full`/`main`/`partly`) and `overlap` (`exact`/`part`/`near`/`none`) paper fields
- [ ] **v1.2 gap:** Immutable Pre-Registration Lock card + `simple / best / told / model` pilot CSV evaluator (`Pass` / `Too small` / `Unclear`)

### Gate 2: Method (`2.limits`, `2.parts`, `2.assume`, Deep Search #2)
- [x] Freeform `/canvas` (Excalidraw + pen ink) & KaTeX `/notes` for method architecture, `parts.md`, and `assumptions.md` (`v1.0.6`)
- [x] Federated search, Citation Snowballing, and Lit-Review Extraction Matrix for Deep Search #2 on method words (`v1.1.0`)
- [ ] **v1.2 gap:** Method Parts -> Ablation matrix linking each row of `parts.md` directly to an experiment run, plus `shown` / `from a study` / `guess` assumption badges

### Gate 3: Theory (`3.proofs`, `3.example`, `3.known`, `3.checker` or `skip 3`)
- [x] KaTeX notes, dual Markdown/LaTeX editing, and handwritten pen derivations on `/canvas` & PDF Writing Margin (`v1.1.0`)
- [x] Git repo browser linking toy-example verification scripts (`3.example`) beside proof notes (`v1.0.6`)
- [x] Supervisor View & Offline HTML bundle for external human proof verification (`3.checker`) (`v1.1.0`)
- [ ] **v1.2 gap:** Proof Dependency & Assumption-Removal checklist card with explicit `passed` / `skipped` / `done elsewhere` status and human `3.checker` sign-off

### Gate 4: Test World (`4.claim`, `4.leaks`, `4.two`, `4.sources`, `4.expert`)
- [x] `/experiments` tracks leak-probe baseline runs tied to exact Git commits; `/logbook` records dataset choices and expert feedback (`v1.0.6`)
- [ ] **v1.2 gap:** Dataset/Benchmark Source & Licence Registry (`from a study` vs `our choice`) with SHA-256 freeze check that flags modified test files
- [ ] **v1.2 gap:** Irrelevant-Parts Leak Probe (`4.leaks`) template in `/experiments`

### Gate 5: Experiments & Evidence (`5.fair`, `5.limits5`, `5.spread`, `5.claims`, `5.compute`, `5.search`)
- [x] Git branch/commit browser -> Track as Experiment, live uPlot curves (EMA smoothing), Python SDK + offline relay inbox (`v1.0.6`)
- [x] Compare Table with Copy/Download LaTeX `booktabs` (`\textbf{}` auto-bold best) + CSV inside `⋯`, and HiDPI Light/Dark Chart PNG export (`v1.1.0`)
- [x] Submission & Deadline Countdown badges on Plan & Home to enforce the 7-9 day experiment freeze (`v1.1.0`)
- [x] Automated OpenAlex Paper Watchlist + federated search for the <=14-day pre-submission search (`5.search`) (`v1.1.0`)
- [ ] **v1.2 gap:** Multi-seed paired-difference 95% CI & IQM statistics calculator (`5.spread`) and total compute tracker including failed runs (`5.compute`)
- [ ] **v1.2 gap:** Vector SVG/PDF chart export alongside PNG

### Inside-Out Writing (`ml-paper-writing` Steps 1-7 & Pre-Critic Audit)
- [x] `/workspace` native split panes (PDF Reader + Report/Note side-by-side) and `/report` hierarchical outline with word-count targets & pinned artifacts (`v1.0.6`)
- [x] Instant **Markdown | LaTeX** toggle per section in `/report` (CodeMirror 6 sTeX syntax, live `\cite{` autocomplete, KaTeX preview, 1-click Markdown -> LaTeX) (`v1.1.0`)
- [x] Inline CSV/TSV paste -> instant Markdown or LaTeX `booktabs` table with 1-step Undo (`v1.1.0`)
- [x] Venue LaTeX Templates (NeurIPS, ICML, ICLR, IEEE, ACM, Thesis), Overleaf live editor & Git sync, used-only `.bib` with 1-click cite-key deduplication, and Pre-Submission Readiness Check modal (`v1.1.0`)
- [ ] **v1.2 gap:** First-class **Skeleton View** (`skeleton.md` topic-sentence outline mode) and `claims.csv` evidence-link panel in `/report`
- [ ] **v1.2 gap:** Built-in Plain-Words & Synonym-Drift linter (`terms.txt` <3 frequency check, first-use-before-definition, `notation.md` overload check, em-dash & blind-review 'our earlier work' scan, unresolved `[NUMBER]/[CHECK]/[CITE]` markers)
- [ ] **v1.2 gap:** Offline Tectonic / TeX Live compile preview for exact `-0.5p` float-slack verification

### Critic Loop, Submission, Standing Interrupts & Always-On Rails
- [x] Local loopback MCP server (34 tools) + `/ai-review` human approval queue, CRDT co-editing (`/collab`), Supervisor View comments, and Offline HTML Research Bundle (`v1.1.0`)
- [x] Local-first plain Markdown/YAML vault, full user data export ZIP, hybrid BM25 + ONNX semantic + full-text PDF passage search (`Ctrl+K`), and `/logbook` (`v1.1.0`)
- [ ] **v1.2 gap:** **Critic Round Tracker** in `/report` (`[major]` vs `[minor]`, 3-persona checklist, ICML 1-4 scores, settled-issues log, `Remaining majors` counter)
- [ ] **v1.2 gap:** 1-click **Rival Audit** modal (`new-paper.md`: `exact`/`part`/`near`/`none`, `read_depth`, concurrent-work cutoff check, rerun verdict)
- [ ] **v1.2 gap:** Native viewer for `research/gates.jsonl` and `paper/` files (`claims.csv`, `skeleton.md`, `notation.md`, `terms.txt`, `trail.md`) + 1-click `CITATION.cff` / Zenodo archival exporter
