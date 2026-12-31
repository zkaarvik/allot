/** Where a line with a negative amount breaks, with real layout. */
import { expect, test } from "vitest";
import { render } from "vitest-browser-react";
import "../styles.css";
import { UnbrokenAmounts } from "./UnbrokenAmounts";

const text = "Changed the date of −$9.00 at Corner shop, with an adjustment of −$1,234.56";

/** How many lines each amount is on. */
function linesOf(sentence: Element) {
  const nodes = document.createTreeWalker(sentence, NodeFilter.SHOW_TEXT);
  const tops = new Map<string, Set<number>>();
  let amount = "";
  for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
    const letters = node.textContent!;
    for (let i = 0; i < letters.length; i++) {
      const c = letters[i];
      if (c === "−") amount = `amount ${tops.size + 1}`;
      else if (c === " ") amount = "";
      if (!amount) continue;
      const range = document.createRange();
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      tops.set(amount, (tops.get(amount) ?? new Set()).add(range.getBoundingClientRect().top));
    }
  }
  return [...tops.values()].map((t) => t.size);
}

test("a minus stays with its amount, however wide the line is", async () => {
  const screen = await render(
    <p>
      <UnbrokenAmounts text={text} />
    </p>,
  );
  const sentence = screen.container.querySelector("p")!;
  expect(sentence.textContent).toBe(text);
  for (let width = 100; width <= 600; width += 4) {
    sentence.style.width = `${width}px`;
    expect(linesOf(sentence), `${width}px wide`).toEqual([1, 1]);
  }
});
