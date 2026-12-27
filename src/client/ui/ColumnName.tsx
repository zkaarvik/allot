import { type KeyboardEvent, type PointerEvent, type ReactNode, useRef, useState } from "react";
import {
  amountRoom,
  LAYOUTS,
  layoutNow,
  partnerOf,
  resetWidths,
  resized,
  saveWidths,
  showWidths,
  type TableName,
  tracksWithRoom,
} from "../lib/columnWidths";
import { clipped } from "./clipped";
import { cx } from "./cx";

/** How far one press of an arrow key moves a column's edge. */
const STEP = 16;

/** The row of names above a table's columns, in the table's grid. `ColumnName` measures the columns from it. */
export function ColumnNames({ className, children }: { className: string; children: ReactNode }) {
  return (
    <div
      data-column-names
      className={cx("group/names hidden h-7 items-center gap-x-2.5 text-small text-slate sm:grid", className)}
    >
      {children}
    </div>
  );
}

interface ColumnNameProps {
  children?: string;
  /** The table whose widths its right edge changes. Left out for a column with nothing after it to trade with. */
  resizes?: TableName;
  className?: string;
}

/**
 * One column's name. Its rows say what each value is, so screen readers skip the name; the edge after it is a
 * separator that a pointer or the arrow keys move.
 */
export function ColumnName({ children, resizes, className }: ColumnNameProps) {
  return (
    <span className={cx("relative min-w-0", className)}>
      <span aria-hidden="true" className="block truncate" {...clipped()}>
        {children}
      </span>
      {resizes && <ColumnEdge table={resizes} name={children ?? ""} />}
    </span>
  );
}

/** The columns as they are now, with the one this edge belongs to. */
function measure(edge: HTMLElement, table: TableName) {
  const layout = layoutNow(table);
  const tracks = tracksWithRoom(LAYOUTS[layout], amountRoom());
  const cells = [...(edge.closest("[data-column-names]")?.children ?? [])].filter((c) => c.getClientRects().length > 0);
  const index = cells.findIndex((c) => c.contains(edge));
  const widths = cells.slice(0, tracks.length).map((c) => c.getBoundingClientRect().width);
  return index < 0 || widths.length < tracks.length || partnerOf(tracks, index) < 0
    ? null
    : { layout, tracks, index, widths };
}

function ColumnEdge({ table, name }: { table: TableName; name: string }) {
  const drag = useRef<(NonNullable<ReturnType<typeof measure>> & { from: number; now: number[] | null }) | null>(null);
  const [width, setWidth] = useState(0);

  const note = (edge: HTMLElement) => {
    const m = measure(edge, table);
    if (m) setWidth(Math.round(m.widths[m.index]!));
  };

  const onPointerDown = (e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    const m = measure(e.currentTarget, table);
    if (!m) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { ...m, from: e.clientX, now: null };
  };
  const onPointerMove = (e: PointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d || (d.now === null && e.clientX === d.from)) return;
    d.now = resized(d.tracks, d.widths, d.index, e.clientX - d.from);
    showWidths(d.layout, d.now);
  };
  // Also when the drag is cut short: what shows is what's kept.
  const onLostPointerCapture = (e: PointerEvent<HTMLElement>) => {
    const d = drag.current;
    drag.current = null;
    if (!d?.now) return;
    saveWidths(d.layout, d.now);
    note(e.currentTarget);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const m = measure(e.currentTarget, table);
    if (!m) return;
    saveWidths(m.layout, resized(m.tracks, m.widths, m.index, e.key === "ArrowRight" ? STEP : -STEP));
    note(e.currentTarget);
  };

  return (
    <span
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={`Width of ${name}`}
      aria-valuenow={width}
      aria-valuetext={`${width} pixels`}
      title="Drag to change the width. Double-click to put every column's width back."
      onFocus={(e) => note(e.currentTarget)}
      onMouseDown={(e) => e.preventDefault()}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onLostPointerCapture={onLostPointerCapture}
      onDoubleClick={(e) => {
        resetWidths(layoutNow(table));
        note(e.currentTarget);
      }}
      onKeyDown={onKeyDown}
      className={cx(
        // As wide as the gap between two columns and a little more, with a line down the middle of the gap.
        "group/edge absolute -inset-y-1.5 -right-3 z-1 w-3.5 cursor-col-resize touch-none rounded-tab outline-none select-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus",
        "after:absolute after:inset-y-1.5 after:left-1/2 after:w-px after:bg-edge after:opacity-0 after:transition-opacity",
        "group-hover/names:after:opacity-100 hover:after:w-0.5 hover:after:bg-ink active:after:w-0.5 active:after:bg-ink active:after:opacity-100",
      )}
    />
  );
}
