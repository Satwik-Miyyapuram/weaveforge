---
covers:
  - apps/web/src/components/filter-row.tsx
  - apps/web/src/features/papers
  - crates/wf-core/src/papers
checked: 2027-01-02
---
# Papers

A paper is a reference you keep in your project: its title, authors, DOI or arXiv
id, and your notes on it. You add one by pasting a reference, and WeaveForge works
out what the reference points to, so you do not have to type the metadata.

## How to

### Paper watchlist, highlights hub, metadata enrichment, and raw BibTeX paste

1. Open **More actions** (⋯) on the Papers screen and choose **Paper watchlist** to save topic or author alerts from OpenAlex, **All highlights** to search PDF highlights across every paper with 1-click **Copy quote + cite**, or **Enrich missing metadata** to fill missing venues, years, DOIs, and open-access PDFs.
2. In **Add paper**, you can also paste a raw `@article{...}` / `@inproceedings{...}` BibTeX block directly (e.g. from Google Scholar) without creating a `.bib` file.
3. On any paper card, open its ⋯ menu and click **Mark high priority** to pin priority papers; cards also display the last-read page (`p. N`).

### Search and discover papers (OpenAlex, Semantic Scholar, arXiv)

1. In the Papers list, click **Add paper** (from the split `+▾` create menu, or the `+` FAB on mobile).
   You can also press `Ctrl+Shift+L` (`⌘⇧L`) anywhere to open Literature search directly in the command palette, or press `Ctrl+K` (`⌘K`) and press `Tab` (or `Alt+1`/`2`/`3`) to switch between **Search**, **Literature**, and **Commands**.
2. Type a paper title, topic, or author in the unified search box. WeaveForge queries
   **OpenAlex**, **Semantic Scholar**, and **arXiv** in parallel, deduplicates results,
   and marks papers already in your library with an **In library** link.
3. Filter by **Year**, toggle **Has open-access PDF**, or sort by **Relevance**,
   **Most cited**, or **Newest**.
4. Expand **Abstract** (or **TL;DR & abstract**), explore **Cited by** or **References** directly on any
   result before adding it, then click **Add** (saves metadata and downloads open-access
   PDFs in the background) or **Add & Read** (opens straight in the PDF Reader).
5. For paywalled papers without an open-access PDF, use **Open publisher page** or
   **Drop PDF** to attach a local file directly.

### Add a paper by pasting its reference

1. Click **Add paper** and paste any DOI (`10.1145/3592979` or a `doi.org` link),
   arXiv ID (`2305.12345`, `arXiv:2305.12345`, or `arxiv.org/abs|pdf|html/…`), or article URL.
   WeaveForge auto-detects the identifier kind and shows what it recognized.
2. **Status** sets where you are with the paper (defaults to **To read**). You can optionally
   override the fetched title.
3. Click **Add paper** (or **Add manually by title** if you typed a plain title without selecting a search hit).
4. If the reference names both an arXiv paper and a DOI, the arXiv id wins, and versioned
   arXiv links (`v2`) normalize to the same paper.

### Add a paper from a PDF or a BibTeX file

1. In the **Add paper** dialog, open the **PDF files** tab, click **Choose PDFs…** and
   pick one or more PDFs. The DOI or title on the first page finds the paper.
2. Or open the **BibTeX** tab, click **Choose .bib file…** and pick a `.bib` or `.bibtex` file.
   Entries with the same DOI or citation key as a paper already in the project are
   skipped.

### Filter, sort, and inspect a paper record

Filter your library by **Status**, **Lists**, **Tags**, and **Year**, and pick an order
in the sort menu at the end of the filter row: **Sort: Added** (newest first, the default),
**Sort: Edited**, **Sort: Title** or **Sort: Year** (newest first; papers with no year go last).
The choice stays when you come back.

On a phone, tap the search toggle to search, use the floating `+` FAB to add or discover papers,
and tap **Filters** to open the filters, sort menu, and layout switch. **Reset** clears the
filters; the Show button at the bottom names how many papers match and closes the sheet.

On a phone the **More actions** menu (⋯) also holds **Sync Zotero** and, in the
desktop app, **Read Zotero on this computer**, next to **Wiki** and **Check citations**.

Opening a paper shows its detail record bar with quick actions — **Read**, **Cite**,
**Share**, **Comment**, and **⋯** (including **Edit identifiers** to update a paper's
DOI, arXiv ID, or URL).

### Check whether a paper is already in your project

Two papers match when their title keys are equal. Titles too short to trust
never match, so two papers titled "Notes" are not merged.

## Reference

### Reference kinds

| Kind | You paste | Stored as |
|---|---|---|
| `doi` | any text containing a DOI (`10.NNNN/…`), such as a `doi:` prefix or a link to one | the lowercase DOI |
| `arxiv` | a bare id, `arXiv:` prefix, or an arxiv.org abs / pdf / html link | the id without its version |
| `url` | any other web address | the URL |
| `zotero` | a Zotero item key | the key, unchanged |

### arXiv forms accepted

| Input | Becomes |
|---|---|
| `2305.12345` | `2305.12345` |
| `2305.12345v3` | `2305.12345` |
| `arXiv: 2305.12345` | `2305.12345` |
| `https://arxiv.org/pdf/2305.12345v2.pdf` | `2305.12345` |
| `https://arxiv.org/abs/cs.LG/0501001` | `cs.LG/0501001` |
| `hep-th/9901001` | `hep-th/9901001` |
| `https://arxiv.org/list/cs.LG/recent` | not an arXiv id |

### DOI forms accepted

Percent escapes are decoded first, trailing `)`, `.`, `,` and `;` are trimmed,
and the result is lowercased. So `10.1145/ABC.Def` becomes `10.1145/abc.def`.

### Title keys

A title key is the title in lower case, with accents removed and only letters and
digits kept. Filename noise and placeholder titles are removed first. A key needs
at least 20 characters once spaces are removed; shorter keys are not used.

### Placeholder titles

These titles are the publisher's or reference manager's text, not the paper's
title, and are never used as a title:

- `Catalogue page`, `Snapshot`, `Untitled`, `Document`, `Download`, `View`, `PDF`, `Article`
- `Full Text PDF`, `SAGE PDF Full Text` and similar full-text labels
- `Preprint PDF`, `Accepted version`, `Submitted version`, `Published version`
- Titles starting with `Just a moment`, `Access denied`, `Attention required`,
  `Page not found`, `404 not found`, `Sign in`, `Log in` or `Login`

### Import refusals

When a page cannot be imported, WeaveForge says one of these (exact text):

| Message | Cause |
|---|---|
| That site blocked automated access. Import by DOI or arXiv id instead. | The page title is a bot challenge (for example "Just a moment", "Verifying your browser", "Are you a robot", "Captcha"). |
| That page has no title to file the paper under. Add the paper manually. | The page has no title. |
| That page does not look like a paper or an article — it has no citation tags and does not say it is an article. Import by DOI or arXiv id, or add the paper manually. | No citation tags, and the page is not marked as an article. |

## Good to know

- Papers stays open in the background once you have opened it, on a computer or
  a tablet held wide. Going to another screen and back shows the list as you
  left it, with your search, filters and any paper you had open, instead of
  building it again. If it has been a while, the list is refreshed behind it
  while you look. Where you had scrolled to is not kept. On a
  phone it is closed when you leave, to save memory.
- Switching project closes it, so the next project's papers are never shown
  under the last one's.

## How it works

Reference parsing and page reading are pure text work, done by the Rust core
(`wf-core`). They make no network calls: the page must be fetched first, and the
parsers only read the text they are given. Text longer than the core's index
text limit is refused with a length error, not parsed.

Page metadata is read in this order of preference: citation tags, then Dublin
Core, then JSON-LD, then OpenGraph. The publication date comes from citation
tags first, then JSON-LD, then generic article tags. A site name after the title
(for example `Attention | Lil'Log`) is treated as the site's name, not part of the
title. An arXiv id is read from the address of an arXiv abs or pdf page, with its
version and `.pdf` removed.

A reference-manager filename is turned into a title: `Goyal et al. - 2017 -
Accurate, Large Minibatch SGD.pdf` becomes `Accurate, Large Minibatch SGD`, and a
`_ ` subtitle separator becomes `: `.

The other sources' answers are read the same way: Crossref, Semantic Scholar,
OpenAlex and arXiv responses are turned into paper fields by the core, and the
app only fetches them and chooses the best match. Library tidying finds
placeholder and filename titles and papers that are the same paper, and a merge
folds a duplicate's details into the copy kept. The core also ranks
open-access copies, maps Zotero items to papers and back, and reads `.bib` exports.
Each of these is a pure function: it reports what would change and writes nothing.

Source: `crates/wf-core/src/papers/`

## Related

- [Citations, excerpts and Overleaf](citations-and-overleaf.md) — using papers in notes and the report
- [Search](search.md) — finding papers by title, including misspelt titles
- [Integrations](integrations.md) — Zotero sync
