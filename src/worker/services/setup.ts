/**
 * Setting up someone new (technical design §5): Cloudflare Access has let their email in, but Allot has no
 * user with it. The first person makes the household; everyone after them joins it. Each gets a plan of
 * their own, or takes one already made for them.
 */
import { and, asc, eq, isNull } from "drizzle-orm";
import { ulid } from "ulid";
import { isBankCountry } from "../../domain/household";
import { isTimeZone } from "../../domain/months";
import * as s from "../../db/schema";
import type { Db } from "../env";
import { conflict, invalid } from "./errors";
import { newPlan } from "./settings";

/**
 * The first household's ID is fixed, so when two people set Allot up at the same moment the second one's
 * batch fails on it, and they join the first one's household instead of making another.
 */
const FIRST_HOUSEHOLD_ID = "01ALLOTHOUSEHOLD0000000000";

export interface SetupInput {
  /** The person's name, also used for whose money a new plan tracks. */
  name: string;
  plan: { id: string } | { name: string; currency: string };
  /** Only used by the first person; the household keeps its own settings after that. */
  household: { bankCountry: string; timeZone: string };
}

/** The household a new person joins, or null when they're the first. */
async function householdToJoin(db: Db): Promise<s.Household | null> {
  const found = await db.select().from(s.households).limit(2);
  if (found.length > 1) {
    throw conflict(
      "household_unclear",
      "There's more than one household here, so Allot can't tell which one you're joining.",
    );
  }
  return found[0] ?? null;
}

/** Plans that don't open first for anyone: one may have been made for the person joining. */
function plansWithoutSomeone(db: Db, householdId: string) {
  return db
    .select({ id: s.plans.id, name: s.plans.name, personName: s.plans.personName })
    .from(s.plans)
    .leftJoin(s.users, eq(s.users.defaultPlanId, s.plans.id))
    .where(and(eq(s.plans.householdId, householdId), isNull(s.users.id)))
    .orderBy(asc(s.plans.name));
}

/** What the setup screen needs: whether there's a household to join, its people, and plans waiting for someone. */
export async function setupView(db: Db, email: string) {
  await refuseIfSetUp(db, email);
  const household = await householdToJoin(db);
  if (!household) return { email, joining: null };
  const [people, plans, first] = await Promise.all([
    db
      .select({ name: s.users.name })
      .from(s.users)
      .where(eq(s.users.householdId, household.id))
      .orderBy(asc(s.users.name)),
    plansWithoutSomeone(db, household.id),
    db.query.plans.findFirst({
      columns: { currency: true },
      where: eq(s.plans.householdId, household.id),
      orderBy: asc(s.plans.createdAt),
    }),
  ]);
  // Plans can only share expenses in the same currency, so a new one starts with the household's.
  return { email, joining: { people: people.map((p) => p.name), plans, currency: first?.currency ?? null } };
}

async function refuseIfSetUp(db: Db, email: string) {
  const user = await db.query.users.findFirst({ columns: { id: true }, where: eq(s.users.email, email) });
  if (user) throw conflict("already_set_up", "Your plan is already set up. Reload the page to open it.");
}

/** Adds the person, their plan and, for the first person, the household: all of it or none. */
export async function setUp(db: Db, email: string, input: SetupInput, now = Date.now()): Promise<{ planId: string }> {
  if (!isBankCountry(input.household.bankCountry)) {
    throw invalid(
      "bank_country_unknown",
      `Allot can't link banks in ${input.household.bankCountry}. Choose one of the countries Plaid serves.`,
    );
  }
  if (!isTimeZone(input.household.timeZone)) {
    throw invalid(
      "time_zone_unknown",
      `${input.household.timeZone} isn't a time zone. Use one like America/Vancouver.`,
    );
  }
  for (let attempt = 1; ; attempt++) {
    await refuseIfSetUp(db, email);
    const existing = await householdToJoin(db);
    const householdId = existing?.id ?? FIRST_HOUSEHOLD_ID;
    const user: s.User = {
      id: ulid(now),
      householdId,
      email,
      name: input.name,
      defaultPlanId: null,
      createdAt: now,
      updatedAt: now,
    };
    const addHousehold = existing
      ? []
      : [
          db.insert(s.households).values({
            id: householdId,
            name: `${input.name}'s household`,
            ...input.household,
            createdAt: now,
            updatedAt: now,
          }),
        ];

    try {
      if ("id" in input.plan) {
        const planId = input.plan.id;
        const free = existing ? await plansWithoutSomeone(db, householdId) : [];
        if (!free.some((p) => p.id === planId))
          throw conflict("plan_taken", "That plan is someone else's now. Reload the page, then choose another.");
        await db.insert(s.users).values({ ...user, defaultPlanId: planId });
        return { planId };
      }
      const { plan, insert, log } = newPlan(db, user, { ...input.plan, personName: input.name }, now);
      const addUser = db.insert(s.users).values({ ...user, defaultPlanId: plan.id });
      // In this order, so every row's household, plan and person are there before it.
      const [first, ...rest] = [...addHousehold, insert, addUser, log];
      await db.batch([first, ...rest]);
      return { planId: plan.id };
    } catch (err) {
      // Someone else was setting up at the same moment: look again, and join their household.
      if (attempt === 1 && isUniqueConflict(err)) continue;
      throw err;
    }
  }
}

function isUniqueConflict(err: unknown): boolean {
  for (let e: unknown = err; e; e = (e as { cause?: unknown }).cause) {
    if (String((e as Error).message ?? e).includes("UNIQUE constraint failed")) return true;
  }
  return false;
}
