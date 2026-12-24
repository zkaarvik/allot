/** In place of all of Allot once its data is off this device. Opening Allot again saves some again, so that's a choice. */
import { useEffect, useRef } from "react";

export function DataRemoved() {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    document.title = "Data removed · Allot";
    heading.current?.focus();
  }, []);
  return (
    <main className="mx-auto flex min-h-dvh max-w-[480px] flex-col items-start justify-center gap-4 px-5">
      <h1 ref={heading} tabIndex={-1} className="font-display text-title font-bold outline-none">
        Allot's data is removed from this device
      </h1>
      <p>
        Your plans are safe in Allot. You can close this page now. Opening Allot again saves recent data here again.
      </p>
      <p className="text-slate">You may still be signed in. On a shared computer, clear this browser's cookies too.</p>
      <a
        href="/"
        className="inline-flex min-h-11 items-center rounded-control bg-raised px-4 py-2.5 font-semibold text-ink outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
      >
        Open Allot again
      </a>
    </main>
  );
}
