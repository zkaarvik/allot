import { expect, it } from "vitest";
import { placeFor } from "./useBeside";

it("puts a category's details beside the plan while they fit, and over it when they don't", () => {
  const strip = 68;
  expect(placeFor(1280 - 280)).toBe("side");
  expect(placeFor(1024 - strip)).toBe("side");
  expect(placeFor(1024 - 280)).toBe("open");
  expect(placeFor(768 - strip)).toBe("open");
  expect(placeFor(640 - strip)).toBe("over");
});
