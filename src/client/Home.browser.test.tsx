/** Which screen the home page opens on a phone, before and after setup is finished. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import type { meQuery } from "./lib/queries";
import { Route } from "./routes/index";
import { account } from "./test/screen";

type Me = Awaited<ReturnType<NonNullable<typeof meQuery.queryFn>>>;

const plan = { id: "p1", name: "Robin's plan", personName: "Robin", currency: "CAD", ynabUpdatedAt: null };
const me = (importing = false): Me => ({
  user: { id: "u1", name: "Robin", email: "robin@example.com" },
  household: { name: "", bankCountry: "CA", timeZone: "America/Vancouver", importDailyLimit: true },
  plans: [{ ...plan, importing }],
  defaultPlanId: "p1",
});
const chequing = { accounts: [account("a1", "Chequing")] };
const income = {
  id: "g0",
  name: "Income",
  system: "income",
  hidden: false,
  categories: [{ id: "c0", name: "Income" }],
};
const bills = { id: "g1", name: "Bills", system: null, hidden: false, categories: [{ id: "c1", name: "Rent" }] };

/** Opens the home page with these answers, one that's missing being refused, and gives the address it goes to. */
async function openHome(answers: Record<string, unknown>) {
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const { pathname } = new URL(input instanceof Request ? input.url : input, location.href);
    const answer = answers[pathname];
    return answer
      ? Response.json(answer)
      : Response.json({ error: { code: "internal", message: "No." } }, { status: 500 });
  });
  const root = createRootRoute({ component: Outlet });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "/", component: Route.options.component! }),
      createRoute({ getParentRoute: () => root, path: "/plans/$planId/$", component: () => null }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  await vi.waitFor(() => expect(router.state.location.pathname).not.toBe("/"));
  return router.state.location.pathname;
}

beforeEach(async () => page.viewport(412, 839));
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

test("a phone opens the plan until it has an account and a category, then its accounts", async () => {
  const [accounts, categories] = ["/api/plans/p1/accounts", "/api/plans/p1/categories"];
  expect(await openHome({ "/api/me": me(), [accounts]: chequing, [categories]: { groups: [income] } })).toBe(
    "/plans/p1",
  );
  expect(await openHome({ "/api/me": me(), [accounts]: { accounts: [] }, [categories]: { groups: [bills] } })).toBe(
    "/plans/p1",
  );
  expect(await openHome({ "/api/me": me(), [accounts]: chequing, [categories]: { groups: [income, bills] } })).toBe(
    "/plans/p1/accounts",
  );
});

test("a phone opens the accounts when what's there can't be read, or an import isn't finished", async () => {
  expect(await openHome({ "/api/me": me() })).toBe("/plans/p1/accounts");
  expect(await openHome({ "/api/me": me(true) })).toBe("/plans/p1/accounts");
});
