/** What every end-to-end test starts with: someone signed in, and a plan of their own. Everything is made up. */
import { hc, parseResponse } from "hono/client";
import { test as base, expect, type Page, type Request as PageRequest } from "playwright/test";
import { parseOfx } from "../src/domain/bank/file";
import { DEFAULT_TIME_ZONE, todayIn } from "../src/domain/months";
import type { AppType } from "../src/worker/app";

export { expect };

export const today = todayIn(DEFAULT_TIME_ZONE, Date.now());

export interface TestPlan {
  id: string;
  name: string;
  /** Chequing, opened with $1,000.00. */
  accountId: string;
  groceries: string;
  diningOut: string;
}

type Api = ReturnType<typeof hc<AppType>>["api"];

export interface Allot {
  /** Calls the API as the person signed in on the page. */
  api: Api;
  /** The routes under one plan. */
  planApi: Api["plans"][":planId"];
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
  .map(
    ([amount, id, name]) =>
      `<STMTTRN><TRNTYPE>OTHER<DTPOSTED>${today.replaceAll("-", "")}<TRNAMT>${amount}<FITID>${id}<NAME>${name}</STMTTRN>`,
  )
  .join("\n")}
</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;

async function signedIn(page: Page, baseURL: string): Promise<Allot> {
  const { api } = hc<AppType>(baseURL, {
    headers: { Origin: baseURL },
    // Sent by Playwright, so that it carries the page's cookies.
    fetch: async (input: string | URL | Request, init?: RequestInit) => {
      const answer = await page.request.fetch(input as string, {
        method: init?.method,
        headers: Object.fromEntries(new Headers(init?.headers)),
        data: init?.body,
      });
      // As a list, because `headers()` joins two cookies in a way `Response` refuses.
      const headers = answer.headersArray().map(({ name, value }): [string, string] => [name, value]);
      return new Response(new Uint8Array(await answer.body()), {
        status: answer.status(),
        statusText: answer.statusText(),
        headers,
      });
    },
  });
  const planApi = api.plans[":planId"];
  const { users } = await parseResponse(api.dev.users.$get());
  await parseResponse(api.dev["sign-in"].$post({ json: { userId: users.find((u) => u.name === "Sam")!.id } }));

  return {
    api,
    planApi,
    async newPlan(personName) {
      const name = `${personName}'s plan ${Math.random().toString(36).slice(2, 7)}`;
      const { plan } = await parseResponse(api.plans.$post({ json: { name, personName, currency: "CAD" } }));
      const param = { planId: plan.id };
      const category = async (name: string) =>
        (await parseResponse(planApi.categories.$post({ param, json: { groupId, name } }))).value.id;
      const accountId = (
        await parseResponse(
          planApi.accounts.$post({
            param,
            json: { name: "Chequing", kind: "chequing", startingBalance: 1000_00, date: today },
          }),
        )
      ).value.id;
      const groupId = (await parseResponse(planApi.groups.$post({ param, json: { name: "Everyday" } }))).value.id;
      const groceries = await category("Groceries");
      const diningOut = await category("Dining out");
      return { id: plan.id, name, accountId, groceries, diningOut };
    },
    async spend(plan, payee, dollars, categoryId) {
      const json = {
        accountId: plan.accountId,
        date: today,
        payee,
        lines: [{ categoryId, amount: -Math.round(dollars * 100) }],
      };
      await parseResponse(planApi.transactions.$post({ param: { planId: plan.id }, json }));
    },
  };
}

/** Gives one of the statement's two shops a history, for a suggested category; the other needs one. It spends nothing. */
export const shopBefore = (allot: Allot, plan: TestPlan) => allot.spend(plan, "Save On Foods", 0, plan.groceries);

/** Puts the statement's three transactions in the plan's account, waiting to be approved. */
export async function importStatement(allot: Allot, plan: TestPlan) {
  await shopBefore(allot, plan);
  const [account] = parseOfx(statement, "CAD");
  await parseResponse(
    allot.planApi.import.file.$post({
      param: { planId: plan.id },
      json: { accountId: plan.accountId, transactions: account!.file.transactions },
    }),
  );
}

/** Robin's plan and Jamie's, which share expenses. */
export async function pairedPlans(allot: Allot) {
  const mine = await allot.newPlan("Robin");
  const theirs = await allot.newPlan("Jamie");
  await parseResponse(allot.api.sharing.pairs.$post({ json: { planAId: mine.id, planBId: theirs.id } }));
  return { mine, theirs };
}

/** A shared category. They belong to the household, so its name has the plan's ID, to be the test's own. */
export async function newSharedCategory(allot: Allot, plan: TestPlan, label: string) {
  const name = `${label} ${plan.id.slice(-5)}`;
  const { sharedCategories } = await parseResponse(allot.api.sharing.categories.$post({ json: { names: [name] } }));
  return { id: sharedCategories.find((c) => c.name === name)!.id, name };
}

/** How long nothing may load before the page counts as settled: enough for an answer to be drawn, and to ask for more. */
const QUIET_MS = 100;

/**
 * Follows what the page loads, from before it's opened. The answer waits until everything has loaded, like
 * Playwright's "networkidle", which waits for half a second of quiet each time.
 */
export function followLoading(page: Page): () => Promise<void> {
  const loading = new Set<PageRequest>();
  let changedAt = Date.now();
  page.on("request", (request) => {
    // Opening another page drops what the last one was still loading.
    if (request.isNavigationRequest()) loading.clear();
    loading.add(request);
    changedAt = Date.now();
  });
  const done = (request: PageRequest) => {
    loading.delete(request);
    changedAt = Date.now();
  };
  page.on("requestfinished", done);
  page.on("requestfailed", done);
  return () =>
    expect
      .poll(() => (Date.now() - changedAt < QUIET_MS ? ["just loaded"] : [...loading].map((r) => r.url())), {
        message: "what the page is still loading",
        intervals: [25],
      })
      .toEqual([]);
}

export const test = base.extend<{ allot: Allot }>({
  allot: async ({ page, baseURL }, use) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    // React Aria's warning about a control without a name. It repeats on every render, so it's kept once.
    page.on("console", (message) => {
      const text = message.text();
      if (message.type() === "warning" && text.includes("aria-label") && !errors.includes(text)) errors.push(text);
    });
    await use(await signedIn(page, baseURL!));
    expect(errors, "errors on the page").toEqual([]);
  },
});
