/**
 * YNAB's figures as stored in `ynab_imports.figures` (technical design §7, §10.5): arrays instead of
 * objects, with each category ID and card name written once and referred to by its position. About a
 * quarter of the plain JSON's size (one large plan: 230 KB instead of 936 KB), well under D1's 2 MB row limit.
 *
 * Version 1:
 *   { v: 1, categories: [id…], cards: [name…],
 *     accounts: [[accountId, balance, cleared]…],
 *     categoryMonths: [[month, categoryIndex, assigned, activity, available]…],
 *     paymentCategoryMonths: [[month, cardIndex, assigned, activity, available]…],
 *     uncategorisedMonths: [[month, activity, available]…],
 *     months: [[month, income, assigned, activity, toBeBudgeted]…] }
 */
import { type Cents, cents } from "../money";
import type { Month } from "../months";
import type { YnabFigures } from "./map";

export interface PackedFigures {
  v: 1;
  categories: string[];
  cards: string[];
  accounts: [string, number, number][];
  categoryMonths: [Month, number, number, number, number][];
  paymentCategoryMonths: [Month, number, number, number, number][];
  uncategorisedMonths: [Month, number, number][];
  months: [Month, number, number, number, number][];
}

/** Gives each distinct value a position, in order of first use. */
function indexer() {
  const list: string[] = [];
  const positions = new Map<string, number>();
  return {
    list,
    at(value: string) {
      let position = positions.get(value);
      if (position === undefined) {
        position = list.length;
        list.push(value);
        positions.set(value, position);
      }
      return position;
    },
  };
}

export function packFigures(figures: YnabFigures): string {
  const categories = indexer();
  const cards = indexer();
  const packed: PackedFigures = {
    v: 1,
    categories: categories.list,
    cards: cards.list,
    accounts: figures.accounts.map((a) => [a.accountId, a.balance, a.cleared]),
    categoryMonths: figures.categoryMonths.map((c) => [
      c.month,
      categories.at(c.categoryId),
      c.assigned,
      c.activity,
      c.available,
    ]),
    paymentCategoryMonths: figures.paymentCategoryMonths.map((p) => [
      p.month,
      cards.at(p.name),
      p.assigned,
      p.activity,
      p.available,
    ]),
    uncategorisedMonths: figures.uncategorisedMonths.map((u) => [u.month, u.activity, u.available]),
    months: figures.months.map((m) => [m.month, m.income, m.assigned, m.activity, m.toBeBudgeted]),
  };
  return JSON.stringify(packed);
}

export function unpackFigures(text: string): YnabFigures {
  return unpack(JSON.parse(text) as PackedFigures);
}

export function unpack(packed: PackedFigures): YnabFigures {
  if (packed.v !== 1) throw new Error(`Unknown version ${String(packed.v)} of stored YNAB figures.`);
  const name = (list: string[], position: number) => {
    const value = list[position];
    if (value === undefined) throw new Error(`Stored YNAB figures point at position ${position}, which isn't there.`);
    return value;
  };
  const c = (n: number): Cents => cents(n);
  return {
    accounts: packed.accounts.map(([accountId, balance, cleared]) => ({
      accountId,
      balance: c(balance),
      cleared: c(cleared),
    })),
    categoryMonths: packed.categoryMonths.map(([month, i, assigned, activity, available]) => ({
      month,
      categoryId: name(packed.categories, i),
      assigned: c(assigned),
      activity: c(activity),
      available: c(available),
    })),
    paymentCategoryMonths: packed.paymentCategoryMonths.map(([month, i, assigned, activity, available]) => ({
      month,
      name: name(packed.cards, i),
      assigned: c(assigned),
      activity: c(activity),
      available: c(available),
    })),
    uncategorisedMonths: packed.uncategorisedMonths.map(([month, activity, available]) => ({
      month,
      activity: c(activity),
      available: c(available),
    })),
    months: packed.months.map(([month, income, assigned, activity, toBeBudgeted]) => ({
      month,
      income: c(income),
      assigned: c(assigned),
      activity: c(activity),
      toBeBudgeted: c(toBeBudgeted),
    })),
  };
}
