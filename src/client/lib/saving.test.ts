import { MutationCache, QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { retryWrite } from "./plan";
import { watchSaving } from "./saving";
import { dismissToast, showToast, undoToast, whenSaved } from "./toast";

/** A change that saves, or fails, when told to. */
function change(
  client: QueryClient,
  options: { retry?: typeof retryWrite; onSuccess?: () => void } = { retry: retryWrite },
) {
  let finish = { save: () => {}, fail: () => {} };
  const answer = new Promise<void>(
    (resolve, reject) => (finish = { save: resolve, fail: () => reject(new Error("no")) }),
  );
  const done = client
    .getMutationCache()
    .build(client, { mutationFn: () => answer, ...options })
    .execute(undefined)
    .catch(() => {});
  return { ...finish, done };
}

describe("Undo while a change is being saved", () => {
  let client: QueryClient;
  const undo = vi.fn();
  beforeEach(() => {
    client = new QueryClient({ mutationCache: new MutationCache(watchSaving) });
    undo.mockClear();
    dismissToast();
    showToast({ message: "The change before", undo });
  });

  it("does nothing until it's saved, and then undoes the new one", async () => {
    const undoNew = vi.fn();
    const saving = change(client, {
      retry: retryWrite,
      onSuccess: () => showToast({ message: "The new one", undo: undoNew }),
    });
    undoToast();
    expect(undo).not.toHaveBeenCalled();
    saving.save();
    await saving.done;
    undoToast();
    expect(undo).not.toHaveBeenCalled();
    expect(undoNew).toHaveBeenCalledOnce();
  });

  it("undoes the change before again when the new one fails", async () => {
    const saving = change(client);
    saving.fail();
    await saving.done;
    undoToast();
    expect(undo).toHaveBeenCalledOnce();
  });

  it("a Ctrl-Z pressed too soon waits, then runs once the change is remembered", async () => {
    const order: string[] = [];
    const saving = change(client, { retry: retryWrite, onSuccess: () => order.push("remembered") });
    whenSaved(() => order.push("undone"));
    expect(order).toEqual([]);
    saving.save();
    await saving.done;
    expect(order).toEqual(["remembered", "undone"]);
  });

  it("a Ctrl-Z that waited for a change that fails does nothing", async () => {
    const run = vi.fn();
    const saving = change(client);
    whenSaved(run);
    saving.fail();
    await saving.done;
    const next = change(client);
    next.save();
    await next.done;
    expect(run).not.toHaveBeenCalled();
  });

  it("waits for all of several, and not for what isn't a change to a plan", async () => {
    const [first, second] = [change(client), change(client)];
    first.save();
    await first.done;
    undoToast();
    expect(undo).not.toHaveBeenCalled();
    second.save();
    await second.done;
    const sync = change(client, {});
    undoToast();
    expect(undo).toHaveBeenCalledOnce();
    sync.save();
    await sync.done;
  });
});
