import type { PointerEvent } from "react";

/**
 * For text that's cut off when it doesn't fit (`truncate`): pointing at it shows all of it, only while some is
 * hidden. `note` is a tooltip it has either way, which goes under the text.
 */
export function clipped(note?: string) {
  return {
    title: note,
    onPointerEnter: ({ currentTarget: el }: PointerEvent<HTMLElement>) => {
      const all = el.scrollWidth > el.clientWidth ? el.textContent : null;
      const title = [all, note].filter(Boolean).join("\n");
      if (title) el.title = title;
      else el.removeAttribute("title");
    },
  };
}
