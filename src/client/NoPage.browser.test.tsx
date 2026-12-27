/** Where an address Allot doesn't know leads, in a few routes laid out like the app's. */
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  notFound,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { NoPage } from "./NoPage";
import { Toaster } from "./ui/Toaster";
import "./styles.css";

/** Opens an address after the start page. The app's own routes would bring every screen. */
async function open(address: string) {
  const root = createRootRoute({
    component: () => (
      <>
        <Outlet />
        <Toaster />
      </>
    ),
  });
  const home = createRoute({ getParentRoute: () => root, path: "/", component: () => <p>Home</p> });
  const plan = createRoute({ getParentRoute: () => root, path: "/plans/$planId", component: Outlet });
  const thisMonth = createRoute({ getParentRoute: () => plan, path: "/", component: () => <p>This month</p> });
  const month = createRoute({
    getParentRoute: () => plan,
    path: "/$month",
    beforeLoad: () => {
      throw notFound();
    },
    notFoundComponent: NoPage,
  });
  const reports = createRoute({ getParentRoute: () => plan, path: "/reports" });
  const accounts = createRoute({ getParentRoute: () => plan, path: "/accounts", component: Outlet });
  const allAccounts = createRoute({ getParentRoute: () => accounts, path: "/", component: () => <p>All accounts</p> });
  const account = createRoute({ getParentRoute: () => accounts, path: "/$accountId" });
  const router = createRouter({
    routeTree: root.addChildren([
      home,
      plan.addChildren([thisMonth, month, reports, accounts.addChildren([allAccounts, account])]),
    ]),
    history: createMemoryHistory({ initialEntries: ["/", address] }),
    defaultNotFoundComponent: NoPage,
  });
  await render(<RouterProvider router={router as never} />);
  return router;
}

test.each([
  ["/nonsense", "/", "Home", "There's no page at that address."],
  ["/plans/p1/rules", "/plans/p1", "This month", "There's no page at that address, so the plan opened instead."],
  ["/plans/p1/reports/x", "/plans/p1", "This month", "There's no page at that address, so the plan opened instead."],
  [
    "/plans/p1/accounts/x/y",
    "/plans/p1/accounts",
    "All accounts",
    "There's no page at that address, so your accounts opened instead.",
  ],
])("%s opens %s and says why", async (address, to, screen, message) => {
  const router = await open(address);
  await expect.element(page.getByText(screen, { exact: true })).toBeVisible();
  await expect.element(page.getByRole("status")).toHaveTextContent(message);
  expect(router.state.location.pathname).toBe(to);
  // The address with no page is gone from the history, so Back doesn't return to it.
  expect(router.history.length).toBe(2);
});
