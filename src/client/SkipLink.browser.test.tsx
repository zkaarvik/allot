import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { CONTENT_ID, SkipLink } from "./SkipLink";
import "./styles.css";

test("the first stop goes past the sidebar to the content, and leaves the address alone", async () => {
  await render(
    <>
      <SkipLink />
      <button type="button">In the sidebar</button>
      <div id={CONTENT_ID}>
        <button type="button">In the content</button>
      </div>
    </>,
  );
  const link = page.getByRole("link", { name: "Skip to content" });
  const width = () => link.element().getBoundingClientRect().width;
  const address = location.href;
  expect(width()).toBe(1);

  await userEvent.keyboard("{Tab}");
  await expect.element(link).toHaveFocus();
  expect(width()).toBeGreaterThan(50);

  await userEvent.keyboard("{Enter}");
  const content = document.getElementById(CONTENT_ID);
  expect(document.activeElement).toBe(content);
  expect(width()).toBe(1);
  expect(location.href).toBe(address);

  await userEvent.keyboard("{Tab}");
  await expect.element(page.getByRole("button", { name: "In the content" })).toHaveFocus();
  // A click on an empty part of the screen shouldn't put the focus on all of it.
  expect(content?.hasAttribute("tabindex")).toBe(false);
});
