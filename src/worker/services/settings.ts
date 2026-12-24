/**
 * Plans and the household's settings: making a plan in a currency, renaming it, and the household's
 * bank country and time zone (product plan §3.2, technical design §6.5). A plan's currency is chosen
 * when it's made and can change only while the plan holds no money, since every stored amount is in
 * its minor unit and Allot never converts.
 */
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { ulid } from "ulid";
import { currencyName } from "../../domain/currency";
import { isBankCountry } from "../../domain/household";
import { isPlanCurrency } from "../../domain/money";
import { DEFAULT_TIME_ZONE, isTimeZone } from "../../domain/months";
import * as s from "../../db/schema";
import type { Db } from "../env";
import { conflict, invalid, notFound } from "./errors";

/** The household's time zone, where "today" is decided for its plans. */
export async function householdTimeZone(db: Db, householdId: string): Promise<string> {
  const household = await db.query.households.findFirst({
    columns: { timeZone: true },
    where: eq(s.households.id, householdId),
  });
  return household?.timeZone ?? DEFAULT_TIME_ZONE;
}

/** What a provider needs from a plan and its household: amounts in the plan's currency, banks in its country. */
export async function planBankSettings(
  db: Db,
  planId: string,
): Promise<{ currency: string; bankCountry: string; timeZone: string }> {
  const [found] = await db
    .select({ currency: s.plans.currency, bankCountry: s.households.bankCountry, timeZone: s.households.timeZone })
    .from(s.plans)
    .innerJoin(s.households, eq(s.households.id, s.plans.householdId))
    .where(eq(s.plans.id, planId));
  if (!found) throw notFound("plan_not_found", "This plan doesn't exist in your household.");
  return found;
}

/**
 * Whether the plan holds any amount: a transaction (deleted ones too, since Undo can bring them
 * back), money assigned, a scheduled transaction, a monthly target, a bank link or a YNAB import.
 * Its currency is fixed from then on.
 */
export async function planHoldsMoney(db: Db, planId: string): Promise<boolean> {
  const [row] = await db
    .select({
      held: sql<number>`(
        exists (select 1 from ${s.transactions} where ${s.transactions.planId} = ${planId})
        or exists (select 1 from ${s.assignments} where ${s.assignments.planId} = ${planId})
        or exists (select 1 from ${s.scheduledTransactions} where ${s.scheduledTransactions.planId} = ${planId})
        or exists (select 1 from ${s.categories} where ${and(eq(s.categories.planId, planId), isNotNull(s.categories.monthlyTarget))})
        or exists (select 1 from ${s.connections} where ${s.connections.planId} = ${planId})
        or exists (select 1 from ${s.ynabImports} where ${s.ynabImports.planId} = ${planId})
        or exists (select 1 from ${s.ynabUploads} where ${s.ynabUploads.planId} = ${planId})
      )`,
    })
    .from(sql`(select 1)`);
  return Boolean(row?.held);
}

function checkCurrency(currency: string) {
  if (!isPlanCurrency(currency))
    throw invalid(
      "currency_unknown",
      `${currency} isn't a currency Allot knows. Use an ISO 4217 code, such as CAD or USD.`,
    );
}

export interface NewPlan {
  name: string;
  personName: string;
  currency: string;
}

/** An empty plan in the person's household, with the statements that add it and its activity entry. */
export function newPlan(db: Db, user: s.User, input: NewPlan, now: number) {
  checkCurrency(input.currency);
  const plan: s.Plan = {
    id: ulid(now),
    householdId: user.householdId,
    name: input.name,
    personName: input.personName,
    currency: input.currency,
    settlementAccountId: null,
    createdAt: now,
    updatedAt: now,
  };
  const log = db.insert(s.activityLog).values({
    id: ulid(now),
    householdId: user.householdId,
    planId: plan.id,
    actorUserId: user.id,
    at: now,
    action: "plan.create",
    summary: `Made ${plan.name}, in ${currencyName(plan.currency)}`,
    undo: { changes: [] },
    undoable: false,
  });
  return { plan, insert: db.insert(s.plans).values(plan), log };
}

/** Makes an empty plan in the household. Everyone in the household can open it (product plan D4). */
export async function createPlan(db: Db, user: s.User, input: NewPlan, now = Date.now()): Promise<s.Plan> {
  const { plan, insert, log } = newPlan(db, user, input, now);
  await db.batch([insert, log]);
  return plan;
}

/** Renames a plan, or changes its currency while it holds no money (422 `currency_locked` after). */
export async function updatePlan(
  db: Db,
  user: s.User,
  plan: s.Plan,
  input: Partial<NewPlan>,
  now = Date.now(),
): Promise<s.Plan> {
  const currency = input.currency ?? plan.currency;
  if (currency !== plan.currency) {
    checkCurrency(currency);
    if (await planHoldsMoney(db, plan.id)) {
      throw conflict(
        "currency_locked",
        `${plan.name} is already in use in ${currencyName(plan.currency)}, so its currency can't change. Make a new plan for ${currencyName(currency)}.`,
      );
    }
  }
  const after: s.Plan = {
    ...plan,
    name: input.name ?? plan.name,
    personName: input.personName ?? plan.personName,
    currency,
    updatedAt: now,
  };
  const changed = [
    after.name !== plan.name && `renamed to ${after.name}`,
    after.personName !== plan.personName && `for ${after.personName}`,
    currency !== plan.currency && `in ${currencyName(currency)}`,
  ].filter(Boolean);
  if (changed.length === 0) return plan;
  await db.batch([
    db
      .update(s.plans)
      .set({ name: after.name, personName: after.personName, currency, updatedAt: now })
      .where(eq(s.plans.id, plan.id)),
    db.insert(s.activityLog).values({
      id: ulid(now),
      householdId: plan.householdId,
      planId: plan.id,
      actorUserId: user.id,
      at: now,
      action: "plan.update",
      summary: `Changed ${plan.name}: ${changed.join(", ")}`,
      undo: { changes: [] },
      undoable: false,
    }),
  ]);
  return after;
}

/** The household's bank country and time zone. Every plan in the household follows them. */
export async function updateHousehold(
  db: Db,
  user: s.User,
  input: { bankCountry?: string | undefined; timeZone?: string | undefined; importDailyLimit?: boolean | undefined },
  now = Date.now(),
): Promise<s.Household> {
  if (input.bankCountry !== undefined && !isBankCountry(input.bankCountry)) {
    throw invalid(
      "bank_country_unknown",
      `Allot can't link banks in ${input.bankCountry}. Choose one of the countries Plaid serves.`,
    );
  }
  if (input.timeZone !== undefined && !isTimeZone(input.timeZone)) {
    throw invalid("time_zone_unknown", `${input.timeZone} isn't a time zone. Use one like America/Vancouver.`);
  }
  const household = await db.query.households.findFirst({ where: eq(s.households.id, user.householdId) });
  if (!household) throw notFound("household_not_found", "Your household doesn't exist.");
  const after = {
    ...household,
    bankCountry: input.bankCountry ?? household.bankCountry,
    timeZone: input.timeZone ?? household.timeZone,
    importDailyLimit: input.importDailyLimit ?? household.importDailyLimit,
    updatedAt: now,
  };
  await db
    .update(s.households)
    .set({
      bankCountry: after.bankCountry,
      timeZone: after.timeZone,
      importDailyLimit: after.importDailyLimit,
      updatedAt: now,
    })
    .where(eq(s.households.id, household.id));
  return after;
}
