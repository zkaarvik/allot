import type { ReactNode } from "react";

export type SectionIconName = "accounts" | "plan" | "activity" | "reports" | "settle" | "settings";

const shapes: Record<SectionIconName, ReactNode> = {
  accounts: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="3" />
      <path d="M3 10h18" />
    </>
  ),
  plan: (
    <>
      <circle cx="12" cy="9" r="5" />
      <path d="M3 14.5v1.5a3 3 0 0 0 3 3h12a3 3 0 0 0 3-3v-1.5" />
    </>
  ),
  activity: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  reports: <path d="M5 20v-7M12 20V5M19 20v-10" />,
  settle: <path d="M4 9h15l-4-4M20 15H5l4 4" />,
  settings: (
    <>
      <path d="M3 8h9M18 8h3M3 16h3M12 16h9" />
      <circle cx="15" cy="8" r="2.6" />
      <circle cx="9" cy="16" r="2.6" />
    </>
  ),
};

/** A section's sign, on a phone's tabs and the collapsed sidebar. It always has the section's name with it. */
export function SectionIcon({ name, strong }: { name: SectionIconName; strong: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="size-[22px]"
      fill="none"
      stroke="currentColor"
      strokeWidth={strong ? 2.4 : 2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {shapes[name]}
    </svg>
  );
}
