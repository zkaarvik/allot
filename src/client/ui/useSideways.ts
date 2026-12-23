import { useEffect, useRef } from "react";

/**
 * A table that scrolls sideways when it's wider than its place, and its headings, which stay at the top of the page
 * so are apart from it: each follows the other. Both are marked `data-scrolled` once they've moved, and the table
 * `data-more` while there's more to the right. `key` changes when either of them comes, goes or is
 * replaced, as when a month has loaded; a new table starts where the headings are.
 */
export function useSideways(key: string) {
  const head = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const table = body.current;
    if (!table) return;
    const headings = head.current;
    const mark = () => {
      const scrolled = table.scrollLeft > 0;
      table.toggleAttribute("data-scrolled", scrolled);
      headings?.toggleAttribute("data-scrolled", scrolled);
      // A part of a pixel can be left over at the end.
      table.toggleAttribute("data-more", table.scrollLeft + table.clientWidth < table.scrollWidth - 1);
    };
    // Where each was put to follow the other. It says so in a scroll event of its own, a moment later: following that
    // back would undo what has moved since, as in a quick drag.
    const put = new Map<HTMLElement, number>();
    const follow = (from: HTMLElement, to: HTMLElement | null) => () => {
      const echo = put.get(from) === from.scrollLeft;
      put.delete(from);
      if (to && !echo && to.scrollLeft !== from.scrollLeft) {
        const before = to.scrollLeft;
        to.scrollLeft = from.scrollLeft;
        if (to.scrollLeft !== before) put.set(to, to.scrollLeft);
      }
      mark();
    };
    const fromTable = follow(table, headings);
    const fromHeadings = headings && follow(headings, table);
    if (headings) table.scrollLeft = headings.scrollLeft;
    table.addEventListener("scroll", fromTable, { passive: true });
    if (fromHeadings) headings.addEventListener("scroll", fromHeadings, { passive: true });
    // Only the marks: when a new size moves either of them, that's a scroll of its own.
    const sizes = new ResizeObserver(mark);
    sizes.observe(table);
    if (table.firstElementChild) sizes.observe(table.firstElementChild);
    return () => {
      table.removeEventListener("scroll", fromTable);
      if (fromHeadings) headings.removeEventListener("scroll", fromHeadings);
      sizes.disconnect();
    };
  }, [key]);
  return { head, body };
}
