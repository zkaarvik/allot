import { describe, expect, it } from "vitest";
import {
  changeRedone,
  changeUndone,
  forgetUndone,
  lastChange,
  lastUndone,
  rememberChange,
  undoOrRedo,
} from "./undoKey";

describe("the changes to undo and redo", () => {
  it("go back and forth between the two, newest first", () => {
    rememberChange("p1", ["a"]);
    rememberChange("p1", ["b"]);
    changeUndone("p1", "b");
    changeUndone("p1", "a");
    expect([lastChange("p1"), lastUndone("p1")]).toEqual([undefined, ["a"]]);
    changeRedone("p1", "a");
    expect([lastChange("p1"), lastUndone("p1")]).toEqual([["a"], ["b"]]);
    expect(lastUndone("another plan")).toBeUndefined();
  });

  it("have nothing to redo after a new change", () => {
    rememberChange("p2", ["a"]);
    changeUndone("p2", "a");
    rememberChange("p2", ["b"]);
    expect(lastUndone("p2")).toBeUndefined();
    expect(lastChange("p2")).toEqual(["b"]);
  });

  it("keep an import in several parts together, in the order they were made", () => {
    rememberChange("p3", ["before"]);
    rememberChange("p3", ["a", "b", "c"]);
    for (const id of ["c", "a", "b"]) changeUndone("p3", id);
    expect(lastChange("p3")).toEqual(["before"]);
    expect(lastUndone("p3")).toEqual(["a", "b", "c"]);
    for (const id of ["a", "b", "c"]) changeRedone("p3", id);
    expect(lastChange("p3")).toEqual(["a", "b", "c"]);
    expect(lastUndone("p3")).toBeUndefined();
  });

  it("go on to the next when one can't be redone", () => {
    rememberChange("p4", ["a"]);
    rememberChange("p4", ["b"]);
    changeUndone("p4", "b");
    changeUndone("p4", "a");
    forgetUndone("p4", "a");
    expect(lastUndone("p4")).toEqual(["b"]);
  });
});

describe("the keys", () => {
  const press = (key: string, ...held: ("ctrlKey" | "metaKey" | "shiftKey" | "altKey")[]) => ({
    key,
    ctrlKey: held.includes("ctrlKey"),
    metaKey: held.includes("metaKey"),
    shiftKey: held.includes("shiftKey"),
    altKey: held.includes("altKey"),
  });

  it("undo with Z, and redo with Shift too", () => {
    expect(undoOrRedo(press("z", "ctrlKey"), false)).toBe("undo");
    expect(undoOrRedo(press("Z", "ctrlKey", "shiftKey"), false)).toBe("redo");
    expect(undoOrRedo(press("z", "metaKey", "shiftKey"), true)).toBe("redo");
    expect(undoOrRedo(press("z"), false)).toBeNull();
    expect(undoOrRedo(press("z", "ctrlKey", "altKey"), false)).toBeNull();
  });

  it("redo with Ctrl-Y, except on a Mac", () => {
    expect(undoOrRedo(press("y", "ctrlKey"), false)).toBe("redo");
    expect(undoOrRedo(press("y", "ctrlKey"), true)).toBeNull();
    expect(undoOrRedo(press("y", "metaKey"), true)).toBeNull();
  });
});
