/** The register's search and filters: when what's typed is searched for, and when an amount applies. */
import { useState } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { PlanSettingsContext } from "../lib/planSettings";
import type { RegisterFilters } from "../lib/registerFilters";
import "../styles.css";
import { FilterBar } from "./FilterBar";

beforeEach(() => page.viewport(1000, 800));

/** Longer than the search waits after the last letter. */
const PAUSE_MS = 700;

/** The bar over filters kept as the address keeps them. Gives each change it made. */
async function setUp(start: RegisterFilters = {}) {
  const changed = vi.fn<(change: RegisterFilters) => void>();
  function Harness() {
    const [filters, setFilters] = useState(start);
    return (
      <PlanSettingsContext.Provider value={{ currency: "CAD", timeZone: "America/Vancouver" }}>
        <FilterBar
          accountId="a1"
          accounts={[]}
          groups={[]}
          today="2026-12-14"
          sharing={false}
          filters={filters}
          onChange={(change) => {
            changed(change);
            setFilters((now) => ({ ...now, ...change }));
            return true;
          }}
        />
      </PlanSettingsContext.Provider>
    );
  }
  await render(<Harness />);
  return changed;
}

const search = () => page.getByRole("searchbox", { name: "Search the transactions" });
const amount = (label: string) => page.getByRole("textbox", { name: label });
const pause = () => new Promise((resolve) => setTimeout(resolve, PAUSE_MS));

test("a search runs once typing pauses, not at each letter", async () => {
  const changed = await setUp();
  await userEvent.click(search());
  await userEvent.keyboard("cost");
  expect(changed).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(changed).toHaveBeenCalled());
  expect(changed.mock.calls).toEqual([[{ q: "cost" }]]);
});

test("one letter waits for Enter", async () => {
  const changed = await setUp();
  await userEvent.click(search());
  await userEvent.keyboard("z");
  await pause();
  expect(changed).not.toHaveBeenCalled();
  await expect.element(search()).toHaveValue("z");
  await userEvent.keyboard("{Enter}");
  expect(changed.mock.calls).toEqual([[{ q: "z" }]]);
});

test("emptying the search shows everything again", async () => {
  const changed = await setUp({ q: "costco" });
  await expect.element(search()).toHaveValue("costco");
  await userEvent.click(page.getByRole("button", { name: "Empty the search" }));
  await expect.element(search()).toHaveValue("");
  await vi.waitFor(() => expect(changed.mock.calls).toEqual([[{ q: undefined }]]));
});

test("an amount applies with Enter or on leaving its field, once each", async () => {
  const changed = await setUp();
  await userEvent.click(page.getByRole("button", { name: "Filters", exact: true }));
  await userEvent.click(amount("Smallest amount"));
  await userEvent.keyboard("100");
  expect(changed).not.toHaveBeenCalled();
  await userEvent.keyboard("{Enter}");
  expect(changed.mock.calls).toEqual([[{ min: 100_00 }]]);

  await userEvent.click(amount("Largest amount"));
  await userEvent.keyboard("500{Tab}");
  expect(changed.mock.calls).toEqual([[{ min: 100_00 }], [{ max: 500_00 }]]);
  // Both ends are one filter.
  await expect.element(page.getByRole("button", { name: "Filters (1)" })).toBeVisible();
});

test.each([
  ["lots", '"lots" isn\'t an amount. Type one such as 12.50.'],
  ["99999999999999", '"99999999999999" is too large. Type one such as 12.50.'],
])("%s is said to be wrong, and changes nothing", async (text, problem) => {
  const changed = await setUp();
  await userEvent.click(page.getByRole("button", { name: "Filters", exact: true }));
  await userEvent.click(amount("Smallest amount"));
  await userEvent.keyboard(`${text}{Enter}`);
  await expect.element(page.getByRole("alert")).toMatchTextContent(problem);
  expect(changed).not.toHaveBeenCalled();
});
