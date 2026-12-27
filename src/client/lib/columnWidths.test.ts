import { describe, expect, it } from "vitest";
import { fieldWidths, LAYOUTS, parseWidths, resized, tracksCss, tracksWithRoom } from "./columnWidths";

const one = LAYOUTS.one;
const widths = [130, 200, 220, 100];

describe("changing a column's width", () => {
  it("takes the room from the next column, so the table stays as wide", () => {
    expect(resized(one, widths, 1, 50)).toEqual([130, 250, 170, 100]);
    expect(resized(one, widths, 2, -30)).toEqual([130, 200, 190, 130]);
  });

  it("stops where either column would be too narrow or too wide", () => {
    expect(resized(one, widths, 1, 500)).toEqual([130, 340, 80, 100]);
    expect(resized(one, widths, 0, -500)).toEqual([60, 270, 220, 100]);
    expect(resized(one, widths, 2, -500)).toEqual([130, 200, 100, 220]);
  });

  it("passes over a column that's always one size", () => {
    expect(resized(LAYOUTS.settle, [92, 300, 28, 92, 92], 1, -20)).toEqual([92, 280, 28, 112, 92]);
  });

  it("doesn't jump when a small window has a column under its smallest width", () => {
    expect(resized(one, [130, 50, 220, 100], 1, -10)).toEqual([130, 50, 220, 100]);
    expect(resized(one, [130, 50, 220, 100], 1, 10)).toEqual([130, 60, 210, 100]);
  });

  it("stops at the register's longest amount", () => {
    expect(resized(tracksWithRoom(one, 103), [130, 200, 220, 110], 2, 50)).toEqual([130, 200, 227, 103]);
    expect(resized(tracksWithRoom(one, 60), widths, 2, 50)).toEqual([130, 200, 240, 80]);
  });

  it("changes nothing for the last column", () => {
    expect(resized(one, widths, 3, 20)).toEqual(widths);
  });
});

describe("the saved widths", () => {
  it("keep the date and amounts, and share the rest in proportion", () => {
    expect(tracksCss(one, widths)).toBe("130px minmax(0,200fr) minmax(0,220fr) max(100px,var(--amount-room,0px))");
  });

  it("leave Settle up's amounts as they were set", () => {
    expect(tracksCss(LAYOUTS.settle, [92, 300, 28, 92, 92])).toBe("92px minmax(0,300fr) 28px 92px 92px");
  });

  it("leave room for the date field in a row that's changed in place", () => {
    expect(fieldWidths(one, [60, 270, 220, 100])).toEqual([124, 270, 220, 100]);
    expect(fieldWidths(one, [150, 200, 220, 100])).toEqual([150, 200, 220, 100]);
  });

  it("are left out when they don't fit the table", () => {
    for (const saved of [null, "", "{}", "[1,2]", '[130,"a",220,100]', "[130,-5,220,100]"])
      expect(parseWidths(one, saved)).toBeNull();
    expect(parseWidths(one, "[900,200,220,100]")).toEqual([220, 200, 220, 100]);
  });
});
