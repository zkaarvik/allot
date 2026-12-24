import { describe, expect, it } from "vitest";
import { cents } from "../../domain/money";
import { sourcesFirst } from "./moveSources";

describe("where money can come from", () => {
  it("lists what covers the amount, then what covers some, then what has nothing, each in the plan's order", () => {
    const options = [
      { id: "rent", available: cents(0) },
      { id: "hydro", available: cents(4892) },
      { id: "household", available: cents(-4979) },
      { id: "insurance", available: cents(36000) },
      { id: "transit", available: cents(2950) },
      { id: "gifts", available: cents(13000) },
    ];
    expect(sourcesFirst(options, cents(13000)).map((o) => o.id)).toEqual([
      "insurance",
      "gifts",
      "hydro",
      "transit",
      "rent",
      "household",
    ]);
    expect(options[0]!.id).toBe("rent");
  });
});
