/** The banner about a backup that failed, with the API played by the test. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { afterEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { backupsQuery } from "../lib/backups";
import { setConnection } from "../lib/connection";
import "../styles.css";
import { BackupBanner } from "./BackupBanner";

afterEach(() => {
  vi.unstubAllGlobals();
  setConnection("online");
});

/** Shows the banner with this problem, until a new backup starts. Gives the requests made. */
async function setUp(problem: "failed" | null, client = new QueryClient()) {
  let status = { setUp: true, running: false, problem, last: null, nextAt: Date.now() + 86_400_000 };
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    asked.push(`${method} ${new URL(input instanceof Request ? input.url : input, location.href).pathname}`);
    if (method === "GET") return Response.json(status);
    status = { ...status, running: true, problem: null };
    return Response.json({ backup: "2026-12-27T1100Z" });
  });
  // Only for the link: the app's own routes would bring every screen.
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <>
          <p>The screen</p>
          <BackupBanner planId="p1" />
        </>
      ),
      notFoundComponent: () => null,
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  await expect.element(page.getByText("The screen")).toBeVisible();
  await vi.waitFor(() => expect(client.getQueryData(backupsQuery.queryKey)).toEqual(status));
  return asked;
}

const banner = () => page.getByRole("region", { name: "Backup problem" });

test("a failed backup shows, with the way to Settings, until another one starts", async () => {
  const asked = await setUp("failed");
  await expect.element(banner()).toMatchTextContent(/The last backup didn't finish\./);
  await expect
    .element(banner().getByRole("link", { name: "See backups" }))
    .toHaveAttribute("href", "/plans/p1/settings/backups");

  await userEvent.click(banner().getByRole("button", { name: "Back up now" }));
  await expect.element(banner()).not.toBeInTheDocument();
  expect(asked).toEqual(["GET /api/backups", "POST /api/backups", "GET /api/backups"]);
});

test("nothing shows without a problem", async () => {
  await setUp(null);
  await expect.element(banner()).not.toBeInTheDocument();
});

test("it goes while Allot is offline, when a backup can't be started", async () => {
  const client = new QueryClient();
  await setUp("failed", client);
  await expect.element(banner()).toBeVisible();
  setConnection("offline");
  await expect.element(banner()).not.toBeInTheDocument();
  // Or the bar across the top would say part of the screen isn't saved.
  expect(client.getQueryCache().find({ queryKey: backupsQuery.queryKey })?.isActive()).toBe(false);
});
