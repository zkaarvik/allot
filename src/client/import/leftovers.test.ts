import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../lib/apiError";

const store = new Map<string, unknown>();
const status = vi.fn<(planId: string) => Promise<{ upload: { uploadId: string } | null }>>();
vi.mock("idb-keyval", () => ({
  get: async (key: string) => store.get(key),
  set: async (key: string, value: unknown) => void store.set(key, value),
  del: async (key: string) => void store.delete(key),
  keys: async () => [...store.keys()],
}));
vi.mock("../lib/api", async () => ({
  ApiError: (await import("../lib/apiError")).ApiError,
  call: (request: unknown) => request,
}));
vi.mock("../lib/plan", () => ({
  planApi: { import: { ynab: { $get: ({ param }: { param: { planId: string } }) => status(param.planId) } } },
}));

const { forgetLeftoverImports } = await import("./leftovers");
const HOUR = 60 * 60 * 1000;
const now = 100 * HOUR;
const keep = (planId: string, uploadId: string, keptAt?: number) =>
  store.set(`allot-ynab-import-${planId}`, { uploadId, keptAt });

describe("forgetLeftoverImports", () => {
  beforeEach(() => {
    store.clear();
    status.mockReset();
    store.set("allot-saved-data", "other data");
  });
  const left = () =>
    [...store.keys()]
      .filter((k) => k.startsWith("allot-ynab-import-"))
      .map((k) => k.slice("allot-ynab-import-".length));

  it("deletes imports that ended or were started over elsewhere, and keeps one that can carry on", async () => {
    keep("ended", "u1", now - 2 * HOUR);
    keep("replaced", "u2");
    keep("waiting", "u3", now - 48 * HOUR);
    status.mockImplementation(async (planId) => ({
      upload: planId === "ended" ? null : { uploadId: planId === "waiting" ? "u3" : "another" },
    }));
    await forgetLeftoverImports(now);
    expect(left()).toEqual(["waiting"]);
    expect(store.has("allot-saved-data")).toBe(true);
  });

  it("leaves one kept in the last hour alone: another tab may be starting it", async () => {
    keep("new", "u1", now - HOUR / 2);
    await forgetLeftoverImports(now);
    expect(left()).toEqual(["new"]);
    expect(status).not.toHaveBeenCalled();
  });

  it("keeps everything when the server can't say, and deletes a plan's that isn't there", async () => {
    keep("offline", "u1");
    keep("gone", "u2");
    status.mockImplementation(async (planId) => {
      throw planId === "gone" ? new ApiError(404, "plan_not_found", "") : new ApiError(0, "network", "");
    });
    await forgetLeftoverImports(now);
    expect(left()).toEqual(["offline"]);
  });

  it("keeps an import that started here while the server answered", async () => {
    keep("p", "old");
    status.mockImplementation(async () => {
      keep("p", "new", now);
      return { upload: null };
    });
    await forgetLeftoverImports(now);
    expect(left()).toEqual(["p"]);
  });
});
