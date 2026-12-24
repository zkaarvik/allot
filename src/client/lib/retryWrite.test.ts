import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ApiError, call } from "./api";
import { setConnection } from "./connection";
import { keyHeader, type Keyed, planApi, retryWrite, withKey } from "./plan";

describe("saving a change while the connection comes and goes", () => {
  /** What the server saved, by the change's key. A key sent again gets its first answer. */
  let saved: string[];
  /** How the next changes sent go wrong: they never arrive, or they're saved and the answer is lost. */
  let problems: ("dropped" | "lost" | "lost, then away")[];
  let sent: number;
  let reachable: boolean;
  /** Each test adds a group of its own, so it doesn't start with another's lost answer. */
  let name: string;
  /** What the last problem said. */
  let message: string;
  let tests = 0;

  beforeEach(() => {
    [saved, problems, sent, reachable] = [[], [], 0, true];
    name = `Group ${++tests}`;
    setConnection("online");
    vi.useFakeTimers();
    vi.stubGlobal("fetch", async (_input: string, init?: RequestInit) => {
      if (init?.method === "POST") sent++;
      if (!reachable) throw new TypeError("Failed to fetch");
      if (init?.method !== "POST") return Response.json({});
      const problem = problems.shift();
      if (problem === "dropped") throw new TypeError("Failed to fetch");
      const key = new Headers(init.headers).get("Idempotency-Key")!;
      if (!saved.includes(key)) saved.push(key);
      if (problem === "lost" || problem === "lost, then away") reachable = problem === "lost";
      if (problem) throw new TypeError("Failed to fetch");
      return Response.json({ value: { id: "g1" }, activityId: "a1", summary: "Added Everyday" });
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const back = () => {
    reachable = true;
    setConnection("online");
  };

  /** Adds a group as the app does, with main.tsx's setting for changes. Answers the error's code, or "saved". */
  async function save(groupName = name) {
    const client = new QueryClient();
    const done = client
      .getMutationCache()
      .build(client, {
        mutationFn: ({ name, key }: Keyed<{ name: string }>) =>
          call(planApi.groups.$post({ param: { planId: "p1" }, json: { name } }, keyHeader(key))),
        networkMode: "always",
        retry: retryWrite,
      })
      .execute(withKey({ name: groupName }))
      .then(
        () => "saved",
        (error: ApiError) => {
          message = error.message;
          return error.code;
        },
      );
    await vi.runAllTimersAsync();
    return done;
  }

  it("saves once when the answer is lost for a moment", async () => {
    problems = ["lost"];
    expect(await save()).toBe("saved");
    expect(saved).toHaveLength(1);
  });

  it("saves when the change didn't arrive the first time", async () => {
    problems = ["dropped"];
    expect(await save()).toBe("saved");
    expect(saved).toHaveLength(1);
  });

  it("gives up when the connection stays away", async () => {
    reachable = false;
    expect(await save()).toBe("offline");
    expect(sent).toBe(1);
  });

  it("refuses a change made while offline at once, and doesn't send it later", async () => {
    setConnection("offline");
    expect(await save()).toBe("offline");
    expect(sent).toBe(0);
    expect(saved).toEqual([]);
  });

  describe("when the connection stays away after a change was saved", () => {
    beforeEach(async () => {
      problems = ["lost, then away"];
      expect(await save()).toBe("offline");
      expect(saved).toHaveLength(1);
    });

    it("says it may be saved, however often it's tried", async () => {
      expect(message).toMatch(/may already be saved/);
      expect(await save()).toBe("offline");
      expect(message).toMatch(/may already be saved/);
      // Another change was never sent, so there's no doubt about it.
      expect(await save(`${name} B`)).toBe("offline");
      expect(message).toMatch(/can't save changes/);
    });

    it("doesn't save the same change twice when it's sent again", async () => {
      back();
      expect(await save()).toBe("saved");
      expect(saved).toHaveLength(1);
      // That settled it, so the next one is a new change, even if it's the same.
      expect(await save()).toBe("saved");
      expect(saved).toHaveLength(2);
    });

    it("saves a different change as its own", async () => {
      back();
      expect(await save(`${name} B`)).toBe("saved");
      expect(saved).toHaveLength(2);
    });

    it("takes the same change as a new one once something else was saved, or after a while", async () => {
      back();
      await save(`${name} B`);
      expect(await save()).toBe("saved");
      expect(saved).toHaveLength(3);

      problems = ["lost, then away"];
      await save(`${name} C`);
      back();
      vi.setSystemTime(Date.now() + 11 * 60_000);
      await save(`${name} C`);
      expect(saved).toHaveLength(5);
    });

    it("keeps track of several at once", async () => {
      back();
      problems = ["lost, then away"];
      // Fails before anything else is saved, so both are in doubt.
      expect(await save(`${name} B`)).toBe("offline");
      back();
      expect(await save()).toBe("saved");
      expect(await save(`${name} B`)).toBe("saved");
      expect(saved).toHaveLength(2);
    });
  });
});
