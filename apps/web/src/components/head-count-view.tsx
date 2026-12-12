import { headCount, type HeadCount } from "@/lib/head-count";

/**
 * The header count (design rules §3). Desktop shows "41 papers [17 read]"
 * beside the title; a phone shows a bare count as its number there and
 * moves chips to a row under the title. CSS picks the variant (rules.css).
 */
function Chips({ count }: { count: HeadCount }) {
  return (
    <>
      <span>{count.lead}</span>
      {count.chips.map((c) => (
        <span key={c.text} className="state-chip" data-state={c.state} data-status={c.status}>
          {c.text}
        </span>
      ))}
    </>
  );
}

/** Inside the `<h1>`, after the title text. */
export function HeadCountInTitle({ line }: { line?: string }) {
  const count = headCount(line);
  if (!count) return null;
  return (
    <>
      <span className="head-count head-chips head-count--desk">
        <Chips count={count} />
      </span>
      {count.chips.length ? null : (
        <span className="head-count head-count--phone" title={count.lead}>
          {count.lead.split(/\s/)[0]}
        </span>
      )}
    </>
  );
}

/** Under the title row, phone only: the count line when it has chips. */
export function HeadCountRow({ line }: { line?: string }) {
  const count = headCount(line);
  if (!count?.chips.length) return null;
  return (
    <p className="head-chips head-chips--phone">
      <Chips count={count} />
    </p>
  );
}
