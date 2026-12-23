/** What every end-to-end test starts with: someone signed in, and a plan of their own. Everything is made up. */
import { test as base, expect, type Page } from "playwright/test";
import { parseOfx } from "../src/domain/bank/file";
import { DEFAULT_TIME_ZONE, todayIn } from "../src/domain/months";
import { APP_URL } from "./addresses";

export { expect };

export const today = todayIn(DEFAULT_TIME_ZONE, Date.now());

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface TestPlan {
  id: string;
  name: string;
  /** Chequing, opened with $1,000.00. */
  accountId: string;
  groceries: string;
  diningOut: string;
}

export interface Allot {
  api: (method: "GET" | "POST" | "PUT" | "PATCH", path: string, data?: unknown) => Promise<Json>;
  newPlan: (personName: string) => Promise<TestPlan>;
  spend: (plan: TestPlan, payee: string, dollars: number, categoryId: string) => Promise<void>;
}

/** A bank's statement: two purchases and a deposit. */
export const statement = `OFXHEADER:100
<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>CAD
<BANKACCTFROM><BANKID>0004<ACCTID>000014021<ACCTTYPE>CHECKING</BANKACCTFROM><BANKTRANLIST>
${[
  ["-42.17", "1", "SAVE ON FOODS #905"],
  ["-6.25", "2", "STARBUCKS 4553 VANCOUVER"],
  ["-18.40", "3", "SAVE ON FOODS #912"],
]
  .map(([amount, id, name]) => `<STMTTRN><TRNTYPE>OTHER<DTPOSTED>${today.replaceAll("-", "")}<TRNAMT>${amount}<FITID>${id}<NAME>${name}</STMTTRN>`)
  .join("\n")}
</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;

async function signedIn(page: Page): Promise<Allot> {
  const api: Allot["api"] = async (method, path, data) => {
    const response = await page.request.fetch(`/api${path}`, { method, data, headers: { Origin: APP_URL } });
    expect(response.ok(), `${method} ${path}: ${response.status()} ${await response.text()}`).toBe(true);
    return response.json();
  };
  const { users } = await api("GET", "/dev/users");
  await api("POST", "/dev/sign-in", { userId: users.find((u: Json) => u.name === "Sam").id });

  return {
    api,
    async newPlan(personName) {
      const name = `${personName}'s plan ${Math.random().toString(36).slice(2, 7)}`;
      const { plan } = await api("POST", "/plans", { name, personName, currency: "CAD" });
      const p = `/plans/${plan.id}`;
      const made = async (path: string, data: unknown): Promise<string> => (await api("POST", p + path, data)).value.id;
      const accountId = await made("/accounts", { name: "Chequing", kind: "chequing", startingBalance: 1000_00, date: today });
      const groupId = await made("/groups", { name: "Everyday" });
      const groceries = await made("/categories", { groupId, name: "Groceries" });
      const diningOut = await made("/categories", { groupId, name: "Dining out" });
      // Recognizes one of the statement's two shops; the other needs a category.
      await api("POST", `${p}/rules`, { match: "contains", pattern: "save on foods", payee: "Save-On-Foods", categoryId: groceries });
      return { id: plan.id, name, accountId, groceries, diningOut };
    },
    async spend(plan, payee, dollars, categoryId) {
      await api("POST", `/plans/${plan.id}/transactions`, { accountId: plan.accountId, date: today, payee, lines: [{ categoryId, amount: -Math.round(dollars * 100) }] });
    },
  };
}

/** Puts the statement's three transactions in the plan's account, waiting to be approved. */
export async function importStatement(allot: Allot, plan: TestPlan) {
  const [account] = parseOfx(statement, "CAD");
  await allot.api("POST", `/plans/${plan.id}/import/file`, { accountId: plan.accountId, transactions: account!.file.transactions });
}

/** Robin's plan and Jamie's, which share expenses. */
export async function pairedPlans(allot: Allot) {
  const mine = await allot.newPlan("Robin");
  const theirs = await allot.newPlan("Jamie");
  await allot.api("POST", "/sharing/pairs", { planAId: mine.id, planBId: theirs.id });
  return { mine, theirs };
}

/** A shared category. They belong to the household, so its name has the plan's ID, to be the test's own. */
export async function newSharedCategory(allot: Allot, plan: TestPlan, label: string) {
  const name = `${label} ${plan.id.slice(-5)}`;
  const { sharedCategories } = await allot.api("POST", "/sharing/categories", { names: [name] });
  return { id: sharedCategories.find((c: Json) => c.name === name).id as string, name };
}

export const test = base.extend<{ allot: Allot }>({
  allot: async ({ page }, use) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    // React Aria's warning about a control without a name. It repeats on every render, so it's kept once.
    page.on("console", (message) => {
      const text = message.text();
      if (message.type() === "warning" && text.includes("aria-label") && !errors.includes(text)) errors.push(text);
    });
    await use(await signedIn(page));
    expect(errors, "errors on the page").toEqual([]);
  },
});
