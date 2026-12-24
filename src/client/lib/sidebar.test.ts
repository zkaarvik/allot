import { describe, expect, it } from "vitest";
import { draggedTo, NARROWEST, parseSidebar, stepped, USUAL, WIDEST } from "./sidebar";

const open = { width: 300, collapsed: false };

describe("the sidebar's width", () => {
  it("follows the edge between its least and its most", () => {
    expect(draggedTo(open, 330)).toEqual({ width: 330, collapsed: false });
    expect(draggedTo(open, 900).width).toBe(WIDEST);
    expect(draggedTo(open, 170)).toEqual({ width: NARROWEST, collapsed: false });
  });

  it("collapses well past its least, and keeps the width to go back to", () => {
    expect(draggedTo(open, 100)).toEqual({ width: 300, collapsed: true });
    expect(draggedTo({ width: 300, collapsed: true }, 250)).toEqual({ width: 250, collapsed: false });
  });

  it("moves by a step with the arrow keys, to collapsed and back", () => {
    expect(stepped(open, 16).width).toBe(316);
    expect(stepped({ width: 205, collapsed: false }, -16)).toEqual({ width: NARROWEST, collapsed: false });
    const collapsed = stepped({ width: NARROWEST, collapsed: false }, -16);
    expect(collapsed).toEqual({ width: NARROWEST, collapsed: true });
    expect(stepped(collapsed, -16)).toBe(collapsed);
    expect(stepped(collapsed, 16)).toEqual({ width: NARROWEST, collapsed: false });
  });

  it("is the usual one when what was saved isn't a sidebar", () => {
    for (const saved of [null, "", "7", "{}", '{"width":"300","collapsed":false}', '{"width":300}'])
      expect(parseSidebar(saved)).toEqual(USUAL);
    expect(parseSidebar('{"width":9000,"collapsed":true}')).toEqual({ width: WIDEST, collapsed: true });
  });
});
