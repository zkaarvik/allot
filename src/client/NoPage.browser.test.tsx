/** The page for an address Allot doesn't know, in a few routes laid out like the app's. */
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
import "./styles.css";

/** Opens an address. The app's own routes would bring every screen. */
async function open(address: string) {
  const root = createRootRoute();
  const plan = createRoute({ getParentRoute: () => root, path: "/plans/$planId", component: Outlet });
  // As in the app, an address in a plan that no other route has is taken for a month.
  const month = createRoute({
    getParentRoute: () => plan,
    path: "/$month",
    beforeLoad: () => {
      throw notFound();
    },
    notFoundComponent: NoPage,
  });
  const reports = createRoute({ getParentRoute: () => plan, path: "/reports" });
  const accounts = createRoute({
    getParentRoute: () => plan,
    path: "/accounts",
    component: () => (
      <main>
        <Outlet />
      </main>
    ),
  });
  const account = createRoute({ getParentRoute: () => accounts, path: "/$accountId" });
  const router = createRouter({
    routeTree: root.addChildren([plan.addChildren([month, reports, accounts.addChildren([account])])]),
    history: createMemoryHistory({ initialEntries: [address] }),
    defaultNotFoundComponent: NoPage,
  });
  await render(<RouterProvider router={router as never} />);
}

test.each([
  ["/nonsense", 1280, "/"],
  ["/plans/p1/rules", 1280, "/plans/p1"],
  ["/plans/p1/rules", 390, "/plans/p1/accounts"],
  ["/plans/p1/reports/x", 1280, "/plans/p1"],
  ["/plans/p1/accounts/x/y", 1280, "/plans/p1"],
])("%s at %i px says the page wasn't found, with a link home in the same plan", async (address, width, home) => {
  await page.viewport(width, 800);
  await open(address);
  // One <main>, whether the page brings it or the screens around it do.
  const main = page.getByRole("main");
  await expect.element(main.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await expect.element(main.getByRole("link", { name: "Go home" })).toHaveAttribute("href", home);
  expect(document.title).toBe("Page not found · Allot");
});
