/** What has the keyboard focus shows an outline, with the app's real styles. */
import { ListBox, ListBoxItem } from "react-aria-components";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import "../styles.css";
import { itemClass } from "./fieldStyles";
import { MoreButton } from "./MoreButton";

const outline = (element: Element) => getComputedStyle(element).outlineStyle;

test("a button reached with Tab shows its outline, and one that's clicked doesn't", async () => {
  await render(
    <>
      <MoreButton label="More for Groceries" />
      <MoreButton label="More for Rent" />
    </>,
  );
  const groceries = page.getByRole("button", { name: "More for Groceries" });
  const rent = page.getByRole("button", { name: "More for Rent" });

  await userEvent.click(groceries);
  await expect.element(groceries).toHaveFocus();
  expect(outline(groceries.element())).toBe("none");

  await userEvent.keyboard("{Tab}");
  await expect.element(rent).toHaveFocus();
  expect(outline(rent.element())).toBe("solid");
  expect(outline(groceries.element())).toBe("none");
});

test("an item reached in a list shows its outline, and the list around it doesn't", async () => {
  await render(
    <ListBox aria-label="Categories" className="outline-none">
      <ListBoxItem className={itemClass}>Groceries</ListBoxItem>
    </ListBox>,
  );
  await userEvent.keyboard("{Tab}");
  const item = page.getByRole("option", { name: "Groceries" });
  await expect.element(item).toHaveFocus();
  expect(outline(item.element())).toBe("solid");
  expect(outline(page.getByRole("listbox").element())).toBe("none");
});

test("a heading that only takes the focus for a screen reader shows none", async () => {
  await render(
    <h1 tabIndex={-1} className="outline-none">
      Import
    </h1>,
  );
  const heading = page.getByRole("heading").element() as HTMLElement;
  await userEvent.keyboard("{Tab}");
  heading.focus();
  expect(document.activeElement).toBe(heading);
  expect(outline(heading)).toBe("none");
});
