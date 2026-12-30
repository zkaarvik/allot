/**
 * The parts of a plan the app reads by themselves, by the name after the plan's ID in their query key. A write's
 * answer says which ones it affects (`services/affectedAreas.ts` on the server), so only those are read again.
 */
export const planAreas = [
  "month",
  "accounts",
  "categories",
  "register",
  "approvals",
  "reconcile",
  "payees",
  "payee-category",
  "reports",
  "scheduled",
  "settle",
  /** Read apart from the rest of Settle up, for the navigation: `["plan", planId, "settle", "count"]`. */
  "settle-count",
  /** Only closing or reopening an account answers with this one. Linking a bank reads everything again. */
  "connections",
  /** No change with an answer of this kind affects these. */
  "link-providers",
] as const;

export type PlanArea = (typeof planAreas)[number];
