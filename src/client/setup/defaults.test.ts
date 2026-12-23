import { describe, expect, it } from "vitest";
import { BANK_COUNTRIES } from "../../domain/household";
import { isPlanCurrency } from "../../domain/money";
import { countryOf, currencyIn } from "./defaults";

describe("the setup form's starting values", () => {
  it("finds the country from the time zone, and falls back to Canada", () => {
    expect(countryOf("America/Vancouver")).toBe("CA");
    expect(countryOf("America/New_York")).toBe("US");
    expect(countryOf("Europe/Paris")).toBe("FR");
    expect(countryOf("Asia/Tokyo")).toBe("CA");
  });

  it("has a currency for every country", () => {
    expect(currencyIn("CA")).toBe("CAD");
    expect(currencyIn("FR")).toBe("EUR");
    for (const country of BANK_COUNTRIES) expect(isPlanCurrency(currencyIn(country)), country).toBe(true);
  });
});
