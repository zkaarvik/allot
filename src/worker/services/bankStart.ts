/**
 * Where banks take over from YNAB (technical design §9.7). When a plan stops following YNAB, the day of
 * its last update is where YNAB's data ends. Banks start `LOOK_BACK_DAYS` before it, since YNAB may not
 * have had everything yet; what both have is matched (`domain/bank/apply.ts`).
 */
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { addDays } from "../../domain/dates";
import { LOOK_BACK_DAYS } from "../../domain/bank/apply";
import * as s from "../../db/schema";
import type { Db } from "../env";

/** The first date a bank or a file may bring in. Null when the plan never followed YNAB, or still does. */
export async function bankStart(db: Db, planId: string): Promise<string | null> {
  const ynab = await db.query.ynabImports.findFirst({
    columns: { cutOverDate: true },
    where: and(eq(s.ynabImports.planId, planId), isNotNull(s.ynabImports.acceptedAt)),
  });
  return ynab?.cutOverDate ? addDays(ynab.cutOverDate, -LOOK_BACK_DAYS) : null;
}

/**
 * In a query on `accounts`: the date the account's first bank starts from, for one that came from YNAB and
 * no bank has fed yet. Null for any other, whose start is chosen when it's linked.
 */
export const takesOverFrom = sql<string | null>`(
  select date(y.cut_over_date, ${`-${LOOK_BACK_DAYS} days`}) from ynab_imports y
  where y.plan_id = accounts.plan_id and y.accepted_at is not null and accounts.ynab_id is not null
    and not exists (select 1 from account_sources f where f.account_id = accounts.id))`;
