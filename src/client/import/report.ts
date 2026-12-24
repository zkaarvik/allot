/** Allot's figures compared with YNAB's here in the browser: the Worker hasn't the time on Cloudflare's free plan (technical design §10.5). */
import { readFigures } from "../../domain/ynab/figuresText";
import { differenceKey, needsNote, verifyImport } from "../../domain/ynab/verify";
import { call } from "../lib/api";
import { planApi, planKeys } from "../lib/plan";

const ynab = planApi.import.ynab;
export type Report = Awaited<ReturnType<typeof loadReport>>;

export async function loadReport(planId: string) {
  const param = { planId };
  const [about, text] = await Promise.all([
    call(ynab.report.$get({ param })),
    call(ynab.report.figures.$get({ param })),
  ]);
  const { revision, ynab: theirs, allot } = readFigures(text);
  const report = verifyImport(theirs, about.accounts, allot);
  return {
    status: about.status,
    /** The plan's revision the figures are from: accepting them needs it to be the same still. */
    revision,
    report,
    keys: report.differences.map(differenceKey),
    /** The ones that aren't expected, by key. */
    open: report.differences.filter(needsNote).map(differenceKey),
    names: {
      accounts: Object.fromEntries(about.accounts.map((a) => [a.id, a.name])),
      categories: Object.fromEntries(about.categories.map((c) => [c.id, c.name])),
    },
  };
}

export const reportQuery = (planId: string) => ({
  queryKey: [...planKeys.all(planId), "import", "report"] as const,
  queryFn: () => loadReport(planId),
});
