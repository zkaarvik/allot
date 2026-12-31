import type { MouseEvent } from "react";
import { buttonLinkClass } from "./ui/Button";
import { cx } from "./ui/cx";

/** The ID of what's beside the sidebar. */
export const CONTENT_ID = "content";

/** The first stop by keyboard, past everything in the sidebar. It shows only while it has the focus. */
export function SkipLink() {
  return (
    <a
      href={`#${CONTENT_ID}`}
      onClick={skip}
      className={cx(
        buttonLinkClass("primary"),
        "fixed top-[calc(var(--status-bar,0px)+0.5rem)] left-2 z-40 not-focus:sr-only",
      )}
    >
      Skip to content
    </a>
  );
}

function skip(event: MouseEvent) {
  const content = document.getElementById(CONTENT_ID);
  if (!content) return;
  // The address stays as it is, so Back still goes to the screen before.
  event.preventDefault();
  // Only until the focus moves on. Otherwise a click on any empty part of the screen would put the focus here.
  content.tabIndex = -1;
  content.addEventListener("blur", () => content.removeAttribute("tabindex"), { once: true });
  content.focus();
}
