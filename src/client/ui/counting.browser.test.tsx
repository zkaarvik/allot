/** Amounts that count to a new value: they must always end on it, and never count from one month to another. */
import { expect, test } from "vitest";
import { render } from "vitest-browser-react";
import { cents } from "../../domain/money";
import { PlanSettingsContext } from "../lib/planSettings";
import { CountedMoney, CountingScope } from "./counting";

const Harness = ({ scope, amount, still }: { scope: string; amount: number; still?: boolean }) => (
  <PlanSettingsContext value={{ currency: "CAD", timeZone: "America/Vancouver" }}>
    <CountingScope value={scope}>
      <p data-testid="amount">
        <CountedMoney amount={cents(amount)} still={still} />
      </p>
    </CountingScope>
  </PlanSettingsContext>
);

test("counts to the new amount in the same month, also when it changes on the way", async () => {
  const screen = await render(<Harness scope="2026-12" amount={41200} />);
  const text = () => screen.getByTestId("amount").element().textContent;
  await screen.rerender(<Harness scope="2026-12" amount={0} />);
  expect(text()).not.toBe("$0.00");
  await screen.rerender(<Harness scope="2026-12" amount={10000} />);
  await expect.element(screen.getByTestId("amount")).toMatchTextContent("$100.00");
});

test("shows another month's amount, or one that's still, at once", async () => {
  const screen = await render(<Harness scope="2026-12" amount={41200} />);
  const text = () => screen.getByTestId("amount").element().textContent;
  await screen.rerender(<Harness scope="2027-01" amount={500} />);
  expect(text()).toBe("$5.00");
  await screen.rerender(<Harness scope="2027-01" amount={900} still />);
  expect(text()).toBe("$9.00");
});
