/** The bar for a new version: selecting Reload must show at once that it's happening. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { reloadToUpdate } from "../lib/appUpdate";
import { StatusBar } from "./StatusBar";

vi.mock("../lib/appUpdate", () => ({ useUpdateReady: () => true, reloadToUpdate: vi.fn() }));

test("Reload says it's reloading until the page goes, and can't be selected again", async () => {
  const screen = await render(
    <QueryClientProvider client={new QueryClient()}>
      <StatusBar />
    </QueryClientProvider>,
  );
  await screen.getByRole("button", { name: "Reload", exact: true }).click();
  await expect.element(screen.getByRole("button", { name: "Reloading…" })).toBeDisabled();
  expect(reloadToUpdate).toHaveBeenCalledOnce();
});
