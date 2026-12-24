/**
 * Reads the text the Worker answers for the import's report (`importFigures` in
 * `worker/services/importReport.ts`): YNAB's figures as they were packed at `finish`, and Allot's as
 * rows of values.
 */
import { type Cents, cents } from "../money";
import type { Month } from "../months";
import type { YnabFigures } from "./map";
import { type PackedFigures, unpack } from "./packFigures";
import type { AllotFigures } from "./verify";

interface FiguresText {
  revision: number;
  ynab: PackedFigures;
  allot: {
    accounts: [string, number, number][];
    categoryMonths: [Month, string, number, number, number][];
    planMonths: [Month, number, number, number][];
    cardMonths: [string, Month, number, number][];
  };
}

export function readFigures(text: string): { revision: number; ynab: YnabFigures; allot: AllotFigures } {
  const { revision, ynab, allot } = JSON.parse(text) as FiguresText;
  const c = (n: number): Cents => cents(n);
  return {
    revision,
    ynab: unpack(ynab),
    allot: {
      accounts: allot.accounts.map(([accountId, balance, cleared]) => ({
        accountId,
        balance: c(balance),
        cleared: c(cleared),
      })),
      categoryMonths: allot.categoryMonths.map(([month, categoryId, assigned, activity, available]) => ({
        month,
        categoryId,
        assigned: c(assigned),
        activity: c(activity),
        available: c(available),
      })),
      planMonths: allot.planMonths.map(([month, assigned, fundsToDate, uncategorisedAvailable]) => ({
        month,
        assigned: c(assigned),
        fundsToDate: c(fundsToDate),
        uncategorisedAvailable: c(uncategorisedAvailable),
      })),
      cardMonths: allot.cardMonths.map(([accountId, month, change, uncategorised]) => ({
        accountId,
        month,
        change: c(change),
        uncategorised: c(uncategorised),
      })),
    },
  };
}
