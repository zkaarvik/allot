import { expect, it, vi } from "vitest";
import { watchDataRemoved } from "./deviceData";
import { rememberHomePlan, rememberPlace } from "./lastPlace";

vi.mock("idb-keyval", () => ({
  clear: async () => {},
  del: async () => {},
  get: async () => undefined,
  set: async () => {},
}));

/** The browser's storage: what's saved is its own properties, as in a real one. */
const storage = () =>
  Object.create({
    getItem(this: Record<string, string>, key: string) {
      return this[key] ?? null;
    },
    setItem(this: Record<string, string>, key: string, value: string) {
      this[key] = value;
    },
    removeItem(this: Record<string, string>, key: string) {
      delete this[key];
    },
    clear(this: Record<string, string>) {
      for (const key of Object.keys(this)) delete this[key];
    },
  }) as Storage;

it("a tab that was opening as another one removed the data doesn't leave its last place behind", async () => {
  vi.stubGlobal("localStorage", storage());
  vi.stubGlobal("sessionStorage", storage());
  watchDataRemoved();

  // The other tab has emptied the storage. This one saves its place before it hears of that.
  rememberPlace("p1", { month: "2026-10" });
  rememberHomePlan({ planId: "p1", timeZone: "America/Vancouver" });
  localStorage.setItem("something-newer", "1");
  sessionStorage.setItem("link", "1");
  const otherTab = new BroadcastChannel("allot-data-removed");
  otherTab.postMessage("removed");
  await vi.waitFor(() => expect(Object.keys(sessionStorage)).toEqual([]));

  // It may hear of it late, so it takes away only what a tab saves by itself.
  expect(Object.keys(localStorage)).toEqual(["something-newer"]);
  otherTab.close();
});
