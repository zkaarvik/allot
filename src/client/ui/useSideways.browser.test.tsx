/** A table and its headings scrolling sideways together, with real layout and scroll events. */
import { expect, test } from "vitest";
import { render } from "vitest-browser-react";
import "../styles.css";
import { useSideways } from "./useSideways";

function Table({ width }: { width: number }) {
  const { head, body } = useSideways("table");
  return (
    <div style={{ width: 300 }}>
      <div ref={head} data-testid="head" style={{ overflowX: "auto" }}>
        <div style={{ width, height: 20 }} />
      </div>
      <div ref={body} data-testid="body" style={{ overflowX: "auto" }}>
        <div style={{ width, height: 20 }} />
      </div>
    </div>
  );
}

test("each follows the other, and both are marked once they've moved", async () => {
  const screen = await render(<Table width={500} />);
  const head = screen.getByTestId("head").element();
  const body = screen.getByTestId("body").element();
  await expect.element(screen.getByTestId("body")).toHaveAttribute("data-more");
  expect(body.hasAttribute("data-scrolled")).toBe(false);

  body.scrollLeft = 80;
  await expect.poll(() => head.scrollLeft).toBe(80);
  await expect.element(screen.getByTestId("head")).toHaveAttribute("data-scrolled");

  head.scrollLeft = 200;
  await expect.poll(() => body.scrollLeft).toBe(200);
  await expect.element(screen.getByTestId("body")).not.toHaveAttribute("data-more");
});

test("with room for all of it, nothing is marked", async () => {
  const screen = await render(<Table width={300} />);
  await expect.element(screen.getByTestId("body")).not.toHaveAttribute("data-more");
  await expect.element(screen.getByTestId("body")).not.toHaveAttribute("data-scrolled");
});
