/**
 * What every screen of Settings sits in: the menu stays beside the open one, and the open screen's header names the page. With less room the menu is
 * a screen of its own, at Settings' own address, and the others fill the screen with a way back.
 */
import type { ReactNode } from "react";
import { useWide } from "../accounts/rows";
import { useBeside } from "../lib/useBeside";
import { BackToSettings } from "./BackToSettings";
import type { SettingsItem } from "./sections";
import { SettingsNav } from "./SettingsNav";

/** `open` is null at Settings' own address, which opens the first section when there's room beside the menu. */
export function SettingsFrame({
  planId,
  open,
  children,
}: {
  planId: string;
  open: SettingsItem | null;
  children: ReactNode;
}) {
  const beside = useBeside();
  const wide = useWide();
  const menu = beside || !open;
  return (
    <main className="flex flex-col gap-4">
      {!beside && !open && <h1 className="font-display text-[1.875rem] font-bold max-sm:sr-only">Settings</h1>}
      <div className="flex items-start gap-8 lg:gap-5">
        {menu && (
          <div className="w-full lg:sticky lg:top-2.5 lg:max-h-[calc(100dvh-1.25rem)] lg:w-[210px] lg:flex-none lg:overflow-y-auto xl:w-[260px]">
            <SettingsNav planId={planId} open={open ?? (beside ? "plan" : null)} />
          </div>
        )}
        {(beside || open) && (
          <div className="flex w-full min-w-0 flex-1 flex-col gap-3">
            {/* A phone has the way back in its header. */}
            {!beside && wide && <BackToSettings planId={planId} />}
            {children}
          </div>
        )}
      </div>
    </main>
  );
}
