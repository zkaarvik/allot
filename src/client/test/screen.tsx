/**
 * Shows a whole screen in a component test, with the API played by the test. Answers are typed from the Worker's
 * routes, so one that changes there fails the typecheck here.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import type { InferResponseType } from "hono/client";
import type { ReactNode } from "react";
import { afterEach, expect, vi } from "vitest";
import { type Locator, page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { monthOf, todayIn } from "../../domain/months";
import type { PlanArea } from "../../domain/planAreas";
import type { ApprovalsPage } from "../lib/approvals";
import { setConnection } from "../lib/connection";
import type { AccountSummary, planApi, Written } from "../lib/plan";
import { PlanSettingsContext } from "../lib/planSettings";
import type { Sharing } from "../lib/sharing";
import "../styles.css";

const settings = { currency: "CAD", timeZone: "America/Vancouver" } as const;
export const today = todayIn(settings.timeZone, Date.now());
export const thisMonth = monthOf(today);

export interface Asked {
  params: Record<string, string>;
  query: URLSearchParams;
  body: unknown;
  /** Its idempotency key: the same on each try at one change. */
  key: string | null;
}
/** What the API answers, by method and path: "GET /api/plans/p1/months/:month". A `Response` is sent as it is. */
export type Answers = Record<string, (asked: Asked) => unknown>;

export const account = (id: string, name: string): AccountSummary => ({
  id,
  name,
  kind: "chequing",
  onBudget: true,
  closed: false,
  sort: 0,
  lastReconciledAt: null,
  balance: 1000_00,
  clearedBalance: 1000_00,
  toApprove: 0,
  bankFrom: null,
});

/** What a plan with one account and nothing else has. */
const nothingElse: Answers = {
  // Only in development, for the panel of the made-up bank.
  "GET /api/dev/fake": () => new Response(null, { status: 404 }),
  "GET /api/sharing": () =>
    ({ pairs: [], sharedCategories: [], mappings: [], settlementAccounts: {} }) satisfies Sharing,
  "GET /api/plans/p1/accounts": () => ({ accounts: [account("a1", "Chequing")] }),
  "GET /api/plans/p1/payees": () => ({ payees: [] }) satisfies InferResponseType<typeof planApi.payees.$get, 200>,
  "GET /api/plans/p1/connections": () => ({ connections: [], plaidLinks: { used: 0, limit: 10 } }),
  "GET /api/plans/p1/connections/providers": () => ({ providers: [] }),
  "GET /api/plans/p1/approvals": () =>
    ({ transactions: [], total: 0, nextCursor: null, vanished: [] }) satisfies ApprovalsPage,
  "GET /api/plans/p1/scheduled": () =>
    ({ due: 0, scheduled: [] }) satisfies InferResponseType<typeof planApi.scheduled.$get, 200>,
};

/** Requests the test had no answer for, which fail it once it ends. */
let unanswered: string[] = [];

let changes = 0;
/** The answer to a change, saying which parts of the plan it affects. */
export const written = (summary: string, affects: PlanArea[], action = "assign"): Written => ({
  activityId: `change-${++changes}`,
  summary,
  action,
  undoable: true,
  affects,
  register: null,
});

function find(answers: Answers, method: string, path: string) {
  for (const [route, answer] of Object.entries(answers)) {
    const [routeMethod, routePath] = route.split(" ") as [string, string];
    const names = [...routePath.matchAll(/:(\w+)/g)].map((m) => m[1]!);
    const found = new RegExp(`^${routePath.replace(/:\w+/g, "([^/]+)")}$`).exec(path);
    if (routeMethod === method && found)
      return { answer, params: Object.fromEntries(names.map((name, i) => [name, found[i + 1]!])) };
  }
  return null;
}

/**
 * Shows a screen of plan p1 at an address in it, such as "/2026-12". Gives the requests made, as "GET /api/me", and
 * the address that's open.
 */
export async function showScreen(Screen: () => ReactNode, { at, answers }: { at: string; answers: Answers }) {
  const all = { ...nothingElse, ...answers };
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname, searchParams } = new URL(input instanceof Request ? input.url : input, location.href);
    const request = `${init?.method ?? "GET"} ${pathname}`;
    asked.push(request);
    const found = find(all, init?.method ?? "GET", pathname);
    if (!found) {
      // Not thrown: the app would take that for having no connection.
      unanswered.push(request);
      return Response.json({ error: { code: "no_answer", message: `No answer for ${request}` } }, { status: 404 });
    }
    const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    const key = new Headers(init?.headers).get("Idempotency-Key");
    const answer = await found.answer({ params: found.params, query: searchParams, body, key });
    return answer instanceof Response ? answer : Response.json(answer);
  });
  // The app's own routes would bring every screen.
  const root = createRootRoute({ component: Outlet });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "/plans/$planId/$", component: Screen }),
    ]),
    history: createMemoryHistory({ initialEntries: [`/plans/p1${at}`] }),
  });
  // As in main.tsx, but without trying again.
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 60_000 }, mutations: { networkMode: "always" } },
  });
  await render(
    <QueryClientProvider client={client}>
      <PlanSettingsContext.Provider value={settings}>
        <RouterProvider router={router as never} />
      </PlanSettingsContext.Provider>
    </QueryClientProvider>,
  );
  return { asked, client, address: () => router.state.location.href };
}

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  setConnection("online");
  const missing = unanswered;
  unanswered = [];
  expect(missing, "requests the test has no answer for").toEqual([]);
});

export const button = (name: string | RegExp) => page.getByRole("button", { name, exact: true });

/** Presses a button by keyboard, once it's on. */
export async function press(target: Locator) {
  await vi.waitFor(
    () => {
      const element = target.element();
      if (!(element instanceof HTMLElement) || element.matches(":disabled")) throw new Error("It's still off.");
      element.focus();
    },
    // As long as `expect` waits in vitest.config.ts, which doesn't cover this.
    { timeout: 5000 },
  );
  await userEvent.keyboard("{Enter}");
}

/** Chooses from a menu by keyboard. */
export async function choose(menu: Locator, item: string) {
  await press(menu);
  await press(page.getByRole("menuitem", { name: item, exact: true }));
}
