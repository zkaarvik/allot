/**
 * Everything under /api/plans/:planId (technical design §8). Reads come from `queries/`, writes go
 * through `services/`. A write answers `{ value, activityId, summary }`; Undo sends the activity id back.
 */
import { Hono } from "hono";
import { z } from "zod";
import { NAME_MAX, NOTES_MAX } from "../../domain/limits";
import { accountKinds } from "../../db/schema";
import { cents as toCents } from "../../domain/money";
import { monthOf, todayIn } from "../../domain/months";
import { SEARCH_MAX, searchWords } from "../../domain/registerSearch";
import type { AppEnv } from "../env";
import {
  activityList,
  accountList,
  categoryList,
  lastCategory,
  payeeList,
  REGISTER_PAGE_LIMIT,
  register,
} from "../queries/lists";
import { monthView } from "../queries/month";
import { createAccount, orderAccounts, updateAccount } from "../services/accounts";
import { ASSIGN_MANY_LIMIT, assign, assignMany, moveMoney } from "../services/assign";
import { BULK_LIMIT, bulkEdit } from "../services/bulk";
import {
  createCategories,
  createCategory,
  createGroup,
  deleteCategory,
  deleteGroup,
  orderCategories,
  orderGroups,
  updateCategory,
  updateGroup,
} from "../services/categories";
import { setMonthNotes } from "../services/notes";
import { reconcile, reconcileView } from "../services/reconcile";
import { shareLines, unshareLines, updateSharedItem } from "../services/sharedItems";
import {
  createTransaction,
  createTransfer,
  deleteTransaction,
  setCleared,
  updateTransaction,
  updateTransfer,
} from "../services/transactions";
import { rebuildTotals } from "../services/totals";
import { createPlan, planHoldsMoney, updatePlan } from "../services/settings";
import { redoInPlan, undoInPlan } from "../services/undo";
import { approvalRoutes } from "./approvals";
import { connectionRoutes } from "./connections";
import { reportRoutes } from "./reports";
import { scheduledRoutes } from "./scheduled";
import { settleRoutes } from "./settle";
import { importFileRoutes } from "./importFile";
import { importYnabRoutes } from "./importYnab";
import { amount, cents, currency, date, id, month, valid, writeContext } from "./shared";

const name = z.string().trim().min(1).max(NAME_MAX);
const sort = z.number().int().min(-1_000_000).max(1_000_000);
const memo = z.string().max(500).nullish();

const line = z.object({ id: id.optional(), categoryId: id.nullable(), amount, memo });
/** A line as it was, whose amount can be from before there was a limit. */
const openedLines = z
  .array(line.extend({ amount: cents }))
  .min(1)
  .max(50);
const transaction = z.object({
  accountId: id,
  date,
  payee: z.string().max(200).nullish(),
  memo,
  cleared: z.enum(["uncleared", "cleared"]).optional(),
  /** Each line is a statement in the write's batch, so splits are capped well under D1's limits. */
  lines: z.array(line).min(1).max(50),
});
const newTransaction = transaction.extend({ shared: z.boolean().optional() });
/** What the form held when it was opened, so what someone else changed since is kept (technical design §6.4). */
const changedTransaction = transaction.extend({ opened: transaction.extend({ lines: openedLines }).optional() });
const transfer = z.object({
  amount: amount.refine((n) => n > 0, "must be above 0"),
  date,
  memo,
  categoryId: id.nullish(),
  /** Instead of `categoryId`, for one split across categories: the budget side's lines. */
  lines: transaction.shape.lines.optional(),
});
/** A transfer's amounts as cents. */
const transferCents = <T extends z.infer<typeof transfer>>(input: T) => ({
  ...input,
  amount: toCents(input.amount),
  lines: input.lines?.map((l) => ({ ...l, amount: toCents(l.amount) })),
});

const changedTransfer = transfer.extend({
  opened: transfer.extend({ amount: cents, lines: openedLines.optional() }).optional(),
});

/** Lines with their amounts as `Cents`. */
const withCents = <T extends { lines: z.infer<typeof line>[] }>(input: T) => ({
  ...input,
  lines: input.lines.map((l) => ({ ...l, amount: toCents(l.amount) })),
});

/** Ids separated by commas. */
const idList = z
  .string()
  .max(20_000)
  .optional()
  .transform((v) => v?.split(",").filter(Boolean));

export const planRoutes = new Hono<AppEnv>()
  // A new plan, in the currency chosen now (technical design §6.5).
  .post("/", valid("json", z.object({ name, personName: name, currency })), async (c) => {
    const plan = await createPlan(c.var.db, c.var.user, c.req.valid("json"));
    return c.json(
      { plan: { id: plan.id, name: plan.name, personName: plan.personName, currency: plan.currency } },
      201,
    );
  })

  // The plan's name, whose money it is, and its currency while it holds none.
  .get("/:planId/settings", async (c) => {
    const { plan } = c.var;
    return c.json({
      name: plan.name,
      personName: plan.personName,
      currency: plan.currency,
      currencyLocked: await planHoldsMoney(c.var.db, plan.id),
    });
  })
  .put(
    "/:planId/settings",
    valid("json", z.object({ name: name.optional(), personName: name.optional(), currency: currency.optional() })),
    async (c) => {
      const plan = await updatePlan(c.var.db, c.var.user, c.var.plan, c.req.valid("json"));
      return c.json({
        name: plan.name,
        personName: plan.personName,
        currency: plan.currency,
        currencyLocked: await planHoldsMoney(c.var.db, plan.id),
      });
    },
  )

  // Reads
  .get("/:planId/months/:month", valid("param", z.object({ planId: id, month })), async (c) =>
    c.json(
      await monthView(
        c.var.db,
        c.var.plan.id,
        c.req.valid("param").month,
        monthOf(todayIn(c.var.household.timeZone, Date.now())),
      ),
    ),
  )
  .get("/:planId/accounts", async (c) => c.json({ accounts: await accountList(c.var.db, c.var.plan.id) }))
  .get("/:planId/categories", async (c) => c.json({ groups: await categoryList(c.var.db, c.var.plan.id) }))
  // Payees to choose from while typing, and the category one was last given (product plan §5.3).
  .get("/:planId/payees", async (c) => c.json({ payees: await payeeList(c.var.db, c.var.plan.id) }))
  .get("/:planId/payees/:payeeId/category", async (c) =>
    c.json({ categoryId: await lastCategory(c.var.db, c.var.plan.id, c.req.param("payeeId")) }),
  )
  .get(
    "/:planId/transactions",
    valid(
      "query",
      z.object({
        accountId: id.optional(),
        cursor: z.string().max(100).optional(),
        through: z.string().max(100).optional(),
        limit: z.coerce.number().int().min(1).max(REGISTER_PAGE_LIMIT).default(50),
        shared: z.enum(["to_share", "on_tab", "settled"]).optional(),
        search: z.string().max(SEARCH_MAX).optional(),
        categories: idList,
        accounts: idList,
        from: date.optional(),
        to: date.optional(),
        min: z.coerce.number().int().min(0).optional(),
        max: z.coerce.number().int().min(0).optional(),
        status: z.enum(["uncleared", "cleared", "reconciled", "pending"]).optional(),
      }),
    ),
    async (c) => {
      const { search, ...query } = c.req.valid("query");
      return c.json(
        await register(c.var.db, c.var.plan.id, { ...query, search: searchWords(search ?? "", c.var.plan.currency) }),
      );
    },
  )
  .get(
    "/:planId/activity",
    valid(
      "query",
      z.object({
        before: z.coerce.number().int().optional(),
        limit: z.coerce.number().int().min(1).max(100).default(50),
      }),
    ),
    async (c) => c.json({ entries: await activityList(c.var.db, c.var.plan.id, c.var.user.id, c.req.valid("query")) }),
  )

  // Accounts
  .post(
    "/:planId/accounts",
    valid(
      "json",
      z.object({
        name,
        kind: z.enum(accountKinds),
        onBudget: z.boolean().optional(),
        startingBalance: amount,
        date: date.optional(),
      }),
    ),
    async (c) => {
      const input = c.req.valid("json");
      return c.json(
        await createAccount(writeContext(c), { ...input, startingBalance: toCents(input.startingBalance) }),
        201,
      );
    },
  )
  .patch(
    "/:planId/accounts/:accountId",
    valid("json", z.object({ name: name.optional(), sort: sort.optional(), closed: z.boolean().optional() })),
    async (c) => c.json(await updateAccount(writeContext(c), c.req.param("accountId"), c.req.valid("json"))),
  )

  // Reconciling: what to compare, then marking what the bank has cleared.
  .get("/:planId/accounts/:accountId/reconcile", async (c) =>
    c.json(await reconcileView(c.var.db, c.var.plan.id, c.req.param("accountId"))),
  )
  .post(
    "/:planId/accounts/:accountId/reconcile",
    valid("json", z.object({ balance: amount, clearedBalance: cents, adjust: z.boolean().optional() })),
    async (c) => {
      const input = c.req.valid("json");
      return c.json(
        await reconcile(writeContext(c), c.req.param("accountId"), {
          ...input,
          balance: toCents(input.balance),
          clearedBalance: toCents(input.clearedBalance),
        }),
      );
    },
  )

  .put("/:planId/account-order", valid("json", z.object({ accountIds: z.array(id).max(500) })), async (c) =>
    c.json(await orderAccounts(writeContext(c), c.req.valid("json").accountIds)),
  )

  // Groups and categories
  .post("/:planId/groups", valid("json", z.object({ name, sort: sort.optional() })), async (c) =>
    c.json(await createGroup(writeContext(c), c.req.valid("json")), 201),
  )
  .patch(
    "/:planId/groups/:groupId",
    valid("json", z.object({ name: name.optional(), sort: sort.optional(), hidden: z.boolean().optional() })),
    async (c) => c.json(await updateGroup(writeContext(c), c.req.param("groupId"), c.req.valid("json"))),
  )
  .post("/:planId/categories", valid("json", z.object({ groupId: id, name, sort: sort.optional() })), async (c) =>
    c.json(await createCategory(writeContext(c), c.req.valid("json")), 201),
  )
  // Several groups with their categories at once: choosing them for a new plan.
  .post(
    "/:planId/category-groups",
    valid(
      "json",
      z.object({
        groups: z
          .array(z.object({ id: id.optional(), name, categories: z.array(name).min(1).max(50) }))
          .min(1)
          .max(20),
      }),
    ),
    async (c) => c.json(await createCategories(writeContext(c), c.req.valid("json")), 201),
  )
  .patch(
    "/:planId/categories/:categoryId",
    valid(
      "json",
      z.object({
        name: name.optional(),
        groupId: id.optional(),
        sort: sort.optional(),
        hidden: z.boolean().optional(),
        monthlyTarget: amount.min(0).nullable().optional(),
      }),
    ),
    async (c) => c.json(await updateCategory(writeContext(c), c.req.param("categoryId"), c.req.valid("json"))),
  )

  .delete("/:planId/groups/:groupId", async (c) => c.json(await deleteGroup(writeContext(c), c.req.param("groupId"))))
  .put("/:planId/group-order", valid("json", z.object({ groupIds: z.array(id).max(500) })), async (c) =>
    c.json(await orderGroups(writeContext(c), c.req.valid("json").groupIds)),
  )
  .put("/:planId/groups/:groupId/order", valid("json", z.object({ categoryIds: z.array(id).max(500) })), async (c) =>
    c.json(await orderCategories(writeContext(c), c.req.param("groupId"), c.req.valid("json").categoryIds)),
  )
  .delete(
    "/:planId/categories/:categoryId",
    valid("query", z.object({ moveTo: id.optional(), merge: z.literal("true").optional() })),
    async (c) =>
      c.json(
        await deleteCategory(writeContext(c), c.req.param("categoryId"), {
          moveTo: c.req.valid("query").moveTo,
          merge: c.req.valid("query").merge === "true",
        }),
      ),
  )

  // Months
  .put(
    "/:planId/months/:month/notes",
    valid("param", z.object({ planId: id, month })),
    valid("json", z.object({ notes: z.string().max(NOTES_MAX) })),
    async (c) =>
      c.json(
        await setMonthNotes(writeContext(c), { month: c.req.valid("param").month, notes: c.req.valid("json").notes }),
      ),
  )

  // Assigning
  .post(
    "/:planId/months/:month/assigned",
    valid("param", z.object({ planId: id, month })),
    valid(
      "json",
      z.object({
        amounts: z
          .array(z.object({ categoryId: id, amount: cents }))
          .min(1)
          .max(ASSIGN_MANY_LIMIT),
        reason: z.enum(["targets"]).optional(),
      }),
    ),
    async (c) => {
      const input = c.req.valid("json");
      return c.json(
        await assignMany(writeContext(c), {
          month: c.req.valid("param").month,
          amounts: input.amounts.map((a) => ({ categoryId: a.categoryId, amount: toCents(a.amount) })),
          reason: input.reason,
        }),
      );
    },
  )
  .put(
    "/:planId/months/:month/assigned/:categoryId",
    valid("param", z.object({ planId: id, month, categoryId: id })),
    valid("json", z.object({ amount })),
    async (c) => {
      const { month: m, categoryId } = c.req.valid("param");
      return c.json(
        await assign(writeContext(c), { categoryId, month: m, amount: toCents(c.req.valid("json").amount) }),
      );
    },
  )
  .post(
    "/:planId/months/:month/moves",
    valid("param", z.object({ planId: id, month })),
    valid("json", z.object({ fromCategoryId: id, toCategoryId: id, amount })),
    async (c) => {
      const input = c.req.valid("json");
      return c.json(
        await moveMoney(writeContext(c), {
          ...input,
          month: c.req.valid("param").month,
          amount: toCents(input.amount),
        }),
        201,
      );
    },
  )

  // Transactions and transfers
  .post("/:planId/transactions", valid("json", newTransaction), async (c) => {
    const input = c.req.valid("json");
    return c.json(
      await createTransaction(writeContext(c), {
        ...input,
        lines: input.lines.map((l) => ({ ...l, amount: toCents(l.amount) })),
      }),
      201,
    );
  })
  .put("/:planId/transactions/:transactionId", valid("json", changedTransaction), async (c) => {
    const { opened, ...input } = c.req.valid("json");
    return c.json(
      await updateTransaction(writeContext(c), c.req.param("transactionId"), {
        ...withCents(input),
        opened: opened && withCents(opened),
      }),
    );
  })
  .delete("/:planId/transactions/:transactionId", async (c) =>
    c.json(await deleteTransaction(writeContext(c), c.req.param("transactionId"))),
  )
  // Many at once, from the register's selection.
  .post(
    "/:planId/transactions/bulk",
    valid(
      "json",
      z.object({
        transactionIds: z.array(id).min(1).max(BULK_LIMIT),
        change: z.discriminatedUnion("kind", [
          z.object({ kind: z.literal("categorise"), categoryId: id }),
          z.object({
            kind: z.literal("cleared"),
            cleared: z.boolean(),
            shownCleared: z.array(id).max(BULK_LIMIT).optional(),
            shownUncleared: z.array(id).max(BULK_LIMIT).optional(),
          }),
          z.object({ kind: z.literal("share"), shared: z.boolean() }),
          z.object({ kind: z.literal("delete") }),
        ]),
      }),
    ),
    async (c) => c.json(await bulkEdit(writeContext(c), c.req.valid("json"))),
  )
  // Shared lines (product plan §6.1): tick, untick, and change the split or shared part.
  .post(
    "/:planId/shared",
    valid(
      "json",
      z.object({
        lineIds: z.array(id).min(1).max(50),
        payerShareBps: z.number().int().min(0).max(10_000).optional(),
        sharedAmount: cents.optional(),
      }),
    ),
    async (c) => c.json(await shareLines(writeContext(c), c.req.valid("json")), 201),
  )
  .post("/:planId/shared/remove", valid("json", z.object({ lineIds: z.array(id).min(1).max(50) })), async (c) =>
    c.json(await unshareLines(writeContext(c), c.req.valid("json").lineIds)),
  )
  .patch(
    "/:planId/shared/:itemId",
    valid(
      "json",
      z.object({
        payerShareBps: z.number().int().min(0).max(10_000).optional(),
        sharedAmount: cents.optional(),
        sharedCategoryId: id.nullable().optional(),
      }),
    ),
    async (c) => c.json(await updateSharedItem(writeContext(c), c.req.param("itemId"), c.req.valid("json"))),
  )
  .put(
    "/:planId/transactions/:transactionId/cleared",
    // `shown` is the mark on the screen when it was pressed.
    valid("json", z.object({ cleared: z.boolean(), shown: z.enum(["uncleared", "cleared", "reconciled"]).optional() })),
    async (c) => {
      const { cleared, shown } = c.req.valid("json");
      return c.json(await setCleared(writeContext(c), c.req.param("transactionId"), cleared, shown));
    },
  )
  .post("/:planId/transfers", valid("json", transfer.extend({ fromAccountId: id, toAccountId: id })), async (c) => {
    const input = c.req.valid("json");
    return c.json(await createTransfer(writeContext(c), transferCents(input)), 201);
  })
  .put("/:planId/transfers/:transactionId", valid("json", changedTransfer), async (c) => {
    const { opened, ...input } = c.req.valid("json");
    return c.json(
      await updateTransfer(writeContext(c), c.req.param("transactionId"), {
        ...transferCents(input),
        opened: opened && transferCents(opened),
      }),
    );
  })

  // Stored totals: rewrite them from transactions and assignments, after a migration that changes how
  // they're worked out (technical design §6.2). They're derived, so this changes no one's data.
  .post("/:planId/totals/rebuild", async (c) =>
    c.json({
      rowsChanged: await rebuildTotals(c.var.db, c.var.plan.id, monthOf(todayIn(c.var.household.timeZone, Date.now()))),
    }),
  )

  // The YNAB import (technical design §10.2)
  .route("/:planId/import/ynab", importYnabRoutes)
  // Bank files (product plan §5.6)
  .route("/:planId/import/file", importFileRoutes)

  // Approving (product plan §5.2)
  .route("/:planId/approvals", approvalRoutes)

  // Scheduled transactions (product plan §5.3)
  .route("/:planId/scheduled", scheduledRoutes)
  // Reports (product plan §5.7).
  .route("/:planId/reports", reportRoutes)
  // Settle up (product plan §6.3).
  .route("/:planId/settle", settleRoutes)

  // Bank connections (technical design §9)
  .route("/:planId/connections", connectionRoutes)

  // Undo and redo
  .post("/:planId/activity/:activityId/undo", async (c) =>
    c.json(await undoInPlan(writeContext(c), c.req.param("activityId"))),
  )
  .post("/:planId/activity/:activityId/redo", async (c) =>
    c.json(await redoInPlan(writeContext(c), c.req.param("activityId"))),
  );
