import type { ReactNode } from "react";
import { headingClass, StickyHeader } from "./StickyHeader";

/** A screen's name and its main action, in one row that stays at the top; `about` is a line under it that scrolls away. */
export function SettingsHeader({ title, about, action }: { title: string; about?: ReactNode; action?: ReactNode }) {
  return (
    <StickyHeader label={title} line={about && <div className="max-w-[76ch] basis-full">{about}</div>}>
      {/* In a box of its own it's never narrower than its longest word: on a phone, the buttons wrap instead. */}
      <div>
        <h1 className={headingClass}>{title}</h1>
      </div>
      {action && <div className="flex flex-wrap justify-end gap-2">{action}</div>}
    </StickyHeader>
  );
}
