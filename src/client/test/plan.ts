/** A small plan for tests of the plan screen: what's assigned, added, renamed and deleted is there when it's read again, and so is what's moved or hidden. */
import { fundedShare } from "../../domain/budget";
import { cents } from "../../domain/money";
import type { MonthView } from "../lib/plan";
import type { CategoryGroup } from "../lib/register";
import { type Answers, type Asked, written } from "./screen";

interface Planned {
  id: string;
  name: string;
  monthlyTarget?: number;
  hidden?: boolean;
}

/** Plan p1, with $1,000.00 waiting for a job and one group, Everyday. */
export function smallPlan(categories: Planned[]) {
  const groups = [{ id: "everyday", name: "Everyday", hidden: false, categories: [...categories] }];
  /** Every amount assigned, by month and category. */
  const assigned = new Map<string, number>();
  const assignedIn = (month: string, categoryId: string) => assigned.get(`${month} ${categoryId}`) ?? 0;
  let added = 0;

  const monthView = (month: string) =>
    ({
      month,
      waiting: cents(1000_00 - [...assigned.values()].reduce((a, b) => a + b, 0)),
      empty: false,
      income: 0,
      assigned: [...assigned].reduce((total, [key, amount]) => total + (key.startsWith(month) ? amount : 0), 0),
      uncategorised: 0,
      uncategorisedAvailable: 0,
      overspentIn: 0,
      needCategory: { count: 0, total: cents(0) },
      owedUnplaced: [],
      notes: "",
      groups: groups.map((g) => ({
        id: g.id,
        name: g.name,
        system: null,
        hidden: g.hidden,
        categories: g.categories.map((c) => {
          const figures = {
            assigned: cents(assignedIn(month, c.id)),
            activity: cents(0),
            // What's left goes on into the months after.
            available: cents(
              [...assigned].reduce(
                (total, [key, amount]) => total + (key.endsWith(` ${c.id}`) && key.slice(0, 7) <= month ? amount : 0),
                0,
              ),
            ),
            overspent: cents(0),
          };
          return {
            id: c.id,
            name: c.name,
            role: "spending" as const,
            hidden: c.hidden ?? false,
            monthlyTarget: c.monthlyTarget ?? null,
            ...figures,
            funded: fundedShare(figures),
            owed: cents(0),
            lastAssigned: cents(0),
            lastSpent: cents(0),
            averageSpent: cents(0),
          };
        }),
      })),
    }) satisfies MonthView;

  const assign = (month: string, categoryId: string, amount: number) =>
    void assigned.set(`${month} ${categoryId}`, amount);
  const changed = (summary: string) => written(summary, ["month", "categories"]);
  const answers: Answers = {
    "GET /api/plans/p1/months/:month": ({ params }) => monthView(params["month"]!),
    "GET /api/plans/p1/categories": () => ({
      groups: groups.map((g) => ({
        id: g.id,
        name: g.name,
        system: null,
        hidden: g.hidden,
        categories: g.categories.map((c) => ({
          id: c.id,
          groupId: g.id,
          name: c.name,
          role: "spending",
          hidden: c.hidden ?? false,
          monthlyTarget: c.monthlyTarget ?? null,
        })),
      })) satisfies CategoryGroup[],
    }),
    "GET /api/plans/p1/reports/spending": () => ({ rows: [] }),
    "GET /api/plans/p1/reports/lines": () => ({ lines: [], more: false }),
    "PUT /api/plans/p1/months/:month/assigned/:categoryId": ({ params, body }: Asked) => {
      assign(params["month"]!, params["categoryId"]!, (body as { amount: number }).amount);
      return changed("Assigned.");
    },
    "POST /api/plans/p1/months/:month/assigned": ({ params, body }: Asked) => {
      for (const a of (body as { amounts: { categoryId: string; amount: number }[] }).amounts)
        assign(params["month"]!, a.categoryId, a.amount);
      return changed("Assigned.");
    },
    "PATCH /api/plans/p1/groups/:groupId": ({ params, body }: Asked) => {
      Object.assign(
        groups.find((g) => g.id === params["groupId"])!,
        body,
      );
      return changed("Changed the group.");
    },
    "PATCH /api/plans/p1/categories/:categoryId": ({ params, body }: Asked) => {
      for (const g of groups)
        g.categories = g.categories.map((c) => (c.id === params["categoryId"] ? { ...c, ...(body as object) } : c));
      return changed("Changed the category.");
    },
    "POST /api/plans/p1/months/:month/moves": ({ params, body }: Asked) => {
      const { fromCategoryId, toCategoryId, amount } = body as {
        fromCategoryId: string;
        toCategoryId: string;
        amount: number;
      };
      const month = params["month"]!;
      assign(month, fromCategoryId, assignedIn(month, fromCategoryId) - amount);
      assign(month, toCategoryId, assignedIn(month, toCategoryId) + amount);
      return changed("Moved.");
    },
    "POST /api/plans/p1/categories": ({ body }: Asked) => {
      const { groupId, name } = body as { groupId: string; name: string };
      groups.find((g) => g.id === groupId)!.categories.push({ id: `added-${++added}`, name });
      return changed(`Added ${name}.`);
    },
    "DELETE /api/plans/p1/categories/:categoryId": ({ params }: Asked) => {
      for (const g of groups) g.categories = g.categories.filter((c) => c.id !== params["categoryId"]);
      return changed("Deleted.");
    },
  };
  return { answers, groups };
}
