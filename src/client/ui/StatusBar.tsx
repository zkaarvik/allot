import { type QueryCache, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { reloadToUpdate, useUpdateReady } from "../lib/appUpdate";
import { useConnection } from "../lib/connection";
import { cx } from "./cx";

const action =
  "flex-none rounded-tab bg-marigold px-3 py-1.5 font-bold text-coin-text outline-none hover:bg-marigold-light focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-on-night disabled:hover:bg-marigold";

/** What the open screen's data says about itself: when the oldest part was saved, and whether any is missing. */
function screenState(cache: QueryCache): string {
  let oldest = Infinity;
  let missing = false;
  for (const query of cache.getAll()) {
    if (!query.isActive()) continue;
    if (query.state.data === undefined) missing ||= query.state.fetchStatus === "paused";
    else oldest = Math.min(oldest, query.state.dataUpdatedAt);
  }
  return `${missing ? 1 : 0}:${Number.isFinite(oldest) ? oldest : 0}`;
}

function useScreenState() {
  const cache = useQueryClient().getQueryCache();
  const state = useSyncExternalStore(
    useCallback((listener) => cache.subscribe(listener), [cache]),
    () => screenState(cache),
  );
  const [missing, oldest] = state.split(":").map(Number);
  return { missing: missing === 1, savedAt: oldest || null };
}

const savedTime = new Intl.DateTimeFormat("en-CA", {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

/**
 * A strip across the top when something changes what Allot can do: offline, signed out, or a new
 * version waiting. The live region is always present, so screen readers announce it.
 */
export function StatusBar() {
  const connection = useConnection();
  const updateReady = useUpdateReady();
  // Until the page goes: the new version can take a few seconds to take over.
  const [reloading, setReloading] = useState(false);
  const { missing, savedAt } = useScreenState();

  const bar = useRef<HTMLDivElement>(null);

  let content: ReactNode = null;
  if (connection !== "online") {
    const saved = missing
      ? "Part of this screen isn't saved on this device."
      : savedAt
        ? `Saved ${savedTime.format(savedAt).replace(/\.$/, "")}.`
        : null;
    content = (
      <>
        <p className="min-w-0 flex-1">
          <span className="font-bold">
            {connection === "offline" ? "Offline: read-only." : "Your sign-in has expired: read-only."}
          </span>{" "}
          {saved}
        </p>
        {connection === "signed_out" && (
          // Not a route: the server sends the browser through Cloudflare Access, then back to this screen.
          <a href={`/api/sign-in?to=${encodeURIComponent(location.pathname + location.search)}`} className={action}>
            Sign in again
          </a>
        )}
      </>
    );
  } else if (updateReady) {
    content = (
      <>
        <p className="min-w-0 flex-1">A new version of Allot is ready.</p>
        <button
          type="button"
          disabled={reloading}
          onClick={() => {
            setReloading(true);
            reloadToUpdate();
          }}
          className={action}
        >
          {reloading ? "Reloading…" : "Reload"}
        </button>
      </>
    );
  }

  // Its height, as --status-bar, for what else stays at the top of a screen (the plan's bar) to go under it.
  const shown = content !== null;
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (!shown || !bar.current) return;
    const { current } = bar;
    const observer = new ResizeObserver(() => root.style.setProperty("--status-bar", `${current.offsetHeight}px`));
    observer.observe(current);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--status-bar");
    };
  }, [shown]);

  return (
    <div
      ref={bar}
      role="status"
      className={cx(
        content &&
          "sticky top-0 z-40 border-b border-rule bg-night pt-[env(safe-area-inset-top)] text-small text-on-night",
      )}
    >
      {content && (
        <div className="mx-auto flex min-h-11 max-w-[1440px] items-center gap-3 px-4 py-1.5 sm:px-8">{content}</div>
      )}
    </div>
  );
}
