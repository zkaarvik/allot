/** Runs an import while its page is open: it waits out the daily limit, and carries on after it. */
import { useCallback, useEffect, useRef, useState } from "react";
import { forgetUpload, keepUpload, type SavedUpload } from "./savedUpload";
import { sendUpload, type StartOptions, startUpload, UploadPaused, type UploadProgress } from "./upload";

export type UploadState =
  | { status: "idle" }
  /** `since`: when this run of it began, in Unix milliseconds. */
  | { status: "running"; upload: SavedUpload; progress: UploadProgress | null; kept: boolean; since: number }
  | {
      status: "paused";
      upload: SavedUpload;
      progress: UploadProgress | null;
      kept: boolean;
      resumesAt: number;
      ownLimit: boolean;
    }
  | {
      status: "stopped";
      upload: SavedUpload;
      progress: UploadProgress | null;
      kept: boolean;
      error: unknown;
      started: boolean;
    };

/** Past the reset, so the server's clock and Cloudflare's count have moved on too. */
const RESUME_AFTER_MS = 60_000;
const CHECK_EVERY_MS = 15_000;

/** `onStarted`: the plan now waits for the import, so what other screens know of it is out of date. */
export function useUpload(planId: string, onStarted: () => void, onEnded: (upload: SavedUpload) => void) {
  const [state, setState] = useState<UploadState>({ status: "idle" });
  const controller = useRef<AbortController | null>(null);
  const began = useRef(onStarted);
  const ended = useRef(onEnded);
  useEffect(() => {
    began.current = onStarted;
    ended.current = onEnded;
  });
  // Leaving the page stops after the request being sent; opening it again carries on.
  useEffect(() => () => controller.current?.abort(), [planId]);

  const run = useCallback(
    async (upload: SavedUpload, options: { start?: Partial<StartOptions>; kept: boolean }) => {
      controller.current?.abort();
      const mine = new AbortController();
      controller.current = mine;
      const { signal } = mine;
      let { kept } = options;
      let progress: UploadProgress | null = null;
      let started = !options.start;
      const since = Date.now();
      const show = (next: UploadState) => {
        if (!signal.aborted) setState(next);
      };
      show({ status: "running", upload, progress, kept, since });
      try {
        if (options.start) {
          // Kept first, so an import that has started is never without its data. One that never starts is
          // forgotten when the page is next opened.
          kept = await keepUpload(planId, upload);
          await startUpload(planId, upload, options.start);
          started = true;
          began.current();
        }
        await sendUpload(planId, upload, signal, (p) => {
          progress = p;
          show({ status: "running", upload, progress, kept, since });
        });
        if (signal.aborted) return;
        await forgetUpload(planId);
        show({ status: "idle" });
        ended.current(upload);
      } catch (error) {
        if (error instanceof UploadPaused)
          show({ status: "paused", upload, progress, kept, resumesAt: error.resumesAt, ownLimit: error.ownLimit });
        else show({ status: "stopped", upload, progress, kept, error, started });
      }
    },
    [planId],
  );

  const begin = useCallback(
    (upload: SavedUpload, start: Partial<StartOptions>) => run(upload, { start, kept: false }),
    [run],
  );
  const carryOn = useCallback((upload: SavedUpload, kept = true) => run(upload, { kept }), [run]);

  // Timers stop while a computer sleeps, so this looks at the clock instead of waiting out the whole time.
  useEffect(() => {
    if (state.status !== "paused") return;
    const timer = setInterval(() => {
      if (Date.now() >= state.resumesAt + RESUME_AFTER_MS) void carryOn(state.upload, state.kept);
    }, CHECK_EVERY_MS);
    return () => clearInterval(timer);
  }, [state, carryOn]);

  return { state, begin, carryOn };
}
