"use client";

import Link from "next/link";

export type WikiPageRow = { id: string; title: string; links: number };

/** The wiki's pages with their link counts, narrowed by the header search. */
export function WikiPagesCard({ pages, query }: { pages: readonly WikiPageRow[]; query: string }) {
  const needle = query.trim().toLowerCase();
  const shown = needle ? pages.filter((page) => page.title.toLowerCase().includes(needle)) : pages;
  return (
    <div className="card wiki-pages" data-tag-tone="1">
      <h3 className="settings-group">Pages</h3>
      {shown.length === 0 ? (
        <p className="muted">{needle ? `No page matches “${query.trim()}”.` : "No wiki pages yet. Scan to draft some."}</p>
      ) : (
        <ul className="dashboard-list">
          {shown.map((page) => (
            <li key={page.id}>
              <Link className="dashboard-list-row home-row" href={`/notes?page=${encodeURIComponent(page.id)}`}>
                <span className="home-row-text">{page.title}</span>
                <span className="home-row-action">
                  {page.links} link{page.links === 1 ? "" : "s"}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
