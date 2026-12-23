import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as s from "../../db/schema";
import { MINUS } from "../../domain/money";
import { todayIn } from "../../domain/months";
import { DEV_SEED, seedDevData } from "../devSeed";
import { apiCall, type Json, db } from "../test/api";

/** Calls the API as Sam, in development. */
const api = (method: string, path: string, body?: unknown) => apiCall(method, `/api${path}`, body);

async function newPlan(currency: string) {
  const res = await api("POST", "/plans", { name: `Plan in ${currency}`, personName: "Sam", currency });
  expect(res.status).toBe(201);
  return res.body.plan.id as string;
}

beforeEach(async () => {
  await seedDevData(db);
});

afterEach(async () => {
  await db.update(s.households).set({ bankCountry: "CA", timeZone: "America/Vancouver" }).where(eq(s.households.id, DEV_SEED.household.id));
});

describe("plans in a currency", () => {
  it("makes a plan in the currency chosen, listed with it", async () => {
    const planId = await newPlan("USD");
    const me = (await api("GET", "/me")).body;
    expect(me.plans.find((p: Json) => p.id === planId)).toMatchObject({ currency: "USD", personName: "Sam" });
    expect(me.household).toEqual({ name: DEV_SEED.household.name, bankCountry: "CA", timeZone: "America/Vancouver", importDailyLimit: true });
    expect((await api("GET", `/plans/${planId}/settings`)).body).toEqual({ name: "Plan in USD", personName: "Sam", currency: "USD", currencyLocked: false });
  });

  it("refuses a code that isn't a currency a plan can be kept in", async () => {
    for (const currency of ["ABC", "XAU", "XXX"]) {
      const res = await api("POST", "/plans", { name: "Odd", personName: "Sam", currency });
      expect(res.status, currency).toBe(422);
      expect(res.body.error.code).toBe("currency_unknown");
    }
    expect((await api("POST", "/plans", { name: "Odd", personName: "Sam", currency: "cad" })).status).toBe(422);
  });

  it("changes the currency while the plan holds no money, then keeps it", async () => {
    const planId = await newPlan("CAD");
    // An account with nothing in it holds no money.
    const empty = await api("POST", `/plans/${planId}/accounts`, { name: "Wallet", kind: "cash", startingBalance: 0, date: "2026-12-01" });
    expect(empty.status).toBe(201);
    const changed = await api("PUT", `/plans/${planId}/settings`, { currency: "JPY", name: "Tokyo" });
    expect(changed.body).toEqual({ name: "Tokyo", personName: "Sam", currency: "JPY", currencyLocked: false });

    await api("POST", `/plans/${planId}/accounts`, { name: "Bank", kind: "chequing", startingBalance: 12345, date: "2026-12-01" });
    const refused = await api("PUT", `/plans/${planId}/settings`, { currency: "USD" });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe("currency_locked");
    expect((await api("GET", `/plans/${planId}/settings`)).body).toMatchObject({ currency: "JPY", currencyLocked: true });
    // Renaming still works, and sending the same currency isn't a change.
    expect((await api("PUT", `/plans/${planId}/settings`, { name: "Tokyo plan", currency: "JPY" })).status).toBe(200);
  });

  it("writes summaries in the plan's currency: whole yen, and dollars as before", async () => {
    const yen = await newPlan("JPY");
    const account = await api("POST", `/plans/${yen}/accounts`, { name: "Bank", kind: "chequing", startingBalance: 1234567, date: "2026-12-01" });
    expect(account.body.summary).toBe("Added Bank with ¥1,234,567");
    const closing = await api("PATCH", `/plans/${yen}/accounts/${account.body.value.id}`, { closed: true });
    expect(closing.body.error.message).toContain("bring Bank to ¥0, then close it");

    const dollars = await newPlan("USD");
    const usd = await api("POST", `/plans/${dollars}/accounts`, { name: "Checking", kind: "chequing", startingBalance: -123456, date: "2026-12-01" });
    expect(usd.body.summary).toBe(`Added Checking with ${MINUS}$1,234.56`);
  });

  it("refuses a YNAB upload mapped in another currency than the plan's", async () => {
    const planId = await newPlan("USD");
    const res = await api("POST", `/plans/${planId}/import/ynab/start`, { uploadId: "one", ynabPlanName: "Test", total: 1, currency: "CAD" });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("import_currency");
    expect((await api("POST", `/plans/${planId}/import/ynab/start`, { uploadId: "one", ynabPlanName: "Test", total: 1, currency: "USD" })).status).toBe(200);
    // The import under way is mapped in dollars, so the plan's currency can't change now.
    expect((await api("PUT", `/plans/${planId}/settings`, { currency: "CAD" })).body.error.code).toBe("currency_locked");
  });
});

describe("household settings", () => {
  it("saves the bank country and time zone, and refuses ones Allot can't use", async () => {
    const saved = await api("PUT", "/me/household", { bankCountry: "US", timeZone: "Asia/Tokyo" });
    expect(saved.body).toEqual({ name: DEV_SEED.household.name, bankCountry: "US", timeZone: "Asia/Tokyo", importDailyLimit: true });
    expect((await api("GET", "/me")).body.household).toMatchObject({ bankCountry: "US", timeZone: "Asia/Tokyo" });

    expect((await api("PUT", "/me/household", { bankCountry: "JP" })).body.error.code).toBe("bank_country_unknown");
    expect((await api("PUT", "/me/household", { timeZone: "Mars/Olympus" })).body.error.code).toBe("time_zone_unknown");
  });

  it("turns the limit on imports off and on, leaving the other settings", async () => {
    const before = (await api("GET", "/me")).body.household;
    expect((await api("PUT", "/me/household", { importDailyLimit: false })).body).toEqual({ ...before, importDailyLimit: false });
    expect((await api("PUT", "/me/household", { timeZone: before.timeZone })).body.importDailyLimit).toBe(false);
    expect((await api("PUT", "/me/household", { importDailyLimit: true })).body).toEqual(before);
  });

  it("decides today in the household's time zone", async () => {
    const planId = await newPlan("CAD");
    // Kiritimati (UTC+14) and Pago Pago (UTC−11) are always on different dates.
    const opened: string[] = [];
    for (const timeZone of ["Pacific/Kiritimati", "Pacific/Pago_Pago"]) {
      await api("PUT", "/me/household", { timeZone });
      // A starting balance with no date is today's.
      const account = (await api("POST", `/plans/${planId}/accounts`, { name: timeZone, kind: "cash", startingBalance: 100 })).body.value.id as string;
      const register = (await api("GET", `/plans/${planId}/transactions?accountId=${account}`)).body;
      opened.push(register.transactions[0].date);
    }
    const now = Date.now();
    expect(opened[0]).toBe(todayIn("Pacific/Kiritimati", now));
    expect(opened[1]).toBe(todayIn("Pacific/Pago_Pago", now));
    expect(opened[0]).not.toBe(opened[1]);
  });
});
