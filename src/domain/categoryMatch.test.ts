import { describe, expect, it } from "vitest";
import { bestMatch, guessTarget, likelyShared, nameWords } from "./categoryMatch";

const cats = (...names: string[]) => names.map((name, i) => ({ id: String(i), name }));

describe("category name matching", () => {
  it("ignores emoji, case, accents, plurals and filler words", () => {
    expect(nameWords("🛒 Groceries")).toEqual(["grocery"]);
    expect(nameWords("Café & Restaurants")).toEqual(["cafe", "restaurant"]);
    expect(nameWords("Health and Dental")).toEqual(["health", "dental"]);
    expect(nameWords("Gas")).toEqual(["gas"]);
  });

  it("prefers an exact word match, then the only partial match", () => {
    const own = cats("🛒 Groceries", "🍽️ Restaurants", "📱 Phone & Internet", "⚡ Electricity", "Car Insurance");
    expect(bestMatch("Groceries", own)?.name).toBe("🛒 Groceries");
    expect(bestMatch("Restaurant", own)?.name).toBe("🍽️ Restaurants");
    // Settlement target: "Phone" fits only "Phone & Internet".
    expect(bestMatch("Phone", own)?.name).toBe("📱 Phone & Internet");
    expect(bestMatch("Climbing", own)).toBeNull();
  });

  it("makes no suggestion when the name is ambiguous", () => {
    // "Phone & Internet" fits both shared categories, so the person decides.
    expect(bestMatch("📱 Phone & Internet", cats("Phone", "Internet"))).toBeNull();
    expect(bestMatch("Insurance", cats("Car Insurance", "Home Insurance"))).toBeNull();
    expect(bestMatch("Groceries", cats("Groceries", "🛒 Groceries"))).toBeNull();
    expect(bestMatch("🎉", cats("Gifts"))).toBeNull();
  });

  it("guesses a settlement target from what imports into the category first", () => {
    const own = cats("🛒 Groceries", "Costco", "Takeout", "Dining Out");
    const ids = (...names: string[]) => new Set(names.map((n) => own.find((c) => c.name === n)!.id));
    // The only own category mapped into it, even with a different name.
    expect(guessTarget({ id: "s", name: "Food" }, own, ids("Takeout"))?.name).toBe("Takeout");
    // Several: the one whose name matches; none matches, no guess.
    expect(guessTarget({ id: "s", name: "Groceries" }, own, ids("🛒 Groceries", "Costco"))?.name).toBe("🛒 Groceries");
    expect(guessTarget({ id: "s", name: "Food" }, own, ids("Takeout", "Dining Out"))).toBeNull();
    // Nothing imports into it: a name match.
    expect(guessTarget({ id: "s", name: "Groceries" }, own, new Set())?.name).toBe("🛒 Groceries");
  });
});

describe("likelyShared", () => {
  const cat = (id: string, name: string) => ({ id, name });
  it("ticks the usual shared categories, whatever their emoji or wording", () => {
    const budget = [
      cat("r", "🏠 Rent/Mortgage"),
      cat("g", "🛒 Groceries"),
      cat("d", "🍽️ Dining Out"),
      cat("u", "Utilities"),
      cat("h", "Health & Personal Care"),
      cat("c", "Clothing"),
    ];
    expect([...likelyShared(budget)].sort()).toEqual(["d", "g", "r", "u"]);
  });

  it("leaves a name alone when more than one category could be meant", () => {
    expect(likelyShared([cat("a", "Groceries Costco"), cat("b", "Groceries Market")]).size).toBe(0);
  });
});

