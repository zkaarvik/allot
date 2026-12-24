/** A long wait has to look alive: the clock runs, and what it says changes as the wait gets long. */
import { expect, test } from "vitest";
import { render } from "vitest-browser-react";
import { readStages, uploadStageOf, uploadStages } from "./stages";
import { WorkProgress } from "./WorkProgress";

test("counts the time, and says so when YNAB is slow", async () => {
  const wait = (minutes: number) => (
    <WorkProgress
      id="reading"
      title="Reading Household"
      stages={readStages({ stage: "waiting" }, false)}
      at="waiting"
      startedAt={Date.now() - minutes * 60_000}
    />
  );
  const screen = await render(wait(0));
  await expect.element(screen.getByText("A long history can take a minute or two.")).toBeVisible();
  await expect.element(screen.getByText("Time so far: 0:01")).toBeVisible();
  await screen.rerender(wait(2));
  await expect.element(screen.getByText(/^Still waiting/)).toBeVisible();
  await screen.rerender(wait(4));
  await expect.element(screen.getByText(/^Slower than usual/)).toBeVisible();
  await expect.element(screen.getByRole("status")).toMatchTextContent("Wait for YNAB to prepare your history");
});

test("marks the stage it's at, with how much of it is done", async () => {
  const progress = {
    done: 50,
    total: 100,
    stage: "transactions",
    transactions: { done: 4200, total: 10310 },
  } as const;
  const screen = await render(
    <WorkProgress
      id="importing"
      title="Importing"
      stages={uploadStages(progress)}
      at={uploadStageOf(progress)}
      startedAt={Date.now()}
    />,
  );
  const now = screen.getByRole("listitem").filter({ hasText: "4,200 of 10,310 transactions" });
  await expect.element(now).toHaveAttribute("aria-current", "step");
  await expect.element(screen.getByText("Get the plan ready, finished")).toBeVisible();
});
