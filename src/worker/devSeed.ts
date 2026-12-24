import { households, plans, users } from "../db/schema";
import type { Db } from "./env";

/**
 * Made-up data for local development (never real data, technical design §24):
 * one household with two people and a plan each. Safe to run more than once.
 */
export const DEV_SEED = {
  household: { id: "01JDEVHOUSEHOLD00000000000", name: "Test household" },
  plans: [
    { id: "01JDEVPLANSAM0000000000000", name: "Sam's plan", personName: "Sam" },
    { id: "01JDEVPLANRILEY00000000000", name: "Riley's plan", personName: "Riley" },
  ],
  users: [
    {
      id: "01JDEVUSERSAM0000000000000",
      email: "sam@allot.test",
      name: "Sam",
      defaultPlanId: "01JDEVPLANSAM0000000000000",
    },
    {
      id: "01JDEVUSERRILEY00000000000",
      email: "riley@allot.test",
      name: "Riley",
      defaultPlanId: "01JDEVPLANRILEY00000000000",
    },
  ],
} as const;

export async function seedDevData(db: Db) {
  const householdId = DEV_SEED.household.id;
  await db.batch([
    db.insert(households).values(DEV_SEED.household).onConflictDoNothing(),
    db
      .insert(plans)
      .values(DEV_SEED.plans.map((p) => ({ ...p, householdId })))
      .onConflictDoNothing(),
    db
      .insert(users)
      .values(DEV_SEED.users.map((u) => ({ ...u, householdId })))
      .onConflictDoNothing(),
  ]);
}
