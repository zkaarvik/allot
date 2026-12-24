import { Link } from "@tanstack/react-router";

/** Goes back to the menu of Settings, from a section or a screen the menu opens, where there isn't room beside it. */
export function BackToSettings({ planId }: { planId: string }) {
  return (
    <Link
      to="/plans/$planId/settings"
      params={{ planId }}
      className="mb-1 inline-flex min-h-11 items-center gap-1 rounded-tab font-semibold outline-none focus-visible:outline-2 focus-visible:outline-focus"
    >
      <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4">
        <path
          d="M10 3 5 8l5 5"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      Settings
    </Link>
  );
}
