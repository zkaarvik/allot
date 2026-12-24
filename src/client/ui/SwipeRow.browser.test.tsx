/** Swiping a row, with real pointer events and layout: what counts as a swipe, a tap and a scroll. */
import { expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import "../styles.css";
import { Button } from "./Button";
import { SWIPE_DISTANCE, SwipeRow } from "./SwipeRow";

async function setUp(disabled = false) {
  const calls = { right: vi.fn(), left: vi.fn(), press: vi.fn(), tap: vi.fn() };
  await render(
    <SwipeRow
      disabled={disabled}
      right={{ label: "Approve", tone: "approve", onSwipe: calls.right }}
      left={{ label: "Details", tone: "plain", onSwipe: calls.left }}
    >
      <button type="button" onClick={calls.tap}>
        Costco
      </button>
      <Button onPress={calls.press}>Approve Costco</Button>
    </SwipeRow>,
  );
  return calls;
}

/** A finger down on an element, moved in steps, and lifted, with the click a browser sends after a tap. */
function drag(target: Element, dx: number, dy = 0) {
  const box = target.getBoundingClientRect();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const send = (type: string, step: number) =>
    target.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        pointerType: "touch",
        isPrimary: true,
        button: 0,
        clientX: x + dx * step,
        clientY: y + dy * step,
      }),
    );
  // Made-up pointers can't be captured, and React Aria and the row both try.
  Element.prototype.setPointerCapture = () => {};
  send("pointerdown", 0);
  for (const step of [0.25, 0.5, 0.75, 1]) send("pointermove", step);
  send("pointerup", 1);
  target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
}

const payee = () => page.getByRole("button", { name: "Costco", exact: true }).element();

test("a swipe right or left does that side's action, and isn't a tap", async () => {
  const calls = await setUp();
  drag(payee(), SWIPE_DISTANCE + 10);
  expect(calls.right).toHaveBeenCalledTimes(1);
  drag(payee(), -SWIPE_DISTANCE - 10);
  expect(calls.left).toHaveBeenCalledTimes(1);
  expect(calls.tap).not.toHaveBeenCalled();
});

test("a short swipe does nothing", async () => {
  const calls = await setUp();
  drag(payee(), SWIPE_DISTANCE - 20);
  expect(calls.right).not.toHaveBeenCalled();
  expect(calls.tap).not.toHaveBeenCalled();
});

test("scrolling up or down isn't a swipe", async () => {
  const calls = await setUp();
  drag(payee(), SWIPE_DISTANCE + 10, 400);
  expect(calls.right).not.toHaveBeenCalled();
});

test("a tap still reaches the row, also after a swipe", async () => {
  const calls = await setUp();
  drag(payee(), SWIPE_DISTANCE + 10);
  drag(payee(), 0);
  expect(calls.tap).toHaveBeenCalledTimes(1);
});

test("a swipe that starts on the Approve button approves once", async () => {
  const calls = await setUp();
  drag(page.getByRole("button", { name: "Approve Costco" }).element(), SWIPE_DISTANCE + 10);
  expect(calls.right).toHaveBeenCalledTimes(1);
  expect(calls.press).not.toHaveBeenCalled();
});

test("turned off, a swipe does nothing", async () => {
  const calls = await setUp(true);
  drag(payee(), SWIPE_DISTANCE + 10);
  expect(calls.right).not.toHaveBeenCalled();
});
