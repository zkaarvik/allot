/** Changing a row in place: when it opens, and what holds it back. */
import { expect, test } from "vitest";
import { renderHook } from "vitest-browser-react";
import { useRowEditing } from "./rows";

const setUp = (ready: boolean) =>
  renderHook((props?: { ready: boolean }) => useRowEditing(props?.ready ?? ready), { initialProps: { ready } });

test("a row asked for before it's ready opens once it is, and shortcuts wait until then", async () => {
  const { result, act, rerender } = await setUp(false);
  expect(result.current.opening).toBe(false);
  await act(() => result.current.edit("costco", "category"));
  expect(result.current.editing).toBeNull();
  expect(result.current.opening).toBe(true);

  await rerender({ ready: true });
  expect(result.current.editing).toMatchObject({ id: "costco", focus: "category" });
  expect(result.current.opening).toBe(false);
});

test("the last row asked for is the one that opens", async () => {
  const { result, act, rerender } = await setUp(false);
  await act(() => result.current.edit("costco", "category"));
  await act(() => result.current.edit("hydro", "payee"));
  await rerender({ ready: true });
  expect(result.current.editing).toMatchObject({ id: "hydro", focus: "payee" });
});

test("a row with changes that aren't saved stays open, and is nudged instead", async () => {
  const { result, act } = await setUp(true);
  await act(() => result.current.edit("costco", "category"));
  await act(() => result.current.setDirty(true));
  await act(() => result.current.edit("hydro", "payee"));
  expect(result.current.editing?.id).toBe("costco");
  expect(result.current.nudge).toBe(1);
});
