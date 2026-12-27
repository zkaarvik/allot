/** Where the toast goes on a phone while a sheet is open, with real layout: never over the sheet's title. */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import "../styles.css";
import { dismissToast, showToast } from "../lib/toast";
import { sheetFooter, Surface, SurfaceTitle } from "./Surface";
import { Toaster } from "./Toaster";

beforeEach(() => page.viewport(412, 839));
afterEach(() => dismissToast());

const onClose = vi.fn();
const sheet = (tall: boolean, footer: boolean) => (
  <>
    <Toaster />
    <Surface open={{ is: true, onClose }} tall={tall}>
      <SurfaceTitle>Choose a category</SurfaceTitle>
      <p>Groceries</p>
      {footer && <div className={`mt-auto ${sheetFooter}`}>Save and approve</div>}
    </Surface>
  </>
);

const box = (element: Element) => element.getBoundingClientRect();
const toast = () => box(document.querySelector('[aria-label="Close the message"]')!.parentElement!);
const title = () => box(document.querySelector(".app-dialog h2")!);

test("over a tall sheet, the toast is above its buttons, also when they come later", async () => {
  showToast({ message: "Approved −$8.25 at Costco", undo: () => {} });
  const screen = await render(sheet(true, false));
  await expect.poll(() => toast().top - title().bottom).toBeGreaterThan(0);
  expect(toast().bottom).toBeLessThanOrEqual(839);

  await screen.rerender(sheet(true, true));
  const footer = () => box(document.querySelector(".sheet-footer")!);
  // Once the sheet has slid in.
  await expect.poll(() => Math.round(footer().top - toast().bottom)).toBe(12);
});

test("with room above a short sheet, the toast stays at the top, off the sheet", async () => {
  await render(sheet(false, true));
  showToast({ message: "Added −$8.25 in Chequing" });
  await expect.poll(() => document.querySelector('[aria-label="Close the message"]')).not.toBeNull();
  await expect.poll(() => toast().top).toBeLessThan(40);
  expect(toast().bottom).toBeLessThan(box(document.querySelector(".app-dialog")!.firstElementChild!).top);
});

test("Undo works while a sheet is open, and leaves it open", async () => {
  const undo = vi.fn();
  showToast({ message: "Approved −$8.25 at Costco", undo });
  const screen = await render(sheet(true, true));
  await screen.getByRole("button", { name: "Undo" }).click();
  expect(undo).toHaveBeenCalledOnce();
  expect(onClose).not.toHaveBeenCalled();
});

test("while a rule is offered, the toast is at the top, and still off a tall sheet's title", async () => {
  showToast({ message: "Approved −$8.25 at Costco", undo: () => {} });
  const screen = await render(
    <>
      <Toaster />
      <div className="rule-offer" />
    </>,
  );
  await expect.poll(() => toast().top).toBeLessThan(40);

  await screen.rerender(
    <>
      <div className="rule-offer" />
      {sheet(true, true)}
    </>,
  );
  await expect.poll(() => toast().top - title().bottom).toBeGreaterThan(0);
});
