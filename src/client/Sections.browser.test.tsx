/** The sections' links: each returns to where it was left, and the open one goes to its start. */
import { useLocation } from "@tanstack/react-router";
import { beforeEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { PlanMenu } from "./PlanMenu";
import { RememberPlace } from "./RememberPlace";
import { type Section, Sections } from "./Sections";
import { showScreen } from "./test/screen";

beforeEach(() => page.viewport(1280, 900));

function Screen() {
  const section = useLocation({ select: (l) => l.pathname }).split("/")[3];
  const on: Section = section === "accounts" || section === "reports" || section === "activity" ? section : "plan";
  return (
    <>
      <RememberPlace />
      <Sections planId="p1" on={on} toApprove={0} toShare={null} layout="stacked" className="" />
    </>
  );
}

const open = (name: string) => userEvent.click(page.getByRole("link", { name }));

test("each section returns to where it was left, and its open tab goes to its start", async () => {
  // Left before the page was opened again.
  localStorage.setItem(
    "allot-last-place:p1",
    JSON.stringify({ accounts: { accountId: "a1" }, reports: { report: "net-worth", range: "12-months" } }),
  );
  const { address } = await showScreen(Screen, { at: "/2026-01", answers: {} });
  await open("Accounts");
  await expect.poll(address).toBe("/plans/p1/accounts/a1");
  await open("Reports");
  await expect.poll(address).toContain("report=net-worth");
  await open("Plan");
  await expect.poll(address).toBe("/plans/p1/2026-01");

  // The open one's start is then where it was left.
  await open("Plan");
  await expect.poll(address).toBe("/plans/p1");
  await open("Accounts");
  await expect.poll(address).toBe("/plans/p1/accounts/a1");
  await open("Accounts");
  await expect.poll(address).toBe("/plans/p1/accounts");
  await open("Activity");
  await open("Accounts");
  await expect.poll(address).toBe("/plans/p1/accounts");
});

test("another plan opens on the same section, at the account it was left at", async () => {
  localStorage.setItem("allot-last-place:p2", JSON.stringify({ accounts: { accountId: "b7" } }));
  const plans = [
    { id: "p1", name: "Robin's plan", personName: "Robin" },
    { id: "p2", name: "Jamie's plan", personName: "Jamie" },
  ];
  await showScreen(() => <PlanMenu planId="p1" plans={plans} label="Plans" />, { at: "/accounts/a1", answers: {} });
  await userEvent.click(page.getByRole("button", { name: "Robin's plan" }));
  await expect
    .element(page.getByRole("menuitem", { name: "Jamie's plan" }))
    .toHaveAttribute("href", "/plans/p2/accounts/b7");
});
