/** Old figures dim, but not for a quick load, and with `amounts` only the amounts do. */
import { expect, test } from "vitest";
import { render } from "vitest-browser-react";
import { cents } from "../../domain/money";
import { PlanSettingsContext } from "../lib/planSettings";
import { Dims, DIMS_AFTER_MS } from "./Dims";
import { Money } from "./Money";

const Harness = ({ old, amounts = false }: { old: boolean; amounts?: boolean }) => (
  <PlanSettingsContext value={{ currency: "CAD", timeZone: "America/Vancouver" }}>
    <Dims old={old} amounts={amounts}>
      <p>
        <span>Groceries</span> <Money amount={cents(300_00)} />
      </p>
    </Dims>
  </PlanSettingsContext>
);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("dims once the wait is over, and stops as soon as the new figures are there", async () => {
  const screen = await render(<Harness old={false} />);
  const block = screen.getByRole("paragraph").element().parentElement!;
  await screen.rerender(<Harness old />);
  expect(block).not.toHaveClass("opacity-60");
  await expect.element(block).toHaveClass("opacity-60");
  await screen.rerender(<Harness old={false} />);
  expect(block).not.toHaveClass("opacity-60");
});

test("a quick load doesn't dim anything", async () => {
  const screen = await render(<Harness old />);
  const block = screen.getByRole("paragraph").element().parentElement!;
  await screen.rerender(<Harness old={false} />);
  await pause(DIMS_AFTER_MS + 100);
  expect(block).not.toHaveClass("opacity-60");
});

test("dims only the amounts, and leaves the names", async () => {
  const screen = await render(<Harness old amounts />);
  const amount = screen.getByText("$300.00", { exact: true });
  await expect.element(amount).toHaveClass("opacity-60");
  expect(getComputedStyle(screen.getByText("Groceries").element()).opacity).toBe("1");
});
