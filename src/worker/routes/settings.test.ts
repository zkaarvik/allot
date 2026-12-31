import { eq } from "drizzle-orm";
import { parseResponse } from "hono/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as s from "../../db/schema";
import { MINUS } from "../../domain/money";
import { todayIn } from "../../domain/months";
import { DEV_SEED, seedDevData } from "../devSeed";
import { api, db, planApi } from "../test/api";

async function newPlan(currency: string) {
  const res = await api.plans.$post({ json: { name: `Plan in ${currency}`, personName: "Sam", currency } });
  expect(res.status).toBe(201);
  return (await parseResponse(res)).plan.id;
}

beforeEach(async () => {
  await seedDevData(db);
});

afterEach(async () => {
  await db
    .update(s.households)
    .set({ bankCountry: "CA", timeZone: "America/Vancouver" })
    .where(eq(s.households.id, DEV_SEED.household.id));
});

describe("plans in a currency", () => {
  it("makes a plan in the currency chosen, listed with it", async () => {
    const planId = await newPlan("USD");
    const me = await parseResponse(api.me.$get());
    expect(me.plans.find((p) => p.id === planId)).toMatchObject({ currency: "USD", personName: "Sam" });
    expect(me.household).toEqual({
      name: DEV_SEED.household.name,
      bankCountry: "CA",
      timeZone: "America/Vancouver",
      importDailyLimit: true,
    });
    expect(await parseResponse(planApi.settings.$get({ param: { planId } }))).toEqual({
      name: "Plan in USD",
      personName: "Sam",
      currency: "USD",
      currencyLocked: false,
    });
  });

  it("takes every currency the picker offers, and a retired one from an old YNAB plan", async () => {
    // The Worker's own list of currencies can lack new ones, so these are ones it might not know.
    for (const currency of ["SLE", "XCG", "ZWG", "HRK"]) await newPlan(currency);
  });

  it("refuses a code that isn't a currency a plan can be kept in", async () => {
    for (const currency of ["ABC", "XAU", "XXX"]) {
      const res = await api.plans.$post({ json: { name: "Odd", personName: "Sam", currency } });
      expect(res.status, currency).toBe(422);
      expect(await res.json()).toMatchObject({ error: { code: "currency_unknown" } });
    }
    expect((await api.plans.$post({ json: { name: "Odd", personName: "Sam", currency: "cad" } })).status).toBe(422);
  });

  it("changes the currency while the plan holds no money, then keeps it", async () => {
    const planId = await newPlan("CAD");
    // An account with nothing in it holds no money.
    const empty = await planApi.accounts.$post({
      param: { planId },
      json: { name: "Wallet", kind: "cash", startingBalance: 0, date: "2026-12-01" },
    });
    expect(empty.status).toBe(201);
    const changed = await parseResponse(
      planApi.settings.$put({ param: { planId }, json: { currency: "JPY", name: "Tokyo" } }),
    );
    expect(changed).toEqual({ name: "Tokyo", personName: "Sam", currency: "JPY", currencyLocked: false });

    await parseResponse(
      planApi.accounts.$post({
        param: { planId },
        json: { name: "Bank", kind: "chequing", startingBalance: 12345, date: "2026-12-01" },
      }),
    );
    const refused = await planApi.settings.$put({ param: { planId }, json: { currency: "USD" } });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: { code: "currency_locked" } });
    expect(await parseResponse(planApi.settings.$get({ param: { planId } }))).toMatchObject({
      currency: "JPY",
      currencyLocked: true,
    });
    // Renaming still works, and sending the same currency isn't a change.
    expect(
      (await planApi.settings.$put({ param: { planId }, json: { name: "Tokyo plan", currency: "JPY" } })).status,
    ).toBe(200);
  });

  it("writes summaries in the plan's currency: whole yen, and dollars as before", async () => {
    const yen = await newPlan("JPY");
    const account = await parseResponse(
      planApi.accounts.$post({
        param: { planId: yen },
        json: { name: "Bank", kind: "chequing", startingBalance: 1234567, date: "2026-12-01" },
      }),
    );
    expect(account.summary).toBe("Added Bank with ¥1,234,567");
    const closing = await planApi.accounts[":accountId"].$patch({
      param: { planId: yen, accountId: account.value.id },
      json: { closed: true },
    });
    expect(await closing.json()).toMatchObject({
      error: { message: expect.stringContaining("bring Bank to ¥0, then close it") },
    });

    const dollars = await newPlan("USD");
    const usd = await parseResponse(
      planApi.accounts.$post({
        param: { planId: dollars },
        json: { name: "Checking", kind: "chequing", startingBalance: -123456, date: "2026-12-01" },
      }),
    );
    expect(usd.summary).toBe(`Added Checking with ${MINUS}$1,234.56`);
  });

  it("refuses a YNAB upload mapped in another currency than the plan's", async () => {
    const planId = await newPlan("USD");
    const res = await planApi.import.ynab.start.$post({
      param: { planId },
      json: { uploadId: "one", ynabPlanName: "Test", total: 1, currency: "CAD" },
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: "import_currency" } });
    expect(
      (
        await planApi.import.ynab.start.$post({
          param: { planId },
          json: { uploadId: "one", ynabPlanName: "Test", total: 1, currency: "USD" },
        })
      ).status,
    ).toBe(200);
    // The import under way is mapped in dollars, so the plan's currency can't change now.
    expect(await (await planApi.settings.$put({ param: { planId }, json: { currency: "CAD" } })).json()).toMatchObject({
      error: { code: "currency_locked" },
    });
  });
});

describe("household settings", () => {
  it("saves the bank country and time zone, and refuses ones Allot can't use", async () => {
    const saved = await parseResponse(api.me.household.$put({ json: { bankCountry: "US", timeZone: "Asia/Tokyo" } }));
    expect(saved).toEqual({
      name: DEV_SEED.household.name,
      bankCountry: "US",
      timeZone: "Asia/Tokyo",
      importDailyLimit: true,
    });
    expect((await parseResponse(api.me.$get())).household).toMatchObject({ bankCountry: "US", timeZone: "Asia/Tokyo" });

    expect(await (await api.me.household.$put({ json: { bankCountry: "JP" } })).json()).toMatchObject({
      error: { code: "bank_country_unknown" },
    });
    expect(await (await api.me.household.$put({ json: { timeZone: "Mars/Olympus" } })).json()).toMatchObject({
      error: { code: "time_zone_unknown" },
    });
  });

  it("turns the limit on imports off and on, leaving the other settings", async () => {
    const before = (await parseResponse(api.me.$get())).household;
    expect(await parseResponse(api.me.household.$put({ json: { importDailyLimit: false } }))).toEqual({
      ...before,
      importDailyLimit: false,
    });
    expect((await parseResponse(api.me.household.$put({ json: { timeZone: before.timeZone } }))).importDailyLimit).toBe(
      false,
    );
    expect(await parseResponse(api.me.household.$put({ json: { importDailyLimit: true } }))).toEqual(before);
  });

  it("decides today in the household's time zone", async () => {
    const planId = await newPlan("CAD");
    // Kiritimati (UTC+14) and Pago Pago (UTC−11) are always on different dates.
    const opened: string[] = [];
    for (const timeZone of ["Pacific/Kiritimati", "Pacific/Pago_Pago"]) {
      await parseResponse(api.me.household.$put({ json: { timeZone } }));
      // A starting balance with no date is today's.
      const account = (
        await parseResponse(
          planApi.accounts.$post({ param: { planId }, json: { name: timeZone, kind: "cash", startingBalance: 100 } }),
        )
      ).value.id;
      const register = await parseResponse(
        planApi.transactions.$get({ param: { planId }, query: { accountId: account } }),
      );
      opened.push(register.transactions[0]!.date);
    }
    const now = Date.now();
    expect(opened[0]).toBe(todayIn("Pacific/Kiritimati", now));
    expect(opened[1]).toBe(todayIn("Pacific/Pago_Pago", now));
    expect(opened[0]).not.toBe(opened[1]);
  });
});
