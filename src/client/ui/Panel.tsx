import type { ComponentPropsWithoutRef } from "react";
import { cx } from "./cx";

interface PanelProps extends ComponentPropsWithoutRef<"section"> {
  /** "plain" for most content; "approve" for what waits to be approved or shared. "dark" stands out from both. */
  tone?: "plain" | "approve" | "dark";
}

const tones = {
  plain: "bg-chalk",
  approve: "bg-approve",
  dark: "bg-night text-on-night",
};

/** A rounded panel: the main surface of every screen. No shadow; panels sit flat on the background. */
export function Panel({ tone = "plain", className, ...props }: PanelProps) {
  return <section {...props} className={cx("rounded-panel px-(--panel-x) py-(--panel-y)", tones[tone], className)} />;
}

/** Rows inside a panel are separated by a rule in the panel's own colour, with none above the first row. */
export function rowRule(tone: PanelProps["tone"] = "plain"): string {
  return tone === "approve" ? "border-t border-approve-rule first:border-t-0" : "border-t border-rule first:border-t-0";
}
