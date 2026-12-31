import { describe, expect, it } from "vitest";
import { timeZoneName } from "../lib/timeZones";
import { currencyChoices, timeZoneChoices } from "./choices";

describe("a time zone's name", () => {
  it("is its place and the kind of time kept there", () => {
    expect(timeZoneName("America/Vancouver")).toBe("Vancouver (Pacific time)");
    expect(timeZoneName("America/New_York")).toBe("New York (Eastern time)");
    expect(timeZoneName("America/St_Johns")).toBe("St. John's (Newfoundland time)");
  });

  it("says where a place is only once", () => {
    expect(timeZoneName("America/Los_Angeles")).toBe("Los Angeles (Pacific time)");
    expect(timeZoneName("America/Indiana/Knox")).toBe("Knox, Indiana (Central time)");
  });

  it("is only the place when there's no more to say", () => {
    expect(timeZoneName("UTC")).toBe("UTC");
    expect(timeZoneName("Pacific/Niue")).toBe("Niue");
  });
});

describe("the time zones to choose from", () => {
  const names = (country: string) => timeZoneChoices("America/Vancouver", country).map((z) => z.name);

  it("start with the country's own, each part in alphabetical order", () => {
    const canadian = names("CA");
    expect(canadian[0]).toMatch(/^Atikokan /);
    const end = canadian.findIndex((name) => name.startsWith("Winnipeg "));
    expect(canadian.slice(0, end)).toContain("Vancouver (Pacific time)");
    expect(canadian[end + 1]).toMatch(/^Abidjan /);
    expect(names("FR")[0]).toMatch(/^Paris /);
  });

  it("have every zone once, whatever the country", () => {
    const zones = Intl.supportedValuesOf("timeZone").sort();
    for (const country of ["CA", "FR"])
      expect(
        timeZoneChoices("America/Vancouver", country)
          .map((z) => z.id)
          .sort(),
      ).toEqual(zones);
  });

  it("keep the household's own when the browser lists it under another name", () => {
    expect(timeZoneChoices("Etc/GMT+5", "CA").map((z) => z.id)).toContain("Etc/GMT+5");
  });
});

describe("the currencies to choose from", () => {
  const ids = (current?: string) => currencyChoices(current).map((c) => c.id);

  it("leave out retired ones, except the plan's own", () => {
    expect(ids()).not.toContain("HRK");
    expect(ids("CAD")).toEqual(ids());
    expect(currencyChoices("HRK")).toContainEqual({ id: "HRK", name: "Croatian Kuna (HRK)" });
    expect(ids()).not.toContain("HRK");
  });

  it("each have a name, not only a code", () => {
    for (const { id, name } of currencyChoices()) expect(name).not.toBe(`${id} (${id})`);
  });
});
