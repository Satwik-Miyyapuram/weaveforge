"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { ChevronLeftIcon, ChevronRightIcon } from "@/components/view-icons";
import { useDismissOnOutside } from "@/lib/hooks/use-dismiss-on-outside";
import { Button, IconButton } from "./button";
import { ComboboxButton, ToggleButton } from "./controls";

const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const pad = (n: number) => String(n).padStart(2, "0");
const iso = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}`;
function parse(v: string): [number, number, number] | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  return m ? [Number(m[1]), Number(m[2]) - 1, Number(m[3])] : null;
}
function today(): [number, number, number] {
  const t = new Date();
  return [t.getFullYear(), t.getMonth(), t.getDate()];
}

/** Monday-first 6x7 grid of [year, month, day] around `month`. */
export function monthGrid(year: number, month: number): [number, number, number][] {
  const lead = (new Date(year, month, 1).getDay() + 6) % 7;
  return Array.from({ length: 42 }, (_, i) => {
    const d = new Date(year, month, 1 - lead + i);
    return [d.getFullYear(), d.getMonth(), d.getDate()];
  });
}

/**
 * The day to focus when the panel opens: the selected day, else today, else
 * the first day of the month; each only if it is in the shown month and not
 * before `min`. When those are disabled, the first enabled day; null if none.
 */
export function openFocusDay(year: number, month: number, value: string, todayIso: string, min?: string): string | null {
  const days = monthGrid(year, month)
    .filter(([, m]) => m === month)
    .map(([y, m, d]) => iso(y, m, d))
    .filter((v) => !min || v >= min);
  if (days.includes(value)) return value;
  if (days.includes(todayIso)) return todayIso;
  return days[0] ?? null;
}

/** Themed stand-in for `<input type="date">`, whose popup the browser draws and CSS can't reach. Value is `YYYY-MM-DD` or "". */
export function DatePicker({
  id,
  value,
  onChange,
  min,
  "aria-label": ariaLabel,
}: {
  id?: string;
  min?: string;
  value: string;
  onChange: (v: string) => void;
  "aria-label"?: string;
}) {
  const [open, setOpen] = useState(false);
  const sel = parse(value);
  const [view, setView] = useState<[number, number]>(() => (sel ?? today()).slice(0, 2) as [number, number]);
  const [pos, setPos] = useState<CSSProperties>({ visibility: "hidden" });
  const wrapRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();

  useDismissOnOutside(open, () => setOpen(false), [wrapRef, panelRef]);

  useLayoutEffect(() => {
    if (!open) return;
    let rafId = 0;
    const place = () => {
      rafId = 0;
      const b = btnRef.current?.getBoundingClientRect();
      const p = panelRef.current;
      if (!b || !p) return;
      const left = Math.max(12, Math.min(b.left, window.innerWidth - p.offsetWidth - 12));
      const below = b.bottom + 4;
      const top = below + p.offsetHeight > window.innerHeight - 12 && b.top - p.offsetHeight - 4 >= 12 ? b.top - p.offsetHeight - 4 : below;
      setPos({ top, left, visibility: "visible" });
    };
    const schedule = () => {
      if (rafId) return;
      rafId = requestAnimationFrame(place);
    };
    place();
    window.addEventListener("resize", schedule, { passive: true });
    window.addEventListener("scroll", schedule, { capture: true, passive: true });
    return () => {
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, { capture: true });
      if (rafId && typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafId);
    };
  }, [open]);

  // The panel is portalled to <body>, so Tab from the trigger would skip it;
  // move focus to a day the way a native date popup does (12-08).
  const [vy, vm] = view;
  const now = today();
  const todayIso = iso(...now);
  const focusDay = open ? openFocusDay(vy, vm, value, todayIso, min) : null;
  // A hidden panel cannot take focus, so wait until it has been placed.
  const placed = pos.visibility === "visible";
  useEffect(() => {
    if (!open || !placed) return;
    const target = focusDay ? panelRef.current?.querySelector<HTMLElement>(`[data-day="${focusDay}"]`) : null;
    (target ?? panelRef.current?.querySelector<HTMLElement>("button"))?.focus();
    // Only on open: paging months must not pull focus off the nav buttons.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, placed]);

  const toggle = () => {
    if (!open) setView((sel ?? today()).slice(0, 2) as [number, number]);
    setOpen((o) => !o);
  };
  const pick = (v: string) => {
    onChange(v);
    setOpen(false);
    btnRef.current?.focus();
  };
  const shift = (n: number) => setView(([y, m]) => [y + Math.floor((m + n) / 12), (((m + n) % 12) + 12) % 12]);

  return (
    <div className="custom-select-container date-picker" ref={wrapRef}>
      <ComboboxButton expanded={open}
        ref={btnRef}
        id={id}
        aria-label={ariaLabel}
        aria-haspopup="dialog"
        aria-controls={panelId}
        onClick={toggle}
        onKeyDown={(e) => e.key === "Escape" && setOpen(false)}
      >
        <span className={`custom-select-value${sel ? "" : " muted"}`}>
          {sel ? `${pad(sel[2])}-${pad(sel[1] + 1)}-${sel[0]}` : "dd-mm-yyyy"}
        </span>
      </ComboboxButton>
      {open &&
        createPortal(
          <div
            ref={panelRef}
            id={panelId}
            role="dialog"
            aria-label="Choose date"
            className="custom-select-menu custom-select-menu--fixed date-picker-panel"
            style={pos}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setOpen(false);
                btnRef.current?.focus();
              }
            }}
          >
            <div className="date-picker-head">
              <IconButton label="Previous month" size="sm" onClick={() => shift(-1)}><ChevronLeftIcon /></IconButton>
              <span className="date-picker-title">{MONTHS[vm]} {vy}</span>
              <IconButton label="Next month" size="sm" onClick={() => shift(1)}><ChevronRightIcon /></IconButton>
            </div>
            <div className="date-picker-grid wf-seg">
              {WEEKDAYS.map((w) => (
                <span key={w} className="date-picker-dow muted">{w}</span>
              ))}
              {monthGrid(vy, vm).map(([y, m, d]) => {
                const v = iso(y, m, d);
                return (
                  <ToggleButton pressed={v === value} key={v} data-day={v} data-out={m !== vm || undefined} data-today={v === todayIso || undefined} disabled={!!min && v < min} onClick={() => pick(v)}>
                    {d}
                  </ToggleButton>
                );
              })}
            </div>
            <div className="date-picker-foot">
              <Button variant="ghost" onClick={() => pick("")}>Clear</Button>
              <Button variant="ghost" disabled={!!min && todayIso < min} onClick={() => pick(todayIso)}>Today</Button>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
