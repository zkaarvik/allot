# Allot — Technical Design

How Allot is built. [product-plan.md](product-plan.md) says what it does and why; where the two disagree, the product plan is right and this doc needs fixing. To run and change the code, start with [development.md](development.md).

- Comments in the code cite the sections here, so **section numbers stay the same**. Decisions have numbers too: T1 to T11 are in §22, and D1 to D37 in the product plan.
- What's planned but doesn't exist is in §20.

---

## 1. Summary

| Area | Choice | Why |
|---|---|---|
| Hosting | **Cloudflare Workers, free plan.** The YNAB import stays inside it, over a few days (§10.4). | Costs nothing, and a two-user app fits easily. |
| Front end | **React + Vite**, TanStack Router, TanStack Query, TanStack Virtual, Tailwind | A single-page app served as static files: no server rendering inside the 10 ms CPU limit, and offline read-only comes naturally. |
| PWA | `vite-plugin-pwa` + Query cache saved to IndexedDB | Installable phone app that opens offline, read-only. |
| API | **Hono** on a Worker, **zod** validation, Hono's typed client (`hc`) | Tiny, built for Workers, and types are checked from server to client with no code generation. |
| Database | **Cloudflare D1** (SQLite) with **Drizzle ORM** | Free, managed, point-in-time restore, migrations. |
| Background work | Cron Triggers, **Cloudflare Workflows** for bank sync | Daily sync and retries without a server. Workflows are on the free plan. |
| Bank data | **Plaid** (Trial plan) behind a provider interface, with a **Fake** provider for development | See product plan §7. |
| Identity | **Cloudflare Access** in front of everything; the Worker verifies the Access JWT | No login code. |
| Backups | D1 Time Travel (7 days) + weekly export to **R2** | Losing the server must never lose years of history. |
| Money | **Integer cents** (the currency's minor unit) everywhere | Exact, simple and fast. See §6.5 for the alternatives. |
| Language | TypeScript, strict | |

## 2. Architecture

```
          Browser / installed PWA
          ┌──────────────────────────────────────────┐
          │ React app (static files)                 │
          │  TanStack Router · Query (cache→IndexedDB)│
          │  Hono typed client ──────────┐           │
          └──────────────────────────────┼───────────┘
                                         │ HTTPS
   ┌─────────────────────────────────────┼─────────────────────────┐
   │ Cloudflare Access (chosen emails; bypass: /api/webhooks/plaid)  │
   └─────────────────────────────────────┼─────────────────────────┘
                                         ▼
   ┌───────────────────────────────────────────────────────────────┐
   │ Worker "allot"                                                 │
   │  static assets ── served by Cloudflare without running code    │
   │  Hono app  /api/*  (identity → zod → services → D1)            │
   │  scheduled()  daily bank sync, scheduled entries, weekly backup│
   │  Workflows  SyncConnection, BackupDatabase                     │
   └───────┬──────────────────────┬────────────────────┬────────────┘
           ▼                      ▼                    ▼
        D1 "allot"           Plaid API           R2 "allot-backups"
```

One Worker serves both the static front end and the API. Cloudflare serves static files directly, so they don't count as Worker requests and use no CPU. Only `/api/*` runs the Worker.

## 3. Repository layout

```
src/
  client/            React app
    routes/          TanStack Router file routes
    ui/              shared components; each screen has its own folder beside it
    lib/api.ts       Hono typed client + Query helpers
    lib/connection.ts  online, offline or signed out; refuses changes unless online
    lib/savedData.ts   the Query cache kept on the device
    lib/appUpdate.ts   the service worker and new versions
  worker/
    index.ts         Hono app, scheduled(), Workflow exports
    routes/          one file per API area (plan, transactions, approvals, settle, import, connections, …)
    services/        business operations; each write goes through here
    providers/       bank providers: plaid/, fake/
    identity.ts      Access JWT verification, dev picker
    crypto.ts        token encryption
  domain/            pure TypeScript, no I/O, used by client and worker
    money.ts         cents parsing/formatting, rounding
    budget.ts        the budget engine (§6)
    settlement.ts    settle-up math
    bank/            bank shapes (types.ts) and the apply pipeline's decisions (apply.ts): dedup, pending→posted, matching
    bankNames.ts     payee names from the bank's text
    ynab/            YNAB export → Allot mapping
  db/
    schema.ts        Drizzle schema
migrations/          SQL migrations (drizzle-kit)
scripts/
  ynab-export.ts     downloads a YNAB plan as JSON into private/
  deploy.ts          sets up and deploys Allot (§16)
  source.ts          whether a folder's packages are up to date and its changes committed (§18)
e2e/                 end-to-end tests (Playwright)
docs/
private/             real data, git-ignored
```

`domain/` is shared code. The client uses it for instant feedback (for example, previewing a settlement) and the Worker uses it for the real write. The Worker's result is always the one that's kept.

## 4. Local development

- **`npm run dev`** starts Vite with Cloudflare's Vite plugin (`@cloudflare/vite-plugin`). The front end has hot reload, and the API runs inside `workerd`, the same runtime as production, on the same local address.
- **Cloudflare tooling:** the project uses Cloudflare's `cf` CLI and a TypeScript `cloudflare.config.ts` (the successor to Wrangler and `wrangler.jsonc`). Cloudflare's Vite plugin, the Vitest plugin and `cf` all read it. `npm run types` generates the Worker's `Env` type from it.
- **D1 locally** lives in `.cloudflare/state/` (git-ignored). `npm run db:migrate:local` applies migrations. `cf` can't run queries against the local database, so made-up dev data is created through the app: the dev picker's **Add test users** button calls `/api/dev/seed`.
- **Identity locally:** there's no Cloudflare Access, so a dev-only picker chooses who you are (a cookie). It only works when `ENVIRONMENT=development` and is refused in production.
- **Bank data locally:** the Fake provider is always there. With Sandbox keys in `.dev.vars`, Plaid's Sandbox is offered too. Production keys are never in `.dev.vars`.
- **Real YNAB data locally:** `npm run ynab:export` writes to `private/`, which git ignores. Import it through the app as you would in production. Local D1 has no daily limits, so re-run it as often as needed.
- **Plaid webhooks locally:** Plaid can't reach localhost. `npm run plaid:tunnel` opens a tunnel that passes on only its webhooks ([development.md](development.md)). Tests call the webhook handler directly.

## 5. Identity and access

**Who you are**
- **Cloudflare Access** protects the whole hostname and only lets in the household's emails. The session is long (for example 30 days), so the phone app rarely asks to sign in.
- **The Worker checks the Access token** (`Cf-Access-Jwt-Assertion`) on every `/api/*` request: the signature against the team's public keys, the audience tag, and expiry. It then looks up the user by email. A request without a valid token gets 403. This is a second line of defence if the Access setup ever has a gap. Preview URLs are off, and so is `workers.dev` unless it's the address Allot was given, so the Worker is only reachable at that one address.
- **Someone new sets themselves up.** An email Access verified but Allot doesn't know gets 403 `unknown_user` everywhere except `/api/setup`, and the home page shows the setup screen (`client/setup/SetupScreen.tsx`). `GET /api/setup` says whether there's a household to join, who's in it, and which of its plans are nobody's default. When some are, the screen names them and starts with no plan chosen, so nobody makes a second one by mistake. `POST /api/setup` adds the person with a new plan or one of those (409 `plan_taken` otherwise), and for the first person the household, in one batch (`services/setup.ts`). So **the Access policy is the list of members**. The first household has a fixed ID, so two people setting up at once end up in one. With more than one household in the database, setup is refused (409 `household_unclear`). In middleware, `verifyEmail` sets `c.var.email` and `identify` then finds `c.var.user`. For a plan's routes, `planScope` comes between them and finds the user and the plan in one query.
- **One exception:** the path `/api/webhooks/plaid` has its own Access application with a Bypass policy. That route accepts only requests signed by Plaid (§9.4) and does nothing else.

**What you can do: everything, in every plan (decided T7)**
- **There are no per-plan permissions.** Every member of the household can open, read and edit every plan in the household. Nothing is secret.
- **A plan switcher** in the header lists every plan in the household. Each user has a **default plan** (`users.default_plan_id`), which opens first. The last plan opened on a device is remembered for that device.
- **Plans aren't tied to a login.** A plan can belong to someone with no Allot account, such as a relative's. Adding one is "New plan" plus a name.
- **The activity log records who did what in which plan**, so editing someone else's plan is always visible and can be undone (§12).
- **In the API:** every plan-scoped route checks that the plan belongs to the user's household (`requirePlan`). That one check is the whole permission model. A test covers every route with a plan from another household, which must get 404.

## 6. The budget engine

### 6.1 Definitions
All amounts are integers in the plan currency's minor unit, called cents (§6.5). Inflows are positive, outflows negative. A month is `YYYY-MM`. "Today" is in the household's time zone (`households.time_zone`, `America/Vancouver` by default), through `todayIn(timeZone, now)` in `domain/months.ts`.

For each **category** `c` and **month** `m`:

```
activity(c, m)  = sum of transaction lines in c dated in m
assigned(c, m)  = what the user assigned
carry(c, m)     = max(available(c, m−1), 0)          // negatives reset (decided D2)
available(c, m) = carry(c, m) + assigned(c, m) + activity(c, m)
```

If `available(c, m)` is negative at month end, the whole shortfall is **overspending**, taken from next month's "Waiting for a job" (D2). Cards are budget accounts like chequing (product plan D1), so there's no credit overspending and no payment categories (§6.3).

For the **plan** in month `m`:

```
waiting(m) = Σ income up to and including m
           − Σ assigned in all months up to and including m
           − Σ assigned in months after m        // assigning ahead reduces it now
           − Σ overspending from months before m
```

`waiting` can be negative: assigning ahead of income is allowed (product plan D31), and it stays negative until income or money taken back fixes it.

**"Needs a category"** (product plan D19) is a virtual category with no assignments: lines with no category (other than transfers between budget accounts) are its activity. It follows the category rules above: a positive balance (an uncategorized inflow) carries forward, and a negative balance at month end is overspending, taken from next month's `waiting`. During the month it doesn't change `waiting`. This is how YNAB's "Uncategorized" behaves. The plan shows a row for it in a month with spending in it, or with money in from that month or before. Its Spent is only the lines below zero: the month view adds them up from the lines, because the stored activity has money in taken off it. With only money in, it has no amount. It shows no Available, and the column's total leaves it out. In any other month, the banner shows a reminder with only the count: the stored total has money in and out taken off each other. The count includes transactions to approve, so the register the two link to, filtered to `NEEDS_CATEGORY`, keeps those above it (`approvalsShown`, `GET …/approvals?needsCategory=true`).

In `domain/budget.ts`:
- **Income** is a category with the role `income`, one per plan in a system group. Its lines go to "Waiting for a job"; money can't be assigned to it.
- **Waiting is worked out when read**, not stored: `plan_months.funds_to_date` (income to date, less overspending to date) minus everything ever assigned. What was ever assigned is the sum of `plan_months.assigned`: a row a month, where `assignments` has one for each category too. Otherwise an assignment would rewrite every month's row. The plan screen shows this month's figure whichever month is open, past or future, as YNAB shows Ready to Assign: a past month's own figure is usually income given jobs the month after.

> **Decided (T4): all overspending is cash overspending.** Compared with real YNAB plans, matching YNAB's cards needs four extra rules for cards in credit, applied transaction by transaction in date order. Treating cards like chequing needs none, and still matches every category in every month (§10.5).

### 6.2 Stored totals
Calculating all of this from every transaction on every page load would read the whole history each time and run past D1's free read limit. So the results are stored:

- **`category_months`** (plan, month, category): assigned, activity, available, overspent. One row for every category in every month of the plan's range.
- **`plan_months`** (plan, month): income, uncategorized (the "Needs a category" activity) and how many transactions that is, total assigned, overspent carried in, funds to date. The plan's reminder about transactions that need a category adds up the months' counts instead of reading every line without one.
- **`account_totals`** (account): balance, cleared balance and transactions to approve. It's apart from `accounts`, because undo puts an account's row back whole. A missing row means all zero.

**Updating them.** Every write that changes money (a transaction line, an assignment, a transfer) knows the earliest month it touched. After the write, the engine recalculates the plan and the categories it touched from that month on, starting from the stored rows of the month before, and the service writes only the rows whose values changed.

**Keeping an old edit cheap.** The free plan gives a request 10 ms of CPU time, and time D1 spends doesn't count. So:
- **D1 adds up the lines** by month and category (`EngineSum`). Only the lines of the transactions being changed are read one by one.
- **Only the touched categories are worked out:** where the change's lines and assignments were, and where they'll be. The other lines of a split count only when the transaction's date, account, transfer or deletion changes. A category's months depend on no other's. What the rest add to each month is the plan's stored total less what the touched ones had in it (`OtherCategories`), so their rows aren't read.
- **The touched categories' months are named one by one,** so SQLite goes straight to them by the key (plan, month, category) instead of through every category's. An index by category would do the same, but costs a write for every stored row. A change that touches many of the plan's categories goes through the months whole, which then reads less.
- **Every category is worked out** when the plan reaches a month that isn't stored yet (the first change of a month, or one dated ahead), and when an account or category starts to count differently.

Measured on a Mac, without D1's own time, in a plan with about 15,000 lines over 12 years (first run, then warmed up). Cloudflare's own times will differ:

| | CPU time |
|---|---|
| Edit this month | 3.3 ms, 0.5 ms |
| Edit 2 years back | 3.8 ms, 0.7 ms |
| Edit 10 years back | 5.1 ms, 1.2 ms |
| Full rebuild | 16.2 ms, 7.7 ms |

**Where the stored months end:** at this month, or at the last later month with an assignment or a line that affects the plan. A change that touches the totals removes any after that, such as those an undone assignment stored. Each month kept ahead makes every later edit heavier, so money can be assigned only up to a year ahead (`domain/assignLimit.ts`). The services that assign and move money check it. Undo, redo, the YNAB import and updates from YNAB don't.

**What needs no recalculating.** A change to a payee, a memo or a cleared mark leaves the monthly totals alone, so it reads none of them, however old the transaction (`earliestMonth`).

**Account totals** need no engine: `totalsStatements` adds the difference each changed transaction makes to its account, in the same batch, and reads nothing for it. The YNAB import (when it finishes) and each update from YNAB add them up again from the transactions (`accountTotalsStatement`), since they store thousands at once. A reconciliation marks its transactions outside the change set, but they were cleared already, so no total changes.

**Assignments** are their own table (`assignments`), the engine's second input beside transaction lines. `category_months` is fully derived, so a rebuild can rewrite it from scratch.

The changed rows and the triggering change are written in **one D1 batch**, which is atomic. Either all of it lands or none of it does.

**Rows that are all zero aren't stored.** A missing `category_months` row means nothing happened and nothing is left, which keeps a new category from adding a row for every past month.

**A starting balance** on any budget account, a card's debt included, is income (negative for a debt), so a card's starting debt shows as "Waiting for a job" below $0 until it's covered (product plan §4.4). In a register, the category of one that's owed is called "Starting balance" instead of "Income" (`rowLabels` in `accounts/transactionForm.ts`).

**Safety net.** `domain/budget.ts` has two entry points over the same rules:
- `recalculateFrom(category, month, …)`: the incremental update above.
- `rebuild(plan)`: from scratch, from transactions and assignments only.

Then:
- **Tests:** property tests (fast-check) with random histories assert that incremental updates always equal a rebuild, before and after a change, and that one balance identity holds: the budget accounts' balances (cards negative) equal the categories' Available amounts, plus "Needs a category", plus "Waiting for a job" (overspending not yet taken from `waiting` is still in the negative Available amounts).
- **Account totals** are part of the same rebuild and the same check in the services' tests.
- **Repair:** `POST /api/plans/:planId/totals/rebuild`, from the browser console, works every stored total out again and writes only what differs. The transactions and assignments are the record, so it puts the totals right, but a long history can take more than the free plan's 10 ms and fail, changing nothing. After a release that changes how totals are worked out, run it once for each plan that's affected ([development.md](development.md), "Database changes").
- **Nothing in the live app notices a wrong total.** A nightly check is planned (§20).

**The rule: whatever writes transactions, lines or assignments keeps the stored totals right, in the same batch.** Why they're worth it: without them, D1 reads the whole history after every edit (the account list alone read 10,040 rows in a plan with 10,000 transactions, and reads 40 now), against a free limit of 5 million rows a day.

| Writer | How the totals follow |
|---|---|
| `runWrite`, undo and the second plan of a settlement included | On their own: `totalsStatements` works them out from the change set |
| `applyBankPage` (bank sync, bank files) | The same, called there |
| YNAB import, and updates from YNAB | The browser works out the months with the same engine. `accountTotalsStatement` adds up the balances |
| Reconciling and undoing it (`Planned.extra`) | Nothing to do: cleared and reconciled count the same |
| Anything else: a statement in `extra`, a migration, a change made by hand in the database | **Nothing does it.** Add it to the change set, call one of the functions above, or rebuild after |

**If one is missed,** the transactions are still right but the total is wrong, and an account's stays wrong: later changes add to it or take from it. (A category's months are worked out again when a change touches that category in that month or an earlier one. The plan's months aren't: the change is applied to their stored totals.) So a new kind of write needs a test that ends with `rebuildStatements` finding nothing to change. A test that changes rows directly runs `accountTotalsStatement` after.

### 6.3 Credit cards
- A card is a budget account (`accounts.kind = credit_card`, `on_budget`) with no special rules in the engine. Its spending is activity in its categories; a payment is a transfer between budget accounts and doesn't touch the plan; a card in credit is money like any other.
- **No payment categories.** `accounts.kind` says it's a card only for the account list, bank sync and net worth.
- **Why not YNAB's way:** to match YNAB, a payment category moves only spending the card's credit doesn't cover, refunds move money back only up to the debt, payments count in full, Ready to Assign inflows on a card aren't income, and Ready to Assign adds each card's credit at month end. All of that depends on the order of transactions within a month. When cards are paid in full, the payment categories carry no information the account balances don't.

### 6.4 Concurrent writes
D1 has no interactive transactions, so a write reads first, computes, then writes a batch. Two writers on the same plan at once (for example, a bank sync and a user edit) could each compute from stale data. To prevent this, every money-changing batch starts by claiming the next plan revision:

```sql
INSERT INTO plan_revisions (plan_id, revision) VALUES (?, ?);   -- (plan_id, revision) is unique
```

If another writer claimed that revision first, the insert fails, the whole batch rolls back, and the service re-reads and retries (up to 3 times). It's simple, and it needs nothing beyond D1. The same batch deletes the plan's older revisions, so the table keeps one row per plan.

The revision covers writes that overlap, not a form that's open for minutes. So changing a transaction or a transfer also sends `opened`, what the form held when it was opened, and `mergeFields` (`services/meanwhile.ts`) compares it with what's saved now. A field the form didn't change keeps its saved value. One changed in both, to different values, is refused with 409 `changed_meanwhile`, naming it. One line's category and amount are separate fields; a split's lines are kept or replaced together, since they have to add up, and a split transfer's amount goes with them. Without `opened`, such as from a version of the app loaded before this, everything is replaced.

**How a write is built (`worker/services/write.ts`).** A service reads what it needs and describes its write as a **change set**: rows before and after, for accounts, categories, payees, transactions, lines and assignments. `runWrite` turns that one description into the SQL, the totals update (§6.2) and the undo recipe (§12), and sends a single batch: claim the revision, apply the changes, update the totals, log the activity. The change isn't in the database yet when the totals are worked out, so the totals code reads the stored data and applies the change set in memory first.

**Trips to the database.** In production each trip takes about 45 ms and the queries in it hardly any, so a write's time is its number of trips. Reads that don't need each other's answers go in one batch (`together`): the revision with the idempotency key and what the totals need to know about the plan, then what the service needs, then the months' figures with the stored totals. Who is asking and their plan are read together, in one trip before a request's own (`planScope`). Counting it, assigning an amount makes 5 trips; it made 13 before. Undo and redo make 5 too: the change is looked up, then the rows it changed are read with the revision. `queryLimit.test.ts` counts a write's own trips, and `app.test.ts` the one before them. The list of what waits to be approved makes 3 trips the same way (10 before): what waits with its lines and the accounts, then the suggestions.

A write's `reads` (`runWrite`) go with the revision, so a service lists there all it can name before it starts. The other side of a transfer, or a transaction's payee and account, are found by a subquery in the same batch. Beyond who is asking and their plan, adding a transaction or a transfer, deleting, approving and entering a scheduled one now each make 4 trips. Changing a transaction or a transfer makes 5, because what the form names is only known once it's merged with what's saved. A change that leaves the totals alone makes fewer: 3 for a memo or a payee, 2 for marking cleared. A new payee for a bank's transaction makes one more when others waiting get it too, to find what's shared of them.

Settling a tab and undoing that change two plans. `otherPlanReads` finds the second plan, its revision and what its totals need in the write's first trip, and the preview is one trip that settling makes part of its own. The two plans' totals are then worked out at the same time (`runWrite`), so they take as long as one plan's. Settling makes 7 trips, of which 2 pairs go at once, so it waits for 5. Undoing makes 6 and waits for 4; when an e-Transfer was matched, it makes one more, to find its payee by the bank's text.

**D1 limits.** A batch counts as one query against the free plan's 50 queries per request, however many statements it holds. Each statement binds at most 100 values, and local D1 doesn't enforce the 50. So:
- **Rows are read together:** undo, bulk edits, approving, splits and assigning to many categories read their rows in one query a table, with the IDs as one JSON value (`among`, `storedRowReads`). `queryLimit.test.ts` counts the queries of the biggest changes.
- **Rows are written together:** building a statement for each row took far more than the free plan's 10 ms of CPU time for a few hundred rows. `statementsFor` turns a change set into one statement for each table and kind of change (create, update, delete), with the rows as one JSON value. The result is the same as a statement for each change in turn: a change joins an earlier statement only if no foreign key, unique index or other change to the same table depends on the order. The monthly totals are written the same way.

Measured on a Mac, without D1's own time, in a plan with about 15,000 lines (first run, then warmed up):

| | A statement a row | A statement a table |
|---|---|---|
| Recategorize 50 transactions | 13.9 ms, 6.4 ms | 8.8 ms, 2.1 ms |
| Recategorize 500 | 67.7 ms, 53.7 ms | 19.6 ms, 10.0 ms |
| Delete 500 | 55.5 ms, 38.1 ms | 14.4 ms, 6.9 ms |
| Undo a change to 500 | 62.7 ms, 56.2 ms | 10.1 ms, 7.3 ms |
| Delete a category with 336 lines | 44.1 ms, 26.7 ms | 20.5 ms, 10.9 ms |
| Delete a category with 1,971 lines | 101.2 ms, 75.7 ms | 33.2 ms, 22.4 ms |
| A page of 100 bank transactions | 30.2 ms, 11.2 ms | 15.9 ms, 6.4 ms |

The largest are still over 10 ms on a first run. A request that's stopped changes nothing, since the batch is the last thing it does.

### 6.5 How money is stored (decided T8)
Every amount is an **integer number of cents** in SQLite `INTEGER` columns and JavaScript `number`s, with a few rules.

**Why not the alternatives**

| Option | Verdict |
|---|---|
| **Floating-point dollars** (`12.34` as a JS number or SQL `REAL`) | No. `0.1 + 0.2 ≠ 0.3`, and errors add up over years of history. |
| **Decimal text or a decimal library** (`"12.34"` with `big.js`, `decimal.js`, Dinero.js) | Exact, but every sum, comparison and SQL `SUM()` needs conversions or a library. SQLite would sort and add these as text or floats. Lots of ceremony for no gain at two decimal places. |
| **Milliunits** (thousandths, like YNAB) | Exact, but only helps with three-decimal currencies or mid-calculation precision. Allot has neither: banks, Plaid and YNAB all give whole cents for CAD. |
| **BigInt cents** | Exact at any size, but JSON and SQLite handle it awkwardly. `number` is exact for integers up to 2^53, about $90 trillion in cents. |
| **Integer cents** | **Chosen.** Exact, adds up correctly in SQL, compact, and easy to read in the database. |

**Rules**
- **One type, one place.** A branded TypeScript type `Cents` (a `number` that the compiler won't mix with plain numbers) and `domain/money.ts` own all parsing, formatting, rounding and splitting. Nothing else does money arithmetic with `/` or `*`.
- **Integers at the boundaries.** zod schemas require `int()` for every amount in the API, and the database columns are `INTEGER`.
- **Conversions happen once, on the way in,** in the currency's minor unit: Plaid's decimal amounts (`fromDecimal`), YNAB's milliunits (÷10 for cents, ÷1000 for yen, and a remainder is an error), bank files (`domain/bank/file.ts`, `parseAmount` with the currency) and typed amounts (`domain/amountInput.ts`).
- **Amounts have a limit:** one that's typed or from a bank is at most `AMOUNT_MAX` (`domain/limits.ts`), 99,999,999,999 minor units or $999,999,999.99, either way. Totals can be larger. `parseAmount` and the API refuse anything past it. A typed number that isn't zero but would be kept as zero, such as `0.001` in CAD, is refused too. So is one with decimals in a currency that has none, such as `1500.50` in JPY. Other numbers, and what sums come to, are rounded to the minor unit.
- **Anything that divides** (share ratios, splitting a bill) uses basis points and the explicit rounding rules in `settlement.ts`, so the pieces always add up to the whole.
- **One currency per plan (product plan D33).** `plans.currency` (ISO 4217) is chosen when the plan is made (`POST /api/plans`) and makes "cents" mean "the currency's smallest unit". `minorUnits(currency)` in `domain/money.ts` gives its digits from ISO 4217's list kept in the code (JPY 0, BHD 3, CLF 4, everything else 2), not from `Intl`, because stored amounts depend on it and newer locale data must never change what a stored number means. `isPlanCurrency` takes the currencies in use, from a list kept in the code, and retired ones the runtime knows, so an old YNAB plan in one can be imported. It leaves out metals, funds, testing and `XXX`. The picker (`planCurrencies()`) offers only the ones in use. The list isn't read from `Intl`, which has retired ones (HRK, SLL) and can miss new ones (SLE), depending on the browser.
- **The currency is fixed once the plan holds money:** any transaction (deleted ones too, since Undo can bring them back), money assigned, a scheduled transaction, a monthly target, a bank link or a YNAB import. Before that `PUT plans/:planId/settings` can change it; after, it answers 409 `currency_locked`. There's no conversion, so a plan in another currency is a new plan.
- **Formatting:** `formatMoney(amount, currency, { sign })` uses `Intl.NumberFormat("en-CA")` with the currency's narrow symbol and its own digits, fed an exact decimal string, then puts the true minus or a plus in front. CAD is `$1,234.56` and `−$38.42`; USD is also `$1,234.56` (one currency per plan, so `US$` would only be noise), JPY `¥1,235`, EUR `€38.42`, BHD `BHD 1,234.567`. `amountText` gives plain digits for a field to edit (`1234.56`, `1235`). The client gets the plan's currency from `/api/me` through `PlanSettingsFor` in the plan layout (`client/lib/planSettings.tsx`): `<Money>` reads it, `useFormatMoney()` serves text outside it, and `useCurrency()` serves the field parsers. Activity summaries and messages on the server use `plan.currency`.
- **Known limits outside Canada.** None affects plans in CAD.
  - **The coin's words:** "every dollar has a job" (`client/ui/Coin.tsx`, `plan/PlanScreen.tsx`) reads the same in any currency. 
  - **The largest amount** is the same number of minor units in every currency, so it's Rp 999,999,999.99 in Indonesian rupiah, less than a house costs.
  - **OFX's `CURDEF`** isn't read (`domain/bank/file.ts`), so a file in another currency than the plan's is taken as the plan's.
  - **The Fake bank** (`worker/providers/fake/generate.ts`) makes amounts in cents whatever the plan's currency, so a yen plan gets amounts 100 times too large.
  - **The daily sync's time** is fixed at noon UTC in `cloudflare.config.ts` (4 a.m. Pacific).
  - **Payee name cleaning** (`cleanName` in `domain/bankNames.ts`) knows Canadian forms: Interac e-Transfers, pre-authorized debits (PAD) and bill-payment prefixes. Other countries' forms (Zelle, SEPA, Faster Payments) come through as the bank wrote them.
  - **Plaid outside Canada** is untested beyond the request's `country_codes`: Production access per country, OAuth registrations (Europe) and the institutions offered are Plaid Dashboard work.

## 7. Data model

IDs are ULIDs (text). Dates are `YYYY-MM-DD` text. Months are `YYYY-MM`. Money is integer cents. Every table has `created_at` and `updated_at`.

**People and plans**
- `users` (id, household_id, email, name, default_plan_id)
- `households` (id, name, bank_country `CA`, time_zone `America/Vancouver`): the country whose banks Plaid offers when linking (§9.4) and where "today" is decided (§6.1), for every plan in the household. `import_daily_limit` (default on): whether YNAB imports pause before the free daily limit (§10.4).
- `plans` (id, household_id, name, person_name, currency `CAD`, settlement_account_id): `currency` is ISO 4217, chosen when the plan is made and fixed once it holds money (§6.5)
  - `person_name` is whose money the plan tracks ("Mom and Dad"). It's used in copy such as "You owe Mom and Dad $12.40" and in settlement payees. It isn't linked to a login.
- `plan_revisions` (plan_id, revision): the write lock (§6.4); old rows are pruned

**Accounts**
- `accounts` (id, plan_id, name, kind `chequing|savings|cash|credit_card|line_of_credit|investment|mortgage|loan|other_asset|other_liability`, on_budget, closed, sort, last_reconciled_at, last_reconciled_balance, csv_mapping, ynab_id)
  - `csv_mapping` is the columns of the account's last CSV file, for the next one (§8).

**Categories**
- `category_groups` (id, plan_id, name, sort, hidden, deleted_at, system `null|income`)
- `categories` (id, plan_id, group_id, name, role `spending|income`, sort, hidden, deleted_at, monthly_target, ynab_id)

**Payees**
- `payees` (id, plan_id, name, ynab_id)
- `payee_names` (plan_id, bank_name, payee_id), primary key (plan_id, bank_name): the payee someone gave what the bank calls by a name. `bank_name` is `bankNameKey` of the bank's text: the cleaned name, normalized.

**Transactions**

A transaction is the money movement in one account. Its **lines** carry categories, so splits need no special case: an ordinary transaction has one line.

- `transactions` (id, plan_id, account_id, date, amount, payee_id, payee_raw, memo, status `pending|posted`, cleared `uncleared|cleared|reconciled`, needs_review, transfer_transaction_id, scheduled_id, source `manual|bank|file|ynab|settlement|adjustment`, external_id, pending_external_id, connection_account_id, vanished_at, deleted_at, created_by)
  - Unique on `(account_id, source, external_id)` where `external_id` is set. This is the dedup key for bank and file rows. YNAB rows have none: their `id` is made from YNAB's (§10.4).
- `transaction_lines` (id, transaction_id, plan_id, category_id, amount, memo, month)
  - `category_id` is null for a transfer between budget accounts, or when the line needs a category.
  - `month` is denormalized from the date for fast totals.
  - Line amounts always add up to the transaction amount. The service enforces this, and the tests check it.
- `scheduled_transactions` (id, plan_id, account_id, transfer_account_id, frequency, first_date, next_date, amount, payee_id, memo, ynab_id, deleted_at, created_by)
  - `frequency` uses YNAB's names (`never` for a one-off, `daily` … `everyOtherYear`), so imported schedules keep their exact rhythm.
  - `transfer_account_id` is set for a scheduled transfer; `payee_id` is then null.
  - **Entering:** the daily cron enters what's due in every plan, by the household's own date, and the app does when a plan is opened with something due. The same batch moves `next_date` on, so a date is entered once. These writes name no one in the activity and can't be undone as a whole (they'd be entered again at once); delete the transaction instead. At most 100 a write. Nothing is entered in a plan whose YNAB import hasn't been accepted, where it would show as a difference.
  - **Pairing:** a new bank transaction with the same account and amount, within 4 days of `next_date`, enters that date early with the bank's details (`bankSync.ts`, `pairSchedules`). One that arrives after the date matches the entered transaction like any typed by hand.
  - An account with scheduled transactions can't be closed. Deleting a category moves its scheduled lines with its history.
  - `ynab_id` marks rows brought in from YNAB, so an import can clear them and run again.
- `scheduled_transaction_lines` (id, scheduled_id, plan_id, category_id, amount, memo): like `transaction_lines`, so scheduled splits need no special case. Lines add up to the scheduled amount, and are read in the order they were written (`rowid`), since IDs made in the same millisecond sort at random. No `month`: a schedule has no month until it becomes a transaction.

**Assignments and monthly totals** (§6.2)
- `assignments` (plan_id, month, category_id, amount): what was assigned, the engine's input
- `category_months` (plan_id, month, category_id, assigned, activity, available, overspent)
- `plan_months` (plan_id, month, income, uncategorised, assigned, funds_to_date, uncategorised_available, uncategorised_count, overspent_in)
- `month_notes` (plan_id, month, notes): apart from `plan_months`, which a rebuild can rewrite. The YNAB import and updates fill it, but nothing shows it
- `account_totals` (account_id, balance, cleared_balance, to_approve): goes with its account when that's deleted
- `ynab_imports` (plan_id, ynab_plan_name, imported_at, imported_by, figures, accepted_at, accepted_by, cut_over_date, ynab_plan_id, last_update_at, server_knowledge, stamps): one row per plan. Until `accepted_at` is set the plan follows YNAB (§10.6). `figures` is YNAB's own figures from the file (`YnabFigures`), kept for the report (§10.5). They're stored packed (`domain/ynab/packFigures.ts`): arrays instead of objects, each category ID and card name written once, with a version number. For 10 years of history that's about 200 KB, against 900 KB as plain JSON, well under D1's 2 MB row limit. A new import replaces the row and clears the acceptance.
- `ynab_uploads` (plan_id, upload_id, ynab_plan_name, ynab_plan_id, position, total, started_at, started_by): an import that hasn't finished, one per plan (§10.2). Its row is what blocks other changes to the plan.
- `import_usage` (day, rows_written): rows the imports wrote each UTC day, for the daily limit (§10.4).

**Bank connections** (§9)
- `connections` (id, plan_id, provider `plaid|fake|file|extension|simplefin` (the last two aren't built), provider_item_id, institution_id, institution_name, access_token_enc, cursor, status `ok|paused|login_required|pending_expiration|pending_disconnect|error|revoked|removed`, status_detail, last_synced_at, last_attempt_at, new_accounts_at, removed_at, created_by)
  - A removed connection's row is kept (token deleted) so the Item count and history stay accurate.
- `connection_accounts` (id, connection_id, provider_account_id, name, mask, type, subtype, currency, balance_current, balance_available, balance_at)
- `account_sources` (id, account_id, connection_account_id, active_from, active_to): which source feeds an account, and from when. **One active source per account at a time**; switching closes one row and opens another (§9.1).
- `webhook_events` (id, provider, provider_item_id, code, body_hash, received_at, processed_at): dedup and debugging
- **Indexes:** `connections (provider, provider_item_id)` unique (webhooks find the connection by it), `connection_accounts (connection_id, provider_account_id)` unique, `account_sources (account_id)` unique where `active_to` is null (one active source), and `webhook_events (provider, body_hash)` unique (the same body twice is one event). `active_to` is the day after the last date a source supplied. A YNAB import's `start` deletes the plan's `account_sources` before its accounts: the connections and their bank accounts stay and are linked to the new accounts again.

**Shared expenses** (§11)
- `shared_categories` (id, household_id, name, archived)
- `shared_category_mappings` (plan_id, category_id, shared_category_id, kind `import|settlement`): `import` is unique per (plan, own category), `settlement` per (plan, shared category), as partial unique indexes
- `sharing_pairs` (id, household_id, plan_a_id, plan_b_id, usual_split_plan_id, usual_split_bps): two plans that share expenses. More than one pair is possible in the data, but the app offers one.
- `tabs` (id, sharing_pair_id, name, is_default, status `open|closed`, closed_at, closed_by)
- `shared_items` (id, sharing_pair_id, line_id, payer_plan_id, date, description, original_amount, shared_amount, payer_share_bps, shared_category_id, tab_id)
  - Every item comes from a line, so `line_id` is required: shared cash spending is a transaction in a cash account.
  - **State is derived, not stored:** no tab → *Shared* (`to_share` in code); open tab → *On a tab*; closed tab → *Settled*.
- `settlements` (id, tab_id, attempt, status `done|undone`, snapshot JSON, created_by)
- `settlement_legs` (settlement_id, plan_id, transaction_id, account_id, amount)

**History and housekeeping**
- `activity_log` (id, household_id, plan_id, actor_user_id, at, action, summary, undo JSON, undoable, undone_by)
- `idempotency_keys` (user_id, key, response, created_at): answers to writes, for a repeat of the same request (§8)
- `backups`: one row for each backup and how it went (§16)

**Indexes:** chosen for the hot paths. Writes cost extra for each index (D1 counts index updates as rows written), so there are only the ones the queries need. The main ones:
- `transaction_lines (plan_id, category_id, month)`
- `transactions (account_id, date)`
- `transactions (plan_id, date, id)`, for every account's register a page at a time
- `transaction_lines (plan_id, month)`, for reports
- `transaction_lines (transaction_id)`, to read a transaction's lines
- `transactions (plan_id, date, id)`, partial where a transaction needs approving: what waits, newest first
- `transactions (account_id, cleared, date, id)`, partial where a transaction isn't reconciled: what the Reconcile dialog counts and lists
- `accounts (plan_id, id)`: with the ID, adding up every account's balance again reads each transaction once, with no sort
- `transactions (payee_id, date)`, for the category a payee's history suggests while approving
- `transactions (plan_id, account_id)`, partial where `vanished_at` is set (the note about removed pending transactions)
- `shared_items (tab_id, sharing_pair_id)`, for a tab's items and those to share. The tab comes first so that SQLite can use it to check that a deleted tab has no items: with the pair first, it read every shared item
- the `category_months` and `plan_months` primary keys

**Reading few rows.** D1 counts every row a query goes through, and SQLite chooses between indexes without statistics, so six habits keep the counts down:
- **Rows looked up by ID** check their plan with `checked` (`worker/chunks.ts`). A plain `eq` on the plan beside the IDs made SQLite read the whole plan: 10,007 rows to change 50 transactions.
- **An account's or a payee's transactions** check their plan with `checked` too. Otherwise SQLite goes back through the plan by date until it has enough of them: 13,700 rows to open an account with two transactions, and 6,800 on average for a payee's last category. For the same reason, the totals ask for lines that need a category apart from the changed categories' lines, rather than with `OR`.
- **A partial index's condition** is written into the query, not bound (`waitsForApproval` and `notReconciled`, `worker/chunks.ts`). Production D1 plans a query before it knows its bound values, so with `needs_review = ?` it read every transaction of the plan to list the ones to approve: 27,000 rows each time. Local D1 uses the index either way.
- **The register's filters** find the matching lines, payees and categories first (`x in (select …)`), once each, rather than for every transaction in turn, and count the matches in the same query as the page. A search still reads the plan's transactions and lines, about 34,000 rows in a plan with 14,000 transactions, and 82,000 for a letter that most of them have, so a search runs only with Enter, not as someone types. Accents make no difference: SQLite can't take them off, so the search replaces the accented letters that matter to each word, only in texts that have more than ASCII. That reads up to about a dozen more rows for each such text and word. **Not cleared** across every account goes through the plan's accounts, since the index of those not reconciled starts with the account: 78 rows to find 15 in that plan, where it read 14,000.
- **Reports** filter lines by month as well as date, for ranges up to 5 years.
- **Shared items that aren't settled** are looked up by pair and tab (`unsettledIn`, `queries/owed.ts`): those to share, then those on open tabs. Asked for with `OR`, SQLite read everything the pair ever shared: 11,000 rows each time a month opened, in a household with 3,800 shared items, and 230 now. The register's shared filters look them up the same way: 35 rows to find 4 items to add to a tab, where it read 3,900, and 164 to find 20 on a tab, where it read 5,900.

## 8. API

- **Hono app** under `/api`, split by area. Routes are written in Hono's chained style so the typed client (`hc<AppType>`) sees every route, input and output.
- **Every input is checked with zod:** JSON bodies, URL parameters and query strings. The same schemas are reused in front-end forms where useful.
- **Errors** use one shape: `{ error: { code, message, details? } }` with the right HTTP status. The client maps `code` to friendly copy.
- **Writes are safe to retry.** The client sends an `Idempotency-Key` header with mutations. The Worker stores the key with the result for 24 hours and replays it for a repeat. This matters on flaky phone connections. The key is saved in the write's own batch (`idempotency_keys`), so the key and the write are stored together or not at all; a retried undo returns its first result rather than "already undone". A malformed key is refused (422) rather than ignored, because ignoring it would make retries silently unsafe.
- **Plan access.** Every `plans/:planId` route first loads the plan, and answers 404 `plan_not_found` unless the plan is in the signed-in user's household. Another household's plan looks the same as one that doesn't exist.
- **Write responses** are `{ value, activityId, summary }`. The Undo toast shows the summary and sends the activity id back. A service's own error (`ServiceError`) becomes the standard error shape with its status: 404, 409 or 422.
- **The plan, registers and activity:**
  - Reads: `GET months/:month` (a month after the last stored one is worked out in memory from the stored month before it, so nothing is written to view the future), `GET accounts` (balance, cleared balance, count to approve), `GET categories`, `GET transactions` (newest first; cursor is `date|id`; at most 90 per page, so the line lookup stays under D1's 100 bound values), `GET activity`.
  - Writes: `POST/PATCH accounts`, `POST/PATCH groups`, `POST/PATCH categories`, `PUT months/:month/assigned/:categoryId`, `POST months/:month/moves` (covering overspending is a move), `POST/PUT/DELETE transactions` (splits are 1–50 lines), `POST/PUT transfers` (between a budget and a tracking account, a `categoryId` or, for a split, the budget side's `lines`; a `PUT` of either takes `opened`, §6.4), `POST activity/:id/undo`.
- **Bank links:** `GET connections` (each link with its bank accounts, balances and the account each feeds), `POST connections/link-session`, `POST connections` (`provider`, `publicToken`, `institutionId`: stores the link and lists its bank accounts), `PUT` and `DELETE connections/accounts/:connectionAccountId/feeds` (`accountId` and `activeFrom`, or `activeTo`), `POST connections/:connectionId/sync` (answers the status, pages, counts per action and any provider error). A provider that isn't set up answers `provider_unavailable`. A sync (§9.3) sets the connection's status from the provider's error (`login_required`, `revoked`, otherwise `error`) and stores the bank's accounts and balances after the last page.
- **Looking after bank links:** `GET connections/providers` (`plaid` when its secrets are set, `fake` in development), `POST connections/:connectionId/link-session` (`newAccounts`: update mode), `POST connections/:connectionId/relinked` (update mode finished), `POST /api/webhooks/:provider` (no sign-in; the provider verifies it). `GET connections` also answers `newAccountsAt`, and `plaidLinks` (`used`, counted across the household in every status, and `limit` 10). `POST connections/:connectionId/pause` (Stop syncing: keeps the login, cursor and feeds), `POST connections/:connectionId/resume` (back to ok and a sync), `DELETE connections/:connectionId` (Remove: the provider's removal first, then the token deleted, status `removed`, feeds closed today). Development only: `POST /api/dev/plaid/link` and `POST /api/dev/plaid/break` (§9.4).
- **Approving:** `GET approvals` (`accountId` and `cursor` optional): what waits, newest first, 200 a page (`APPROVALS_PAGE`; cursor is `date|id`), with `total` and `vanished` on the first page only. Each has `needsCategory`, `suggestedCategoryId`, `suggestedSame` and `suggestedTransfer`; `vanished` is the removed pending transactions not yet dismissed. A page looks up payees' history only for its own transactions. `POST approvals` (`items`: up to 100 `{ transactionId, categoryId? }`; a category is given to a one-line transaction on the way; one still needing a category is refused with `category_needed`; ones already approved are passed over). `POST approvals/transfers` (`transactionId`, `otherTransactionId`, `categoryId?`): makes two transactions one transfer, dated the day the money left, and approves both. `POST approvals/vanished/dismiss` (`transactionIds`). Each write has Undo. Approving all that are ready covers only the pages loaded so far, and goes in parts of 100, one after another (`approveInParts`, `lib/approvals.ts`). The parts are undone as one change, and if one fails, those before it stay approved. The register (`GET transactions`) lists approved transactions only; the ones to approve are pinned above it.
  - **Needs a category** (`domain/approvals.ts`): spending in a budget account, and the budget side of a transfer to a tracking account. Not a transfer between budget accounts, and nothing in a tracking account.
  - **Suggested category:** the category used most in the payee's last 10 approved, single-line, non-transfer transactions of the past two years (hidden and deleted categories left out), then the most recent. Only 10, so it follows a change of habit, and a shop with years of transactions costs no more to look up than another.
  - **Usually shared** (`suggestedShared`): in a plan that shares, more than half of the payee's last 10 approved transactions of the past two years were shared, and at least two; transfers and tracking accounts are left out. It's only said: sharing stays a choice.
  - **Suggested transfer:** for transactions to approve from the last 60 days that aren't transfers or splits, a transaction in another open account with the opposite amount, dated within 4 days, not split. A pair of two waiting to be approved comes first, then the closest dates; each transaction is in one pair at most. The two can be on different pages, so everything recent with the same amount, in or out, is compared whichever page asks, and every page suggests the same pairs. The one a bank transaction may already be (`suggestedSame`) is found the same way. Nothing is paired without the person choosing it.
- **Payee names** have no API of their own: they're remembered as transactions are changed.
  - **Clean names** (`domain/bankNames.ts`, `cleanName`): a new bank transaction's payee is the bank's merchant name, else a name cleaned from its text: the reference after `*`, a store number and what follows, a trailing province and known city, and the conversion of a purchase in another currency are dropped; Interac e-Transfers become "Interac e-Transfer from/to …"; pre-authorized debits and bill payments become the company; a card's payment credit becomes "Payment received". Names in capitals are tidied, keeping known acronyms (BC, TD, ICBC and others).
  - **Remembered names** (`services/payeeNames.ts`): changing the payee of a transaction that has a bank's text saves it in `payee_names` in the same write, and gives it to the others waiting to be approved with the same name from the bank and the same payee as before. A sync or file import uses a remembered payee for new transactions and for matching ones entered by hand. A name that could be anyone's (`NOBODY`, such as "Interac e-Transfer sent", "Cheque" or "Paypal") isn't remembered. For Square, Toast and PayPal the shop's name is what follows the `*`.
  - Replacing a plan with the YNAB import forgets its remembered names: they point at the payees being replaced.
- **File import:** `GET import/file/:accountId` (the account's remembered CSV columns) and `POST import/file` (`accountId`, at most 1,000 `transactions` with `providerAccountId: "file"`, optional `mapping`). Files are read in the browser (`domain/bank/file.ts`), in UTF-8, UTF-16 or Windows-1252, told apart by their bytes (`decodeFile`): CSV (quotes, comma, semicolon or tab, a byte-order mark), with a mapping of date, date order, one or two description columns, and one signed amount column (optionally flipped, for cards that write spending as positive) or money out and money in; and OFX/QFX in SGML or XML, one statement at a time, with `FITID` as the ID (prefixed `ofx:`; a repeated ID in one file gets a derived one) and the ledger balance shown beside the preview. The first guess at the mapping uses the header's names, else the columns' contents (TD's files have no header); the date order prefers month first and says when either order would read the file. The account's remembered mapping is used instead when the file is laid out like the last one (`mappingFor`): the columns in use have the same names in the header or, when the names aren't known, the remembered columns read as many rows as the guess would. The date order still changes if another one reads more of the dates. IDs for CSV rows are derived over the whole file before it's sent in parts, and a day is never split across parts (`fileParts`). Rows that can't be read are listed and left out.
  - **On the server** (`services/fileImport.ts`) each account that has had a file gets a `file` connection (`provider_item_id` `file:<accountId>`, hidden from the bank links) with one bank account. Its feed isn't an `account_sources` row: it's built for the call, so an account can take files beside its bank link (the fallback when a connection is broken). It starts at the accepted YNAB cut-over, if any. Rows are posted, wait to be approved, use remembered payees, and the CSV mapping is saved on `accounts.csv_mapping`. Each part is one write with Undo (`bank.sync`, undoable for files only).
  - **Duplicates** (`planPage`, `Feed.file`): after the file's own IDs and a match with what a person entered, a file row with the same amount, a date within 4 days and a similar description as any other row from YNAB or a bank (at any date) is a duplicate. A row from an earlier file counts only on the same day, and never when the bank gave both an ID (`mayRepeat`), so a daily fare isn't taken for the day before's. A YNAB row no bank has linked takes the file's data instead. The other way, a bank transaction that matches a row a file brought in (from another source) takes it over, whenever it arrives. Results count `duplicates` and `beforeStart` among the skipped. A duplicate dated another day may be a second purchase, so `leftOut` names each with the transaction it was taken for; the dialog lists them, and **Import anyway** sends the row again with `anyway`, which skips only this rule. A row never takes a transaction that another row in the file has the exact day of.
- **Names already taken:** adding or renaming a category, a group or an account, and moving a category to another group, answers 409 `category_exists`, `group_exists` or `account_exists` when another in the same group or plan has the name (`sameName` in `domain/words.ts`: capitals make no difference, accents do). It's checked in the services, inside the write, and not by an index: names from YNAB can be the same, and following YNAB doesn't check them. An undo or redo that would bring back a name taken since is refused the same way, for an open tab (`tab_exists`) too (`refuseTakenNames`).
- **Starting a plan:** `POST plans/:planId/category-groups` (`groups`: each a `name` and its `categories`, and an `id` for a group that's in the plan already, which gets them and that name) adds them all as one change with one Undo. A list's group that the plan has already, by name, is sent with its `id`. The plan screen's `GettingStarted.tsx` uses it with the list in `starterCategories.ts`, or with groups and categories named in one dialog (`OwnCategories.tsx`). Either dialog keeps its changes when it closes without adding them, while the plan screen stays open. Until the plan has a category, its empty groups show only in that dialog. `GettingStarted.tsx` shows until the plan has an account and a category.
- **Plans and settings:** `GET /api/me` answers the household's `bankCountry` and `timeZone`, and each plan's `currency`. `PUT /api/me/household` (`bankCountry`, one of Plaid's countries, `bank_country_unknown` otherwise; `timeZone`, an IANA zone, `time_zone_unknown` otherwise). `POST /api/plans` (`name`, `personName`, `currency`; 422 `currency_unknown`) makes an empty plan in the household. `GET` and `PUT plans/:planId/settings` (`name`, `personName`, `currency`; answers `currencyLocked`; 409 `currency_locked`). The YNAB import's `start` takes the `currency` the browser mapped the file in and answers 409 `import_currency` if the plan's is different. The Settings screen (`client/settings/SettingsScreen.tsx`, `/plans/:planId/settings`, a link at the end of the header) lists its sections in two groups, this plan's (name and currency, shared expenses, shared categories) and the household's (country and time zone, plans), each with what's set now. Each section has its own address, `/plans/:planId/settings/<section>` (`client/settings/sections.ts`). Like the register, a section has a header that stays at the top (`StickyHeader`) and one row per setting with its value; a row opens in place to change it and saves on its own (`ui/OpenRow.tsx`, `ui/RowForm.tsx`), and leaving one with unsaved changes asks first. The plan's group also links to Bank links and Import from YNAB (the last on wider screens only), which keep their own addresses and open beside the same menu (`SettingsFrame`, drawn by the plan's route). Below 1024px the menu is a screen of its own.
- **Register tools:**
  - **Payees:** `GET payees` (those with a live transaction) and `GET payees/:payeeId/category` (the category of its newest one-line, non-transfer transaction).
  - **Reconcile** (`services/reconcile.ts`): `GET accounts/:accountId/reconcile` answers `clearedBalance`, `toReconcile`, `toApprove`, the last reconciliation, and `bank` (the linked bank's balance and when it was read). The cleared balance is the stored one (`account_totals`), and the rest comes from an index of only what isn't reconciled, so the account's history isn't read. `POST` takes `balance`, the `clearedBalance` it was compared with (409 `balance_changed` if that has moved) and `adjust`; a difference without `adjust` answers 422 `balance_differs`. An account can have thousands of rows to mark reconciled, so they're marked in one `UPDATE` in the write's batch, not listed in its changes. They all take the write's time as `updated_at`, and the undo recipe carries `locked: { accountId, at, from }`, so Undo makes those cleared again and leaves any changed since. `from` is the earliest date marked: no index has `updated_at`, so Undo reads the account's transactions from that date on. Reconciled rows aren't locked (D20): a write that changes one's amount or account makes it `cleared`, and nothing needs confirming. Both answer `register: null` and `affects: null`, so everything is read again, registers in full.
  - **Bulk edit** (`services/bulk.ts`): `POST transactions/bulk` with up to 500 `transactionIds` and a `change` (`categorise`, `cleared`, `share` or `delete`). One write, one Undo. Rows a change can't apply to are passed over and counted in `left`; if it applies to none, 422 `nothing_to_change`. Deleting one side of a transfer deletes the other. Reconciled ones change like any other; marking them cleared passes them over, since they already are. For "not cleared", `shownCleared` lists the ones the screen showed as only cleared: of those, one reconciled meanwhile stays reconciled, and is read again. For "cleared", `shownUncleared` lists the ones it showed as not cleared: of those, one cleared or reconciled meanwhile stays as it is, counts as changed, and is read again. Recategorizing or deleting anything in a closed account, or a transfer with a side in one, is refused as a whole with 422 `account_closed`, as for one transaction.
  - **Scheduled** (`services/scheduled.ts`, `domain/schedule.ts`): `GET`, `POST`, `PUT` and `DELETE scheduled`, `POST scheduled/:id/enter` (the next one, dated today), `POST scheduled/:id/skip`, and `POST scheduled/due`, which enters what's due. Dates are counted from `first_date`, so the 31st comes back after a short month; changing the date or the frequency starts again from the new date. A finished one-off is marked deleted.
- **The YNAB import**, under `import/ynab/` (§10.2): `GET` (the last import, an unfinished one, and the day's allowance), `GET own-data`, `POST start`, `clear`, `accounts`, `categories`, `payees`, `transactions`, `scheduled`, `assignments`, `totals` and `finish`. Each answers `{ position, rowsWritten }`, `position` being the request to send next. The report: `GET report`, `GET report/figures` (text), `GET report/transactions?month&categoryId`, `POST stop`. Following YNAB (§10.6): `GET follow/:part`, `POST update`.
- **Reports:** `plans/:planId/reports/…` (§13).
- **Sharing:**
  - `/api/sharing`: the household's pairs, usual split, shared categories, and each plan's mappings and settlement account (`/sharing/plans/:planId/…`). `PATCH /sharing/categories/:id` renames or archives a shared category, which Settings calls removing. An archived one stays on what's settled in it, loses both plans' mappings, and comes back when its name is added again. It's refused while something in it isn't settled (409 `shared_category_in_use`), and nothing new can go in it (409 `shared_category_archived`).
  - `/api/plans/:planId/shared`: tick lines as shared, untick, change an item. `POST …/transactions` with `shared` ticks a new transaction's lines in the same write.
  - `/api/plans/:planId/settle`: the Settle up read and count, moving items, Add all, tabs. Settling: `GET …/settle/tabs/:tabId/preview`, `POST …/settle/tabs/:tabId/settle`, `POST …/settle/settlements/:id/undo`. The Settle up read has the 5 latest settlements and whether there are more (`moreSettled`). `GET …/settle/settlements` has them all, 25 to a page (`?page=2`; past the end, the last page), asked for only by their own screen, and `GET …/settle/settlements/:id` is a receipt.
- **Development only:** `dev/…`, for test users, made-up budgets, the Fake bank's controls (§9.5) and Plaid's Sandbox (§9.4).

## 9. Bank sync

### 9.1 Sources and providers
Everything that brings in bank transactions is a **provider**. There are two kinds:

- **Pull providers** (Plaid, Fake): Allot fetches on a schedule, on a webhook, or on "Sync now".
- **Push providers** (file import, and the browser extension if it's built): data arrives when you send it. There's no cursor, cron or webhook.

Both produce the same normalized `BankTxn` rows and go through the **same apply pipeline** (§9.2). Nothing outside `providers/` knows which provider a transaction came from.

The shared shapes are zod schemas in `src/domain/bank/types.ts`, because push batches arrive over the API and file imports are parsed in the browser; the pull interface is in `src/worker/providers/types.ts`.

```ts
interface PullProvider {
  kind: "pull";
  name: "plaid" | "fake" | "simplefin";
  createLinkSession(ctx, mode: { mode: "new" } | { mode: "update"; connection: ProviderConnection; newAccounts?: boolean }): Promise<LinkSession>;
  completeLink(ctx, result: LinkResult): Promise<{ connection: NewConnection; accounts: ProviderAccount[] }>;
  syncPage(ctx, connection: ProviderConnection): Promise<SyncPage>;   // one page; the caller loops
  refresh(ctx, connection: ProviderConnection): Promise<void>;        // "Sync now"
  accounts(ctx, connection: ProviderConnection): Promise<{ accounts: ProviderAccount[]; balances: ProviderBalance[] }>;
  parseWebhook(ctx, request: Request): Promise<WebhookEvent | null>; // verifies, then normalizes
  remove(ctx, connection: ProviderConnection): Promise<void>;
}

// What a provider gets: the token already decrypted by the connections service, and the cursor.
// Providers never read the encrypted token or write to Allot's tables.
interface ProviderConnection { id: string; providerItemId: string; accessToken: string; cursor: string | null }

// A webhook in Allot's terms: sync, a status (login_required, pending_expiration, pending_disconnect,
// revoked), new accounts, or ignore. code and bodyHash go to webhook_events.
interface WebhookEvent { providerItemId: string | null; code: string; bodyHash: string; action: WebhookAction }

interface PushBatch {                                             // what push providers send
  provider: "extension" | "file";
  institution: string;                                            // e.g. "scotia"
  accounts: { providerAccountId: string; name: string; mask?: string; balance?: ProviderBalance }[];
  transactions: BankTxn[];                                        // at most 1,000; larger sets come in parts
  coverage: { providerAccountId: string; from: string; to: string }[];  // the date range the batch fully covers
}

interface SyncPage {
  added: BankTxn[]; modified: BankTxn[]; removed: { providerTxnId: string }[];
  nextCursor: string; hasMore: boolean;
}

interface BankTxn {
  providerTxnId?: string;      // the source's own ID if it has one; otherwise derived (below)
  providerAccountId: string;
  date: string; authorizedDate?: string;
  amount: number;              // cents, inflow positive (Plaid's sign is flipped on the way in)
  description: string; merchantName?: string;
  pending: boolean; pendingProviderTxnId?: string;   // only on a posted transaction
  categoryHint?: string;       // used only for suggestions
}
```

- `accounts()` gives accounts and balances together, because Plaid's `/accounts/get` returns both in one call.
- Providers throw `ProviderError` with a kind (`login_required`, `revoked`, `rate_limited`, `unavailable`, `invalid`); the connections service turns it into the connection's status, and sync steps retry the `rate_limited` and `unavailable` ones.
- `pushBatchSchema` checks across rows: every transaction and coverage range names an account in the batch, no account or (account, ID) twice, and coverage doesn't end before it starts.

**Push batches:**
- **Removals.** A push batch has no list of removed transactions. Instead it states the date range it **fully covers** for each account. A pending transaction from the same source, inside that range, that's missing from the batch is treated as removed. Posted transactions are never removed this way, only flagged for review.
- **Missing IDs.** If a source has no IDs of its own, `withProviderTxnIds` derives one from `(account, date, amount, pending or posted, description, occurrence number that day)`, prefixed `derived:` so it never equals a real ID. Re-sending the same page changes nothing. Pending is in the key so a posted transaction never takes the ID of the pending one it replaces (the pipeline would skip it as already there). The description is compared trimmed, with spaces collapsed and case ignored. The occurrence number is only stable when whole days are sent in the same order, which coverage ensures.

**Changing an account's source** (for example, from one bank link to another):
- Each account has **one active source at a time** (`account_sources`).
- A change closes the old source on a date and opens the new one on that date. The old source's transactions stay as they are.
- When a bank account feeds another account instead, what was pending in the old one is still updated there: it posts, changes or is removed in place, whatever its date, and isn't added to the new account. A posted transaction that doesn't name its pending one goes to it if the same page removes that one and the amount, dates and description agree. `loadFeeds` finds the accounts fed before, except closed ones, and `loadExisting` reads by ID what's pending in them or has changed since, so a page sent again adds nothing. What had already posted in the old one stays as it is, closed or not, and isn't added to the new account when the bank sends it again (`elsewhere`). The exception is an account from YNAB getting its first bank, which takes everything from its start (§9.7), whatever a person changed in the old one since, and even if another bank account of the link feeds the old one now (`leftBehind`). What was pending at the change and posted in the old account still stays only there. A person's edit changes `updated_at` just as posting does, so the activity log tells the two apart (`postedSince`). Everything else new goes to the new account.
- Closing an account ends its source that day, in the same change, so undoing it brings the source back. If the bank synced in between, the undo also clears the connection's cursor: what the bank sent for the account was passed over, so it's asked for everything again. `loadFeeds` leaves out closed accounts too, for one closed before this, or by YNAB, with its source still active. Reopening ends such a source, so no gap goes unnoticed.
- IDs from different sources never match. So for the first 14 days after that date, the pipeline also matches incoming transactions against the **previous source's** transactions by amount, date (±4 days) and similar description. Transactions from YNAB have their own rule (§9.7).

### 9.2 Applying a page
For each page, inside one D1 batch with the plan revision claim (§6.4):

1. **Removed:** soft-delete the matching transactions, reconciled ones too. Pending transactions that vanish get a note in their account.
2. **Added:**
   1. Drop anything dated before the account's start: two weeks before YNAB's data ends (§9.7), or the day its source became active if that's later. A posted transaction whose pending one is already in Allot isn't dropped.
   2. Skip if `(account, bank, providerTxnId)` already exists, in this account or one the bank account fed before (§9.1).
   3. **Pending → posted:** if `pendingProviderTxnId` matches a pending transaction, update it in place. This keeps category, memo, splits and shared items. If the amount changed to that of an unmatched transaction, such as a meal entered with its tip, it waits to be approved again, where that one is offered. A modification does the same.
   4. **Match** against manual, scheduled and settlement transactions in the same account: same amount, date within ±4 days of the purchase (`authorizedDate`) or the posting, not already matched. The page is matched as a whole: prefer a similar payee, then the closest date (`matchEntered`). An entry named something else isn't matched but offered while approving, as in §9.7, since its own transaction may still be coming; a remembered payee counts, and settlements, scheduled ones, transfers and entries with no payee match whatever the bank's text. On a match, the bank data fills in the existing transaction.
   5. **Overlap with a previous source:** match YNAB's transactions at any date (§9.7), and another bank's within 14 days after the change (§9.1).
   6. Otherwise insert a new transaction: use the payee remembered for the bank's name, and set `needs_review`. A category is suggested from history while approving.
3. **Modified:** update date, amount and description. Keep user-set fields. If the amount changed on a split transaction, flag it for review.
4. Recalculate monthly totals for touched categories (§6.2).
5. **Save the new cursor in the same batch**, so a failure never skips or repeats data.

Transfer pairing ("this chequing debit and that card credit look like a payment") is a **suggestion** shown while approving. Nothing is paired automatically.

**In the code.** `planPage` in `domain/bank/apply.ts` decides, purely, what each transaction in a page does; `applyBankPage` in `worker/services/bankSync.ts` reads what it needs, turns the decisions into a change set, and writes it with the revision claim, totals, one activity entry (`bank.sync`, not undoable, no actor for the cron) and the cursor. A page with no changes writes only the cursor and sync times.
- **Where an account starts:** the later of where banks take over from YNAB (§9.7) and the source's `active_from`.
- **Duplicates and pending → posted are found within the same source:** `connection_account_id` plus the bank's ID. Rows this source sent and that were then deleted still count, so deleting one keeps it away. Another source's IDs, and YNAB's, never collide. Lookups go through the `(account_id, source, external_id)` index, so they need no index of their own.
- **Matching (steps 4 and 5)** skips deleted rows and anything already linked to a bank source. Reconciled rows match like any other. Manual and settlement rows match first, then YNAB's (§9.7). Rows from an earlier bank source match only in the 14 days from the start, only when the account had one, and only when the descriptions are alike (`similarDescriptions`: a shared word after dropping the words banks add, or one squashed name inside the other; a name of only short words, such as "A&W", has to be in the other whole; text that names nobody counts as alike). An entry whose bank transaction the same page removes can match what the page adds, since a posted transaction doesn't always name its pending one. It has to be like its payee or the text of the one removed, even for a transfer, a settlement or a scheduled one.
- **Offering one while approving** (`sameTransactions`) goes from 6 days before the bank's date (`OFFER_DAYS_BEFORE`) to 4 after, since a bank can take days to post and the purchase's date isn't stored.
- **A match fills in** the date (except for a transfer's side, whose two sides share a date), amount, bank text (`payee_raw`), status, cleared state and the bank link. It keeps the source, payee, memo, lines and approval, so a person's entry stays approved.
- **New transactions** wait to be approved with one line needing a category. Their payee is the bank's merchant name, else its description, reusing a payee with that exact name or adding one. A remembered name comes first (§8).
- **When the amount changes** (posting, a modification), one line takes the new amount. A split puts the difference on its largest line and waits to be approved again.
- **Removed:** rows the bank created (source `bank` or `file`, not a transfer's side) are soft-deleted; ones that were pending also get `vanished_at`, so their account notes the removal until someone dismisses it (the result lists them too). Anything else the bank had matched (a person's entry, a YNAB row, a transfer's side) is kept, unlinked and set to be approved again. All of this applies to reconciled rows, since the bank is the source of truth (D20). A match, posting or modification leaves one reconciled while its amount is the same, and `cleared` (or `uncleared`, if pending) once it isn't (`bankData`).
- **Push batches:** `coverageGaps` turns the covered dates into removals (pending) and flags (posted, reconciled or not).
- **Within one page,** a pending and its posted transaction insert only the posted one, and a modification or removal of a transaction added earlier in the page changes or drops that insert.

### 9.3 When sync runs
- **Daily cron** (`scheduled()`): enters scheduled transactions that are due (§7), and starts a sync for every connection with status `ok` (never `paused` or `removed`).
- **Webhook** `SYNC_UPDATES_AVAILABLE`: starts a sync for that Item.
- **"Sync now"**: calls `/transactions/refresh` (Plaid then sends the webhook), and for the Fake provider syncs directly.

Each sync is a **Workflow instance** (`SyncConnection`), keyed by connection and started with a de-duplicated ID, so a burst of webhooks doesn't start parallel syncs. Each page is its own durable step: fetch (network wait, no CPU), then apply. Steps retry with backoff, and a long sync never runs inside one request's 10 ms of CPU. Pages are small (start with `count` 100) and every apply is idempotent, so a step stopped for CPU and retried can't add a transaction twice (§19.1). A sync that still fails after its retries sets the connection's status to `error`, and the connection shows **Sync now**.

**In the code:** the `SyncConnection` Workflow (`workflows/syncConnection.ts`) runs `fetchSyncPage` and `applySyncPage` as separate steps per page, then `finishSync`; each step retries 10 times with exponential backoff from 10 seconds and a 2-minute timeout, and a run that still fails calls `failSync` (status `error`). The apply step applies a page only if the connection's cursor is still the one it was fetched from, so a retried step, or two syncs at once, can't apply a page twice. Instances are started by `requestSync` (Sync now, webhooks, the end of update mode) and the daily cron (`0 12 * * *`, 4 a.m. Pacific, for Plaid links with status `ok`; nothing when there are none or Plaid's keys are `none`), with the ID `<connectionId>-<minute>`. The Fake bank, and code without the Workflow (tests), run the same steps in a loop within the request (`syncConnection`), which ends with status `error` on a retryable error instead of retrying. Sync now answers `{ background: true, started }` for a real bank, after calling `/transactions/refresh`.

### 9.4 Plaid specifics
**Calls**
- A small `fetch` wrapper over Plaid's REST API, not Plaid's Node SDK (it's built on axios). It uses typed request and response shapes, with zod checks on responses.
- Plaid's `request_id` is logged with every call. `RATE_LIMIT_EXCEEDED` and 5xx are retried with exponential backoff.

**Linking**
- `/link/token/create` on the server for every Link session:
  - `products: ["transactions"]`, `country_codes` the household's bank country (`["CA"]` by default, `ProviderContext.bankCountry`), `language: "en"`;
  - `webhook` set to Allot's webhook address;
  - `redirect_uri` for OAuth banks;
  - `transactions.days_requested: 90`.
- **Front end:** Plaid Link (built with Plaid's script rather than `react-plaid-link`, see below). The OAuth redirect page (`/plaid/oauth`) re-opens Link with `receivedRedirectUri`.
- **Token exchange on the server:** `/item/public_token/exchange` → `access_token`. It's encrypted at rest with AES-256-GCM (keyed by `TOKEN_ENC_KEY`, with the connection ID bound in as additional data) and **never sent to the browser**. It's stored as `v1.<iv>.<ciphertext>`, in base64 (`worker/crypto.ts`). `TOKEN_ENC_KEY` is 32 random bytes in base64: a secret when deployed, and in `.dev.vars` for development.
- After linking, the user maps each Plaid account to an Allot account (new or existing) or skips it.

**Syncing**
- `/transactions/sync` with the stored cursor, looping while `has_more`.
- On `TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION`, restart the run from the last **saved** cursor.
- Balances from `/accounts/get` after each sync, to show the bank's balance next to Allot's. Not the paid real-time `/accounts/balance/get`.

**Webhooks**
- Verify every request:
  1. Read the JWT in the `Plaid-Verification` header and take its `kid`.
  2. Fetch the key with `/webhook_verification_key/get`, cached by `kid`.
  3. Verify the ES256 signature with WebCrypto.
  4. Reject if `iat` is more than 5 minutes old.
  5. Compare the body's SHA-256 to the `request_body_sha256` claim.
- Respond 200 straight away and do the work in `ctx.waitUntil`. Record the event in `webhook_events` to drop duplicates.

**Item health**

| Event | Action |
|---|---|
| `ITEM_LOGIN_REQUIRED` (as error or webhook), `PENDING_EXPIRATION`, `PENDING_DISCONNECT` | Set the connection status and show the Reconnect banner. Reconnect = **update mode** (`/link/token/create` with the existing `access_token`). |
| `NEW_ACCOUNTS_AVAILABLE` | Offer to add them, through update mode with account selection. |
| `USER_PERMISSION_REVOKED` | Mark the connection revoked and stop syncing. |

**Removing a bank (decided T3).** The Remove dialog names the bank and offers two choices:

| Choice | What happens | Plaid link | Can come back? |
|---|---|---|---|
| **Pause syncing** (default) | Status `paused`. No syncs, webhooks for it are ignored, the encrypted token is kept. | Kept | Yes: **Resume** syncs from the saved cursor (through update mode if the login has lapsed). Uses no new link. |
| **Remove the link at Plaid** | Calls **`/item/remove`**. Plaid's call must succeed first; on failure nothing changes and the error is shown. Then the token is deleted and the status set to `removed`. | Gone | Only by linking the bank again, which uses a new link. The dialog says so. |

Either way, **their transactions stay**, and the accounts carry on as manual or file-import accounts unless the user closes them. A paused connection can be removed later.

Pause syncing keeps what each bank account feeds, so Resume brings in everything since the pause from the saved cursor (unlinking would drop those transactions: a page for an account that feeds nothing is skipped). Remove closes the feeds on the day it's removed.

Off Plaid's Trial plan, Transactions is billed per Item per month while the Item exists, so a paused Item still costs money.

Removal is never used to *fix* a connection: reconnecting is always update mode.

**Item count:** the Bank links screen and the dialog for linking a bank count Production Items created (from the `connections` table, including revoked ones) against the cap of 10. Removed Items still count, because Plaid doesn't free their slots.

**Environments:** `PLAID_ENV` is `sandbox` in development and tests and `production` when deployed, set by the config from the build. Production credentials exist only as Worker secrets in production.

**Testing the error paths in Sandbox:** `/sandbox/public_token/create`, `/sandbox/item/reset_login` (forces `ITEM_LOGIN_REQUIRED`), and `/sandbox/item/fire_webhook`.

**Plaid's launch checklist.** The Dashboard's Launch Center has the live version.
- **In Allot:** Production keys only as secrets, Sandbox only in development (dev routes and `user_good` never deploy); `client_name` "Allot"; `products: ["transactions"]` only; OAuth through `/plaid/oauth`; the webhook set on every Link token; retries for rate limits and outages; update mode for `ITEM_LOGIN_REQUIRED`, `PENDING_DISCONNECT` and `PENDING_EXPIRATION` (each shows Sign in again); `NEW_ACCOUNTS_AVAILABLE` → Choose new accounts; `/transactions/sync` pagination with the restart on `TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION`; `SYNC_UPDATES_AVAILABLE` handled; access tokens encrypted and never sent to the browser; `request_id` logged on every call; `/item/remove` when a link is removed.
- **No duplicate Items.** A new Item always has a new `item_id`, so that can't show the same login linked twice. Instead the browser sends the chosen accounts' masks from Link's metadata, and before exchanging the public token the Worker refuses (409 `connection_exists`) a link to an institution the household already links where an account's last digits match. Two people at the same bank with different accounts can both link. Not exchanging means no billing. Whether Plaid's Trial plan still counts the unexchanged Item toward the 10 isn't confirmed.
- **Link's `link_session_id`** is logged with the new `item_id` when a link completes, and Link's exit errors are logged in the browser console with `error_code`, `link_session_id`, `request_id` and `status`.
- **Plaid Dashboard, by hand** ([banks.md](banks.md)): Production access; application and company profiles (needed for OAuth banks); the https redirect URI; Link customization for Canada and English; Data Transparency Messaging on a paid plan; teammates. The security questionnaire is for U.S. OAuth banks only.
- **Not needed:** the Auth, Balance, Investments and other product items (Allot uses only Transactions); account-level webhooks (only for Identity Verification, Transfer and Payment Initiation); `additional_consented_products` (Allot uses no other product).
- **Left out:** Link conversion analytics (Plaid's Dashboard has them), and a privacy notice for Plaid's processing, since a household runs its own copy and each person consents in Link itself.

**In the code:**
- `worker/providers/plaid/`: `client.ts`, `index.ts`, `webhook.ts`, `sandbox.ts`. The keys are the secrets `PLAID_CLIENT_ID` and `PLAID_SECRET`; Plaid is offered only when both are set and not `none`. The webhook (`<origin>/api/webhooks/plaid`, only on https, so not locally) and the OAuth redirect (`<origin>/plaid/oauth`) come from the address of the request that opens Link (`plaidUrls`).
- **Cursor:** stored as `{ start, next }`: Plaid's cursor plus the cursor the current run of pages started from. On `TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION` the page is fetched again from `start`; pages already applied come again and change nothing. An empty `next_cursor` (Plaid not ready) keeps the old one.
- **Signs:** amounts and the balances of `credit` and `loan` accounts are negated; a card's `available` (credit left) is dropped. `personal_finance_category.detailed` becomes `categoryHint`.
- **Errors:** `ITEM_LOGIN_REQUIRED` and similar → `login_required`; `ITEM_NOT_FOUND`, `ACCESS_NOT_GRANTED`, `USER_PERMISSION_REVOKED` → `revoked`; institution errors, `PRODUCT_NOT_READY`, 5xx → `unavailable`; `RATE_LIMIT_EXCEEDED` → `rate_limited`; the rest `invalid`. The detail is `CODE (request_id)`.
- **Webhooks:** `POST /api/webhooks/:provider`, outside sign-in (Access needs a bypass for this path in production). An unverified request gets 401 and isn't recorded. Codes are kept as `TYPE.CODE`. `LOGIN_REPAIRED` syncs; `ITEM.ERROR` with `ITEM_LOGIN_REQUIRED` sets `login_required`; `NEW_ACCOUNTS_AVAILABLE` sets `connections.new_accounts_at` (cleared when update mode finishes).
- **Front end:** Plaid's own script (`cdn.plaid.com/link/v2/stable/link-initialize.js`), loaded on first use, instead of `react-plaid-link`, which only wraps it. The Link session is kept in sessionStorage for `/plaid/oauth`.
- **Update mode** finishes with `POST connections/:id/relinked`: the bank's accounts are read again (new ones feed nothing until chosen), the status goes back to `ok` unless paused, and it syncs.

**Bank accounts in another currency:** Allot never converts (product plan §11). `BankTxn` and `ProviderAccount` carry an optional ISO 4217 `currency`, and `connection_accounts.currency` stores the account's (null means the bank didn't say, taken as the plan's). Plaid gives `iso_currency_code`, else its unofficial code; a code that isn't three letters becomes `XXX`.
- A bank account in another currency than the plan's can't feed an Allot account: `linkAccount` answers 422 `other_currency`. The Link a bank dialog and the Bank links screen show its balance with its code and a note in place of the Feeds choice; one that fed an account before its currency was known can only stop.
- A sync leaves out every added or modified transaction in another currency (`withoutOtherCurrencies`, counted as `ignored`), and the cursor moves past them. Transactions that don't say are applied.
- **Plaid's Sandbox banks are all in U.S. dollars,** with no Canadian data, so in Sandbox the Plaid provider leaves the currency out; Production keeps it. The other-currency path is tried with the Fake Scotiabank's U.S. dollar savings (listed with "new accounts") and in tests.

**Plans in other currencies (§6.5):** the connections service gives each provider call a `ProviderContext` with the plan's `currency` and the household's `bankCountry` and `timeZone` (`providerContext` in `services/connections.ts`; a sync reads them from the connection's plan). Plaid turns each decimal amount into the minor unit of its own currency, or the plan's when it names none (`toBankTxn(t, planCurrency)`, `toProviderBalance`), so a yen amount of 1234 is 1234, not 123400. In Sandbox the currency is dropped before converting, so Sandbox's dollars are read as the plan's currency, amounts included. The Fake bank's amounts are in cents whatever the plan's currency (it's for development). A balance in another currency is shown in that currency (`BankBalance`).

### 9.5 Fake provider
For development and tests: a made-up bank that needs no account and covers the awkward cases.

- **Data** (`worker/providers/fake/generate.ts`) is a pure function of the link's seed (its item ID) and the day, from `FAKE_EPOCH` (Jan 1, 2026). A sync is the difference between the snapshot on the day last synced and today: new IDs are added, changed ones modified, missing ones removed. A posting comes as the posted transaction (pointing at its pending one) plus the pending one removed, as Plaid sends it. Balances are the opening balance plus everything posted; available also counts pending (depository accounts only).
- **Institutions:** RBC (chequing, savings), Scotiabank (chequing, and a U.S. dollar savings account listed only once "new accounts" is on), BMO (a Mastercard) and Wealthsimple (cash, TFSA, RRSP), all made up.
- **Awkward cases:** restaurant meals pending without the tip, gas pre-authorizations that change while pending, card holds that vanish, two identical coffees on one day, US purchases converted to CAD, refunds, fees, interest, e-Transfers in, and the card payment on both sides (chequing on the 20th, card on the 21st).
- **State** (`state.ts`): a `fake_state` table that the Fake provider creates on first use, so it exists only in development. It holds the clock (the real date in the household's time zone until moved) and switches per link: `login_broken`, `down`, `revoked`, `new_accounts`.
- **Cursor:** the first date the link covers (90 days before the first sync), the day the last finished sync reached, and for a sync in progress the day it's heading to and the offset. Pages hold 100 changes.
- **Dev controls:** `GET /api/dev/fake` (clock, links and their switches), `POST /api/dev/fake/clock` (`days`, a `date`, or `date: null` for today; syncs every Fake link unless `sync: false`), `POST /api/dev/fake/switches` (`connectionId`, `name`, `on`; turning one off sets the link back to `ok`).
- **Screens:** the link dialog stands in for Plaid Link, using the institutions and today the link session carries; a dev panel in the account list (development builds only) moves the clock and flips switches.
- **Webhooks:** `parseWebhook` reads `{ webhook_code, item_id }` bodies, but nothing posts them.

### 9.6 Browser extension (not built)
The planned fallback for a bank Plaid handles badly (decided T6). While you're signed in to your bank, the extension would capture the structured data the bank's own site loads, and send it to Allot as a push provider (§9.1). This is the design to build from.

- **Form:** a Chrome extension (Manifest V3), installed privately (unpacked or a private listing). Desktop only.
- **Permissions:** only the domains of the banks it supports and the Allot domain. No remote code, no analytics, and nothing stored except settings.
- **Capturing data:** a script injected into the bank's page watches the page's own background requests (`fetch`/XHR) and copies responses that match the adapter's URL patterns. It never makes requests of its own to the bank, never reads passwords or form fields, and never acts on the page.
- **One adapter per bank** (`extension/adapters/<bank>.ts`): URL patterns, plus a function mapping the bank's JSON to a `PushBatch`. Adapters are pure functions, tested against **recorded responses** kept in `private/` (real data, git-ignored), with made-up versions for the committed tests.
- **Using it:**
  1. You browse your account activity as usual.
  2. The extension's badge shows "23 found, 4 new" (it asks Allot which are new).
  3. One click sends the batch. Allot also gets the **balance** shown on the page, for the balance check.
- **Sign-in to Allot:** the extension calls Allot's API with your existing Cloudflare Access session cookie, so there's no extra secret. If the session has expired, it asks you to open Allot first.
- **When a bank changes its site:** the adapter's schema check (zod) fails loudly ("RBC's data format changed; nothing imported") rather than importing bad data.
- **Where it lives:** `extension/` in this repo. It shares `domain/` and the zod schemas with the app.

### 9.7 Taking over from YNAB
Nobody picks a date to switch (product plan D37). The day of the last update from YNAB is where its data ends (`ynab_imports.cut_over_date`, set when the plan stops following it). YNAB may not have had everything by then, so banks and files start **14 days before it** (`LOOK_BACK_DAYS`, `worker/services/bankStart.ts`), and what both have is matched:

- **The start isn't asked for.** An account from YNAB that no bank has fed starts there however late its bank is linked (`linkAccount`; `bankFrom` in the account list tells the link dialog to say so). If the link had synced already, its cursor is cleared so the bank sends that time again: what's already here is known by its IDs.
- **Clear matches link by themselves:** the same account and amount, within 4 days, and a payee like the bank's text, or like the bank text YNAB kept from its own import. A transfer's side needs no likeness. The YNAB one keeps its payee, category and approval.
- **Reconciled ones match too,** and take the bank's data like any other. They stay reconciled until the bank changes their amount.
- **Unclear ones wait for a person.** The bank's is added to approve, and the list offers the one it may be: the same amount within 4 days, whatever it's called (`sameTransactions`). "Same transaction" (`POST approvals/same`, `joinSame`) keeps YNAB's, moves the bank's link to it and removes the bank's, with Undo. Approving says they're two. "Approve N transactions" leaves these out.

**Measured on a year of a real plan** (the transactions YNAB had bank text for, compared by payee name alone): about 90% matched by themselves, none to the wrong one. The others were each offered the right one.

## 10. YNAB history import

### 10.1 Source
The Import page reads the plan from YNAB's API in the browser (`client/import/ynabApi.ts`: `GET /v1/plans`, then `GET /v1/plans/{plan_id}`), with the person's own access token. YNAB allows this from any site (CORS). The token goes only to YNAB: it stays in memory while Allot is open, and never reaches the Worker. `npm run ynab:export` saves the same answer to `private/ynab-<plan>-<date>.json`, which the page also takes. YNAB allows 200 requests an hour; an import uses two.

### 10.2 Flow
On the Import page (`client/import/`, `/plans/:planId/import`):
1. **Connect to YNAB** and choose a plan, or choose a saved file. The browser checks it with zod (`domain/ynab/schema.ts`) and maps it to Allot rows (`domain/ynab/map.ts`), in under half a second for a real plan.
2. **Look it over.** The counts in a sentence, anything that blocks the import, and a type picker for only the accounts whose YNAB type is vague (`kindIsUnsure`: other assets and debts, lines of credit on budget). The rest is under Details. When `own-data` isn't empty, or the plan was imported before, the page names what would be lost, and a tick box has to be ticked before importing. The page says how many days it takes. What the Worker would refuse (`domain/limits.ts`: name, memo and note lengths, 50 lines a split) is an error here, because by the time the Worker sees it the plan has been cleared.
3. **Upload** (below), with a progress bar.
4. **Verify** (§10.5): the report opens by itself, as the page that says the plan is ready.
5. **Follow YNAB** (§10.6) for as long as it helps, then **stop following it** (§10.7).

Re-running an import **replaces** everything in the plan. The page always asks first: `own-data` counts only rows that didn't come from YNAB, not changes made in Allot to the ones that did.

**The upload** (`worker/services/importYnab.ts`, routes in `worker/routes/importYnab.ts`, requests from `domain/ynab/batches.ts`):
- **An import replaces everything in the plan**, not only earlier imported rows: groups have no YNAB marker, and a plan that mixes made-up and imported rows would make the verification meaningless. If the plan holds anything that didn't come from YNAB (no `ynab_id`, or `source` other than `ynab`), `start` answers 409 `plan_has_own_data` with the counts, and the page asks before sending `replaceOwnData: true`. A plan with shared items or settlements is refused (`plan_has_shared`): they belong to both people. Earlier activity entries stay listed but are marked not undoable.
- **`start`** records the upload in `ynab_uploads` (§7) with an ID the browser made. **`clear`** then removes the plan's rows, 2,000 transactions a request, until nothing is left. `start` with a `total` of 0 only clears: "Stop the import".
- **Requests** in this order: accounts (500), groups with the first categories (1,000), payees (1,000), transactions with their lines (300), scheduled transactions (300), assigned amounts (1,000) with the month notes in the first, then the stored monthly totals (1,000).
- **Each request says its place** (`?upload=…&position=…`). `ynab_uploads.position` moves on in the same D1 batch as the rows, and each answer has the next position. A request sent again writes nothing; one too early answers 409 `import_out_of_order`; one from an import that was replaced answers 409 `import_replaced`.
- **Each is checked:** no ID twice; every account, payee and category it points at is in this plan; lines add up to their transaction and carry its month; a scheduled transfer isn't to its own account. A failure answers 422 and writes nothing.
- **`finish`** compares the counts the browser expects with what's stored (422 `import_incomplete` with each difference), checks every transfer has its other side pointing back (422 `import_transfer_unpaired`), and that the uploaded totals' activity, assigned amounts and income add up to the stored lines and assignments (422 `import_totals`). It stores YNAB's figures in `ynab_imports`, adds one activity entry (not undoable) and deletes the upload. `start` and `finish` each claim a plan revision.
- **Until it finishes, nothing else changes the plan:** `planRevision` refuses every write with 409 `import_unfinished`, scheduled transactions aren't entered, the plan's screens show that the import isn't finished (`importing` in `GET /api/me`), and the sidebar leaves out its accounts.

**While it works.** Reading, importing and updating all show their stages, the one under way and the time so far (`WorkProgress.tsx`, `stages.ts`). YNAB puts a whole plan together before it answers, and doesn't say how big it is, so waiting says so as it gets longer, and the download shows megabytes, not a percentage. A read can be cancelled, and so can an update until it starts saving. Both carry on while other screens of the plan are used (`lib/kept.ts`, `work.ts`), which say so above their content (`YnabWorkNote.tsx`) and tell when one needs the person. Closing or reloading Allot ends them. An import being saved is different: it needs its page open. Allot gives up after five minutes without a word from YNAB, and says YNAB was slow, not that the connection failed.

**What the screens say.** Five steps show above the import: Connect, Choose, Read, Review and Import (`ImportSteps.tsx`). Each has the page to itself (`SourceStep.tsx`, `ReviewStep.tsx`; `useSource.ts` holds where it is), and Choose is passed over when there's one plan. Review says how long it takes, that leaving the page makes it wait, and that the plan can't be used meanwhile. It ends on "Your plan is ready", with what happens next, and the check against YNAB under it: the plan can be used whatever that says. Importing and updating share one token form (`TokenForm.tsx`, `useYnabToken.ts`): the token goes only from the browser to YNAB, is kept in memory until Allot is closed or loaded again (`rememberedToken.ts`), so an update after the import doesn't ask for it, and stays in this browser's `localStorage` only if "Remember the token on this device" is ticked and YNAB has accepted it. A token YNAB refuses is forgotten, and the page says again where to get one. YNAB's 403s are told apart by name (`ynabApi.ts`): a lapsed subscription isn't worth trying again. When the plan's currency isn't YNAB's, Review offers to change it while the plan holds no money (`CurrencyFix.tsx`). If the browser couldn't keep the upload, leaving the page asks first (`LeavingLosesImport.tsx`).

### 10.3 Mapping

| YNAB | Allot |
|---|---|
| `currency_format.iso_code` | Must be the Allot plan's currency (`mapYnabPlan(plan, { currency })`); another is the error `currency`. No conversion. |
| Milliunits | The plan currency's minor unit: cents (÷10), whole yen (÷1000), fils (÷1). A remainder is an error. |
| `on_budget` | Budget or tracking account |
| Account `type` (`checking`, `creditCard`, `lineOfCredit`, `otherAsset`, `mortgage`, …) | `accounts.kind` |
| `transfer_transaction_id` | Paired transfer (`transfer_transaction_id`), exact |
| Subtransactions | Transaction lines. A line that is itself a transfer isn't supported (below). |
| "Inflow: Ready to Assign" category | Income (line with an income marker, not a category) |
| Credit Card Payments group | Not imported: cards are ordinary budget accounts (§6.3). Money assigned to payment categories is left out, with a warning in the preview. |
| Hidden and deleted categories | Kept with `hidden` / `deleted_at`, so history stays complete |
| Month category `budgeted` | `category_months.assigned` |
| `cleared` / `reconciled` | `cleared` |
| Flags, goals | Dropped (decided). Review says so for goals, YNAB's targets, since Allot has monthly targets. |
| Scheduled transactions | `scheduled_transactions`, split lines in `scheduled_transaction_lines`, transfers with `transfer_account_id` |

**Not supported: a transfer inside a split.** It's rare. An example is a grocery purchase with cash back to a cash account:
- In a transaction, it blocks the whole import or update (the error `split_with_transfer`). The way past it is changing the transaction in YNAB: take the transfer out of the split and enter it on its own.
- In a **scheduled** transaction, there's no error or warning: the line comes in as an ordinary line with no category, and its transfer is lost.

A whole transfer split across categories, between a budget and a tracking account, is a different thing and works. Its lines are on the budget side; the tracking side has one, with no category, and the register reads the other's as `transferLines`.

### 10.4 Size and limits
The whole history comes across, on Cloudflare's free plan, over as many days as it takes (product plan D36).

**Rows written.** The free plan allows 100,000 a day and refuses every query past that until midnight UTC, reads included. So an import stops itself at 85,000 (`IMPORT_ROWS_PER_DAY`), counted in `import_usage` for every plan together, which leaves room to use Allot. Past it a request answers 409 `import_paused` with `resumesAt`. Clearing and `start` count too. If D1's own limit is reached anyway, every route answers 503 `daily_limit` (`worker/dailyLimit.ts`), and the import waits as well.

**Turning the limit off.** `households.import_daily_limit` covers every plan, for Workers Paid (D1's daily limit doesn't apply there) and for running locally, where nothing enforces it. It can be changed in the Household settings, before an import that would take more than a day, and while one waits. Off, `allowance.limit` is null and nothing pauses, but rows are still counted, so turning it on again takes effect the same day. Allot can't tell which Cloudflare plan it runs on, so it's on until someone turns it off. On the free plan with it off, Cloudflare's own refusal still pauses the import (`daily_limit`), and all of Allot with it.

**Carrying on.** The browser keeps the upload's requests in IndexedDB (`savedUpload.ts`) until it ends, because YNAB's data would have changed by the next day. The page carries on by itself: when the time comes if it's open, or when it's next opened in that browser. The page asks the server for the import's status each time it opens, and only then looks for (or deletes) what the browser kept: a remembered status may be from before the import started. Whenever Allot opens, on any screen, it also deletes kept data whose import the server says has ended or been replaced (`leftovers.ts`), except what was kept in the last hour, which another tab may be about to start. Another browser can only start the import over, or stop it. An import that stops can carry on, unless the Worker refused what's in it (422) or another import took its place: sending the same again would stop there again, so the page offers starting over instead (`canCarryOn` in `upload.ts`).

**Stopping.** "Stop the import" starts an upload with a `total` of 0, which only clears. Deleting writes rows too, so after an import that used up the day's, clearing waits as well. It needs nothing a browser kept, so any browser that opens the page carries on with it, and the daily cron finishes it otherwise (`finishClearing`). Meanwhile another import can be chosen, which takes its place.

**CPU.** The free plan gives a request 10 ms. So the browser does the heavy work: mapping, working out every month's stored totals with the same engine, packing YNAB's figures, and comparing them for the report. The Worker checks each request's rows and hands them to D1 as one JSON value per table (`INSERT … SELECT … FROM json_each(?) ON CONFLICT DO NOTHING`), where multi-row inserts needed about 90 statements for 300 transactions. The checks at `finish` are queries D1 runs. Real CPU time hasn't been measured on Cloudflare. A request that's stopped is retried, and stores nothing twice.

**Measured locally with real plans** (`npm run ynab:check`, D1's `meta.rows_written`): a plan with 10 years of history and over 10,000 transactions writes 115,000 to 160,000 rows, in about 50 requests. That's about two days for one plan at 85,000 a day. About 90% of the rows are the transactions and their lines. A transaction writes 5 rows (6 if it isn't reconciled) and its line 5, their indexes included. YNAB's transaction ID isn't stored in `external_id`, which saves one each: the row's own ID is made from it. `WITHOUT ROWID` tables would save 4% to 13% more, but drizzle-kit can't write them, so a later rebuild of a table would quietly drop the option; not planned.

### 10.5 Verification
After the upload, the browser compares Allot's stored numbers with YNAB's own figures:
- each account's balance (cleared and total);
- each category's `balance` for **every month**, against `category_months.available`;
- each category's assigned amount and activity for every month;
- each month's "Waiting for a job" W, worked out with **assignments through that month only** (YNAB's past months don't count later assignments), plus "Needs a category" N (transfers to tracking accounts that have no category included), against YNAB's figures: W + N = Ready to Assign + Σ cards (payment category available + balance, a card in credit counting as 0) + YNAB's Uncategorized available − this month's uncategorized lines on cards. The cards' term is what the payment categories hold beyond the debt. Uncategorized card spending is already in the debt, so it comes off YNAB's Uncategorized in its own month; YNAB never takes it from Ready to Assign, while Allot takes it from next month's waiting, which the card term then matches. A month in which a card was in credit, and the month after, are marked as explained if they differ.

`domain/ynab/verify.ts` does the comparison (`verifyImport`), from YNAB's figures in `MappedPlan.ynab` and Allot's after the rebuild; `allotFigures` works Allot's out in memory from a mapped plan. With real plans every figure matches in every month, with nothing to explain.

The result is a report: everything matching is green; each difference lists the month, category, both values and the transactions involved. Differences point to what was changed in Allot, or to a fault in the engine (§6).

**In the code** (`worker/services/importReport.ts`, `client/import/ReportScreen.tsx` at `/plans/:planId/import/report`): `GET report/figures` answers YNAB's packed figures and Allot's (balances, stored `category_months` and `plan_months`, and each budget card's change and uncategorized lines per month) as one text. D1 writes Allot's as JSON and the Worker passes both on unread; the browser reads them (`readFigures`) and runs `verifyImport`, so the report is always as things stand now. Differences are grouped by accounts, categories and Waiting for a job, each with both values and the difference; a category or month shows its lines on request (at most 200), and an account links to its register. At most 200 differences are listed: past that the cause needs fixing. Months after the last stored one (the files run to YNAB's next month) are listed as not checked.

### 10.6 Following YNAB
After the import a plan **follows YNAB**: people keep budgeting there, and Allot catches up when asked. A plan follows from the import until someone stops it (§10.7, `ynab_imports.accepted_at`).

**An update** (`client/import/FollowScreen.tsx`, `runUpdate.ts`):
1. The browser reads the whole plan from YNAB, as for an import, and maps it the same way. The plan has to be the one imported (`ynab_plan_id`). The token can be kept in the browser (`localStorage`), only when "Remember the token on this device" is ticked.
2. It reads what Allot holds: `GET follow/plan`, `follow/transactions` and `follow/lines`, texts D1 writes as JSON (`domain/ynab/followState.ts` has the columns). They have to be from one plan revision.
3. `planUpdate` (`domain/ynab/follow.ts`) works out the differences and the monthly totals they lead to. Rows match by the ID made from YNAB's, without its date part, so a transaction whose date changes keeps its row. It also names each change other than a transaction (`PlanChange`), which the page lists. That list is only in the browser, and goes when the page is left.
4. `POST update` stores them, at most 300 transactions and assigned amounts a request, each request leaving the plan whole. The last also stores YNAB's figures and adds one activity entry, not undoable.

**What was changed in Allot is kept.** `ynab_imports.stamps` lists the `updated_at` the import and each update gave their rows. A row with any other was changed in Allot: an update leaves it, and the page lists it with "Use YNAB's version". Once it's the same as in YNAB again it's stamped, and follows YNAB from then on. A transfer's two sides are kept or changed together. Assigning $0 deletes the row, so money taken away in Allot is recognized by YNAB's figure from the last update. A category deleted in Allot stays deleted, and what YNAB adds to it needs a category. Transactions deleted in YNAB are marked deleted; accounts are closed; a category goes once nothing kept is in it. A shared line that's on a tab isn't changed. One that isn't on a tab stops being shared when YNAB removes it, makes it a transfer or moves it to a tracking account.

**A file older than the last update** would take newer changes back out. YNAB counts the changes to a plan (`server_knowledge`, in its answer and in a saved file), and `ynab_imports.server_knowledge` keeps the count from the import and each update. When a file's is lower and it would change something, the page says what and asks first (`runUpdate.ts`). A plan last updated before Allot kept the count isn't asked about until its next update.

**Safety:** an update names the revision it was worked out from (409 `import_changed` otherwise, and the browser starts again). In the same D1 batch, a statement fails, and undoes everything, if the totals don't add up or a transfer has lost its other side (422 `import_totals`). An update that changes nothing goes without this check, which reads about 175,000 rows in a plan with 13,600 transactions. Updates count toward the daily rows (§10.4).

**Off while following** (409 `following_ynab`): linking banks, bank files and settling up, which would add transactions YNAB has already or never will. The dialogs for banks and bank files say so when they open (`UnlessFollowing.tsx`). Scheduled transactions aren't entered. Marking things as shared works.

**Measured locally with real plans:** an update with nothing new writes 4 rows. One with 40 new, 16 changed and 5 deleted transactions, one of them years old, wrote 600 to 1,500 rows, in one request. Allot's own rows come to a few MB to read.

### 10.7 Leaving YNAB
"Stop following YNAB…", under the update, runs one last update when there's a token, says how many figures still differ from YNAB, and stops following on a second press (`StopFollowing.tsx`, `POST stop`). It can also stop without updating, for when YNAB can't be read any more. The request names the revision the figures were compared at (409 `import_changed`). Differences don't stop it: they're what was changed in Allot, and the check still lists them. From then on Allot enters scheduled transactions, banks can be linked (§9.7), and settling up works. Following again means importing again.

## 11. Shared expenses and settle up

- **Sharing is between two plans** (a `sharing_pair`), not two logins. Payers, balances and settlements all refer to plans. When a plan is in only one pair, ticking shared needs no extra choice. If a plan is ever in several pairs, the tick asks which.
- **Ticking a line as shared** creates a `shared_item` with `shared_amount = line amount` (outflows become positive shared costs, refunds negative), the usual ratio, and the shared category from the plan's mapping. It has no tab, so its state is **Shared** (`to_share`).
- **Adding to a tab** sets `tab_id`. Moving between open tabs changes it. Removing from a tab clears it.
- **Unticking** deletes the item if it isn't on a tab. If it's on a tab, the user must remove it first. If it's settled, unticking is refused (undo the settlement first). An undo or redo that would share a line again is refused if the line's amount has changed since, or its transaction has been deleted or made a transfer (`sharesChanged`): none of those change the shared item, so the check on `updated_at` misses them. Any other change since doesn't stop it: the item comes back with its transaction's date and payee as they are now, and its shared category follows the line's category by the same rule as an edit (`sharedItemNow`). For that, the recipe of a tick or an untick also has the category each line had (`lineCategories`). Without it, in recipes saved before it was added, the shared category comes back as it was.
- **Editing a shared line:** a transaction's lines keep their ids when it's changed, so the item stays on its line. A whole-line share follows the line's new amount; a partial one stays while it still fits. Removing the line, or deleting the transaction, drops an item not on a tab and is refused for one on a tab or settled; a settled line's amount can't change, though after the bank has changed it, an edit that leaves it alone is saved and the item stays as it was settled. When the line's category changes, in the form, in bulk, on approving, or because its category is merged or deleted, the shared category becomes the new one's match if it was empty or still the old one's match, and empties when there's no match. One chosen by hand stays, a settled item keeps its own, and an item on a tab is never left without one (`sharedCategoryAfter`). Moving a shared transaction to a tracking account is refused (`tracking_account`) until it's unticked. The bank isn't refused: an item that isn't settled follows its amounts and dates, also when a bank transaction is matched or joined to a shared one, and a transaction it removes takes its unsettled items with it. Settled items catch up if the settlement is undone.
- **Settle up screen:** either plan changes any of the pair's items and tabs; moves need a shared category and an open tab; "Add all" makes a new default tab once the last one is settled. The API is listed in §8.
- **Settlement math:** `domain/settlement.ts`:
  - per-category balances using basis-point shares;
  - the net rounded once, half away from zero;
  - category lines rounded by largest remainder so they add up to the net exactly;
  - B's lines are the exact negation of A's.
- **Settling** writes, in one batch with both plans' revision claims:
  - a settlement transaction in each plan's settlement account (`source = settlement`, uncleared, payee "Settle up: <other plan's person_name>"), with one line per category via each plan's settlement mapping;
  - the `settlements` and `settlement_legs` rows;
  - the tab closed;
  - the monthly totals for every touched category in both plans.
- **Matching the e-Transfer:** bank sync matches the incoming or outgoing e-Transfer to the settlement transaction (§9.2, step 4).
- **Undo** restores the tab. Its items follow what changed while they were settled: their transaction's amount, date and payee, and an item goes if the bank removed its transaction (`reopenedItemChanges`). The shared category stays, since the one the line had when it was settled isn't kept. If a leg was already matched to a bank transaction, the bank data is split back out into a standalone transaction (needs review) before the settlement transaction is removed, so the real e-Transfer is never lost.
- **The settlement's own transactions:** deleting one, making it a transfer or changing its amount is refused (`settlement_transaction`), since the other plan's would stay as it was. Undoing the settlement removes both. Anything else about one can change, and the bank isn't refused.
- **Category mapping:** each plan has an import mapping (its own categories to the shared ones) and a settlement mapping (the other way), with suggestions from matching names.
- **An e-Transfer already in the bank:** settling takes over a bank or file transaction waiting for approval in the settlement account with exactly the leg's amount, nothing categorized, dated from 14 days before settling to `MATCH_DAYS` after: the settlement transaction gets its bank link, date and cleared state and the waiting copy is soft-deleted without its link. That covers an e-Transfer sent before Settle up was pressed, and settling again after an undo.
- **In the code:** a write can claim a second plan (`Planned.other` in `services/write.ts`): its revision, changes, totals and its own activity entry go in the same batch. A shared category with no settlement mapping falls back to the one category whose import mapping points at it. Settling sends the `netA` the preview showed and is refused if the tab changed. Undo reopens the tab (folding in a default tab opened since). It works on reconciled settlement transactions too.

## 12. Activity log and undo

- **Every service write** returns an `ActivityEntry`: what happened, a one-line summary, and an **undo recipe**. The recipe is the write's change set (§6.4): before- and after-images of every row it changed, created or deleted. The summary of a changed transaction or transfer, scheduled ones included, names what changed, such as its memo, its split or how often it repeats (`domain/transactionChange.ts`), so two changes to one can be told apart.
- **Undo** checks that those rows haven't changed since (by `updated_at`). Then it applies the before-images, in reverse order, as a new change set through the same write path, so the totals are recalculated and the undo is logged too. If something changed, the undo is refused with an explanation. So is one that would change a closed account's balance (`refuseClosedBalances`), for Redo and for undoing a settlement too, until the account is reopened. So is an undo or redo that would put a scheduled transaction in a closed account, on either side of a transfer (`refuseClosedSchedules`). So is one about sharing that would leave things wrong (below). One that would close an account, by redoing its closing or undoing its reopening, is refused as closing it is, if it has money or scheduled transactions by then (`refuseClosing`). One that would bring back a name something else has taken is refused until that's renamed (`refuseTakenNames`, §8). One that would put a category back in a group deleted since is refused until the group's deletion is undone (`refuseDeletedGroups`), since the plan shows only groups in use. Redoing a group's deletion is refused as deleting it is, if it has categories by then (`refuseDeletingGroup`). Deleting a transaction marks it deleted rather than removing it, so undo can put it back.
- **Undoing what's shared or settled:** sharing a transaction doesn't change its own row, and settling a tab doesn't change the items on it, so the check on `updated_at` misses both. Undo and redo look at what they would change, in the same trip to the database, and are refused when they would:
  - change an item on a settled tab, take one off it or put one on (`refuseSettledItems`): what was paid is worked out from them. The settlement has to be undone first;
  - change a shared transaction and leave its item behind (`refuseLeftBehind`): move it to a tracking account, delete it, make it a transfer, or give it an amount, date, payee or category the item doesn't have. An item the same change includes goes with it, and a settled one keeps its own date, payee and category, as in an edit. Only what the undo or redo changes is compared, since a bank can have changed a settled one's amount;
  - share a transaction again at another amount, or once it's deleted, a transfer or in a tracking account (`sharesChanged`, `refuseSharedAgain`).
  - `undoShared.test.ts` makes changes, undos and redos at random and checks that these hold, and that the latest change can always be undone.
- **Undoing step by step:** an undo puts rows back exactly, `updated_at` included, so the change before it can be undone next. Undoing a reconciliation is the exception: its transactions get a new time, so earlier changes to them are refused. So is a shared item that comes back different because its transaction has changed (§11). The entry's own recipe is given the new item, so that undo can still be redone, and that redo undone.
- **A change in several parts,** such as a large file's import or approving hundreds, has an entry for each part and one Undo for them all. `useUndo` sends undos one at a time, newest first, since writes to a plan at the same moment collide (§6.4).
- **Undoing a settlement asks first**, since it can't be undone or redone: from Settle up, the Activity page, the toast and Ctrl-Z. `useUndo` asks through `lib/settlementUndo.ts`, and the plan's layout shows the question.
- **Redo** (`redoActivity`) applies the after-images of an undone change through the same write path, if its rows are still as they were before it, and clears `undone_by`, so the change can be undone again. The redo is logged, and the undo's entry gets the redo as its `undone_by`: the Activity page leaves both out when they're from the same day. It's refused if something changed since. Undo and redo are both refused if they'd put something in a category that's been deleted. Settling up and reconciling can't be redone, since they take more than their recipe; the message says to do them again.
- **The UI:** Ctrl-Z, or Cmd-Z on a Mac, on every screen of a plan (`lib/undoKey.ts`). It steps back through the changes made in this tab since the app was opened, never someone else's or a bank's. Pressed while a change is being saved, it waits for that one, and does nothing if it fails. Ctrl-Shift-Z (Cmd-Shift-Z on a Mac), or Ctrl-Y except on a Mac, redoes what was undone here, one at a time, until there's a new change. One that's refused says why and is passed over the next time. A field that's been typed in keeps the keys for its text, and so does an open dialog.
  - A toast with Undo follows big changes (`domain/activity.ts`: settling up, imports, deletes, bulk edits), and every change on a phone or tablet, which has no such keys. Elsewhere an everyday change is only told to screen readers, unless it's a transaction added or changed that the register doesn't show, such as one that doesn't match the search: its toast shows. Write responses say their `action` and whether they're `undoable` for this.
  - The Activity page lists every change to the plan, with Undo.

## 13. Reports
- **Month-aligned reports** (spending by category, over time, income vs spending) group lines by month in one query each; a few hundred to a few thousand result rows, fast at any history length.
- **Arbitrary date ranges** query `transaction_lines` by `(plan_id, month)` and date, reading only the range asked for.
- **Net worth** works back from each account's stored balance, taking off each month's transactions, so a year's report reads about 2,900 rows rather than the plan's whole history.
- **"My share only"** subtracts the other plan's share of shared items that aren't settled yet. After settling, the settlement lines already adjust the categories.
- **What changed** reads the month and the 6 before it (12 for the longer comparisons) in one query (`GET …/reports/same-days`), each only as far in as the range's last day, with how many purchases each amount is from and how much of it is settling up. A transfer with a tracking account that isn't a debt is `saved` instead of spending, by the account's kind: YNAB gives every savings and investment account the kind "Other asset", so those count too. The other spending reports still count these transfers, as the plan does. An open row lists only the transactions in its amount (`only` on `GET …/reports/lines`). The client works out the medians and what stands out (`client/lib/whatChanged.ts`): a change of at least a tenth of the category's usual and a hundredth of everything's, at most 8. It needs 3 full months before the one shown, or all of the same month last year (`comparedMonths`). Settling up counts in its own month (§20), so the report says how much it moved.
- **Lines that need a category** are read by a query of their own, by the same rule as the plan's totals, and answered under the ID `none` (`NEEDS_CATEGORY`), as in the register's category filter.
- **Income by payee:** income lines grouped by payee. Starting balances are left out: the adjustment with the same `created_at` as its account, and anything with the payee "Starting balance", as YNAB's have. Adjustments made while reconciling count.
- **Charts** are drawn in the browser with Recharts (`client/reports/charts.tsx`), loaded only on the Reports route (code-split, about 137 KB gzipped). Every chart has its table under it, which is also what Export CSV writes. The amounts beside a chart are round steps, and the months under it are evenly spaced from January, as many as fit (`client/lib/chartTicks.ts`). The file starts with a byte-order mark, so Excel reads its accents, and text that looks like a formula is written with an apostrophe before it.
- **In the code:** `/api/plans/:planId/reports/…` returns small aggregates by month and category, payee or account for a date range and accounts; the client filters categories, builds the charts and tables, and keeps the filters in the address. The lists for the filters and names (`GET …/reports/lookups`) are read in one trip.
- **A first visit** asks for the figures along with the lists when the address says all they need (`loadFigures` in `client/lib/reports.ts`). All time, a custom range and What changed wait, since their dates depend on the plan's first transaction, which comes with the lists. So does the comparison with earlier dates.

## 14. Front end

- **TanStack Router** with file routes. Search parameters (register filters, report ranges) are validated with zod, so filtered views are shareable URLs.
- **TanStack Query** for all server data:
  - query keys per plan and month;
  - **optimistic updates** for assigning, moving money, undoing and redoing either, categorizing, approving and ticking shared. Nothing is read again until every change to the plan on its way is answered (below), or it would show things as they were for a moment;
  - **after a write** (`lib/refreshPlan.ts`), what it affects is read again. The write's answer names the areas (`affects`: the names in `domain/planAreas.ts`, worked out from the tables it changed by `services/affectedAreas.ts`), and anything on the screen outside them is left alone. Null means everything, as after an undo, a redo or a reconciliation, and so does a write that failed. The activity, the plan's settings and the YNAB import have no area, so they're always read again. A read that starts using another table goes in `affectedAreas.ts` too, or it would show old figures; `affectedAreas.test.ts` makes each kind of change and checks that every read that differs was named;
  - **quick changes** share one round of reads: every change counts itself in and out (`changeStarted`, `changeSettled`), and the last one to be answered reads for them all. Until then what's out of date is only marked, so a screen opened meanwhile reads it;
  - **registers** without filters read only the loaded pages the write shows on. The write's answer says which (`register`: dates and shared lines, from `services/registerTouch.ts`); null means it can't tell, and every loaded page is read again. Marking a transaction cleared names it even when it already was, such as one reconciled meanwhile, since the screen showed otherwise. Marking sends the mark on the screen too (`shown`), so "not cleared" leaves one reconciled if it showed as only cleared. `through` on the register's API bounds a page read again, so nothing is missed or shown twice. A first read, or one in the background, that began before the write is started again (`mayMissWrite`): Query would otherwise keep its answer as fresh. Marking a transaction cleared shows at once, which stops a register being read again; it stays marked as out of date (`showCleared`), so every loaded page is read once the change is answered;
  - **after approving**, the rest of the list to approve stays as it is and is read again when it's next opened, since reading it looks up every payee's history. It's read again right away when the approval could affect what it says about the others (`restStands`, `lib/approvals.ts`): a category other than the one suggested for the same payee's others, sharing that differs from what's said of them, or half of a suggested transfer. What's left moves up into as few pages as hold it (`without`), so reading it again reads about as many as are shown, and when the end of the list comes near the screen the next page loads. Any other change that affects the list reads it again, such as a payee's new name, which others waiting may get too. Of several quick changes, it has to stand after each one that affects it. A new suggestion in the list needs a rule there;
  - **opening the home page without saved data** (`lib/firstOpen.ts`), as on a first visit or after a new version, asks at once for `/api/me`, the plan screen's code and, when a plan has opened on this device before, its figures: the month and accounts, or on a phone the accounts, the categories and the register last open, with what's above its rows. That plan's ID and the household's time zone are remembered in `localStorage` (`lib/lastPlace.ts`), so they outlast the saved data. They're only a guess: `/api/me` decides what opens, and a refusal for a plan that's gone is never shown;
  - **opening or reloading a plan's own address without saved data** (`loadPlace`, in the same file) asks for that screen's figures along with `/api/me`, since nothing in a plan is drawn until its currency and time zone are known. A register's come with the categories and what's above its rows, so nothing there arrives after them and pushes them down: what waits to be approved, an account's bank link and, unless it's filtered, what's upcoming. For Reports that's only the lists its filters need. The plan's bare address and a register filtered by dates depend on what day it is, so they use the remembered time zone, and wait for `/api/me` without one;
  - data counts as fresh for a minute (`staleTime`), so going back to a screen or tab doesn't load it again. Opening or reloading Allot always does, for what's on the screen;
  - **the months beside the open one** load in the background (`useMonthsBeside`), so the plan's arrows open them without a wait. After a write they're read again only when one is opened, which shows what was loaded before, dimmed, until then: reading them after every write made each one cost three months;
  - **old figures dim while new ones load** (`<Dims>` in `ui/Dims.tsx`): the plan's amounts, account balances, the register's rows and Reports. `lib/oldFigures.ts` notes what went out of date while it wasn't on the screen, including everything put back from the device. What's on the screen when a change is made there isn't noted, since the new amounts already show. Dimming starts after 300 ms, and ends if loading fails or the connection is lost.
- **TanStack Virtual** for registers, including the All accounts list. Measured heights are kept by transaction, not by place in the list, so they stay right when one is added or deleted above.
- **Offline (D21):**
  - **The app shell:** `vite-plugin-pwa` (configured in `vite.config.ts`) writes the manifest and a service worker that keeps every script, style and font. Builds only: the dev server has no service worker. `scripts/make-icons.ts` draws the icons in `public/`.
  - **The data:** Query's cache is saved to IndexedDB for 7 days (`lib/savedData.ts`) and put back before the first render. Each register, and each list to approve, keeps its newest two pages; its searches aren't saved. Payees are saved too, so only a payee field, or a button for adding a transaction that the pointer or the focus reaches (`usePayeesAhead`), reads them. Ones that load after someone starts typing open the field's list then. Imports, bank link sessions and settlement previews aren't saved. Data saved by another build is thrown away, since its shape may differ. A few seconds after a plan opens, the daily screens (this month, accounts, what's to approve, All accounts) are loaded so they open offline without having been visited. Ones read in the last 5 minutes, also before a reload, and not changed since, aren't read again.
  - **The connection** (`lib/connection.ts`) is `online`, `offline` or `signed_out`. It follows the API's own answers as well as the browser, since a phone can have a network and still not reach Allot. Unless it's `online`, queries pause on what's saved, and a change is refused before it's sent, never queued. Every 15 seconds while the app is in view it checks whether the server is back.
  - **An expired Cloudflare Access session** answers the API with a redirect to another origin, which looks like having no connection. The client doesn't follow redirects, so it can tell the two apart. Reloading wouldn't help, because the service worker serves the page, so "Sign in again" opens `/api/sign-in?to=<screen>`: the service worker never answers for `/api`, so Access signs the person in and the Worker sends them back (only to paths on this site).
  - **The bar** across the top (`ui/StatusBar.tsx`) says offline or signed out, when the oldest data on the screen was saved, and when part of the screen isn't saved. A panel with nothing to show says so too (`ui/LoadingPanel.tsx`), as do a month of the plan, a report, and the lists inside them: a category's spending by month and its transactions, and the transactions behind a report's row. The bar goes by the queries in use, so one for something that never shows offline, such as the banner about backups, is turned off. The everyday controls that save are turned off (`saves` on `Button`; the Assigned, Share and Cleared controls by themselves); any other change is refused with a message.
  - **New versions** wait for "Reload" in the bar, so a half-typed change isn't lost. The button says "Reloading…" until the page goes. A page that no service worker serves, as after a forced refresh, isn't told when the new version takes over, so it reloads by itself after 5 seconds.
- **Mobile:** its own layouts for the account list (the phone's home screen, with counts to approve), an account with its transactions to approve, adding a transaction, plan (assign, move, cover) and Settle up, with large tap targets. The full feature set is on desktop only (product plan §9).
  - **Getting around** (`PhoneNav.tsx`): the header says where you are: the month on the plan, the way back from an account or a page of Settings, or the section's name. The tabs are at the bottom, with the logo's coin in the middle, which adds a transaction from every screen. A plan that doesn't share has Activity in Settle up's place.
  - **Sheets** (`ui/Surface.tsx`): every dialog comes up from the bottom, stops above the keyboard, and keeps its buttons in view at its end. Its colour carries on behind the keyboard, which is see-through on an iPhone. A wider screen has the same dialog in the middle.
  - **Closing a transaction's details** with Escape, a press outside or the sheet's X asks first when something typed or changed would be lost (`hasTyped` and `hasChanged` in `accounts/transactionForm.ts`), on a wider screen too. Cancel closes them at once.
  - **A new transaction** asks for the amount, payee and category, then the account and date, which start filled in. The rest is under "More details".
  - **Choosing a category** (`accounts/CategorySheet.tsx`): a search over the categories, each with what it has this month (`useAvailable`), as the picker on a wider screen shows too (`TypedPicker` in `accounts/fields.tsx`). A transaction to approve that has no category yet opens it with a swipe right or its tag button. Choosing one there only marks it: Save gives the transaction the category and leaves it to approve, and Save and approve does both. The details have the same two buttons. With a category, a swipe right or the tick approves. A swipe left opens the details.
  - **A transaction's row** has the payee over its category and the amount over the date (`accounts/PhoneRowText.tsx`), the same in the register and in what's to approve. A swipe left opens the details, as tapping the row does. In the register the cleared toggle is at the end, and a swipe right does the same as the toggle.
  - **Searching** from the list of accounts looks in all of them.
  - **Typing an Assigned amount** (`plan/AssignedField.tsx`, `plan/AssignKeys.tsx`): the amount is in an outlined field, as on a wider screen, so it's clear it can be typed. The outline is as tall as the slot beside it, and the field as tall as the row, for tapping. A number pad has no +, − or Enter, so those are just above it, with Next, Save, the money waiting for a job and what the sum comes to. An iPhone moves the top of the screen out of sight to make room for its keyboard, and the plan's bar with it, so the bar alone isn't enough. Once an amount is typed, it's what will be left after saving, so going below $0 shows before it happens. A sign goes after all that's there, on any screen and wherever the cursor is, and the field widens to the left while it holds a sum.
- **Design (product plan §3.1, decided T9):**
  - **Our own components, not a styled kit.** Behaviour and accessibility come from headless primitives (React Aria Components: focus, keyboard, menus, dialogs, comboboxes). No pre-styled component library, so the app can't drift into the generic look.
  - **Design tokens** (colours, type scale, spacing, radii, shadows, motion durations and easings) live in one Tailwind theme file, `client/styles.css`. Components use tokens only, never one-off values.
  - **Visual direction:** Coin slot (product plan D29). Tokens start from its Sage colours, light and dark (product plan §3), radii, the coin and the slot well. From 40rem up, a media query in `styles.css` gives the same tokens flatter, smaller values (product plan D34): 6 px panels, 5 px controls, 15 px text, less padding (`--panel-x`, `--panel-y`). Sizes that aren't tokens, such as row heights, use `sm:`.
  - **Typography:** Gabarito for headings and large amounts, Figtree for everything else, both with tabular numerals (product plan D29). Both are open-source (SIL Open Font License) and self-hosted (no third-party font requests). The system font stack and Inter are ruled out as the brand face.
  - **Slot** is a component (`<Slot>`) like `<Money>`: the Available amount and a recessed well, its fill showing what's left, and a Brick fill when overspent, striped on a phone. The amount is inside the well on a phone, and beside a slim one from 40rem up. The amount is always text, so the fill is never the only signal.
  - **Light and dark** themes, following the system setting (D23). Each colour token has a dark pair, with contrast checked in both. Tokens use CSS `light-dark()`, so each holds both values; `.theme-light` and `.theme-dark` force one.
  - **The components page** (`/components`) shows every token and component in both themes side by side. Check a change there before building it into a screen.
  - **Money** is rendered by one component (`<Money>`): the plan's currency (§6.5), tabular numerals, `$1,234.56`, a true minus sign, and colour for negatives. An amount inside a sentence from the server, as in Activity and the toast, goes through `<UnbrokenAmounts>`, so a line never breaks between the minus and the amount. `<CountedMoney>` (`ui/counting.tsx`) counts to a new value when money moves, on the plan: the coin, Assigned, the slots and the totals. It counts only within one `CountingScope` (a plan's month), so another month's amounts show at once, as do an amount that was just typed and everything under reduced motion.
  - **Motion:** short (150–250 ms, and 450 ms for amounts and slots when money moves), never blocking input, and off when the system asks for reduced motion.
  - **Icons:** one set with a consistent stroke, as inline SVG. No emoji.
- **The plan screen:** `/plans/:planId/:month`; `/` opens your own plan, on the month last open, or on a phone its accounts. Until the plan has an account and a category (`lib/planStarted.ts`), a phone opens the month too, where Getting started is. `/plans/:planId` opens this month.
  - **Assigned fields** work like a spreadsheet: focusing selects the amount, Enter or ↓ saves and moves down, Shift+Enter or ↑ moves up, Escape puts the amount back. An empty field saves $0.00. With a category's details open and no field in use, ↑ and ↓ go to the Assigned field above or below that category (`useShortcuts` in `PlanScreen`). Fields take math (`domain/amountInput.ts`, a small parser, never `eval`).
  - **One popover for moving money** (`MoveMoney`): the amount is filled in and choosing the other side moves the money, so covering overspending is one choice. Any amount is allowed, so what the side giving the money will be left with shows as the amount is typed: beside each category when choosing where it comes from, or under the amount when that's already known. Enter in the amount goes to the list, and Enter there moves the money. It also assigns from, or takes back to, "Waiting for a job" (an assign on the server).
  - **Changing month draws only the figures again.** React Aria's buttons, menus and popovers are most of the work of drawing the plan, and they're the same every month. So a row's name, its Available button and a group's menu are kept as they are (`memo`), and read what changes, the amount or what's moved, from a context (`RowMove`, `MenuGroup`). What's given to them has to stay the same from month to month, or all of it is drawn again.
  - **Every write is optimistic** on the month's cache, then refreshes the plan's queries (above), since later months and balances change too. Each write sends its own `Idempotency-Key`, kept across retries; only network failures and stopped requests are retried. A connection that drops for a moment, or an answer that is lost, is tried again for about three seconds; a change made while offline is refused at once. When the connection stays away longer, the message says the change may already be saved, and `connectedFetch` keeps its key: the same request sent again within 10 minutes uses it, so it can't be saved twice. Saving anything else in between forgets it.
  - **The toast** shows a write's summary with Undo where it's needed (§12), and errors in the same place. One at a time, in a live region; it stays while pointed at or focused. On a phone with a sheet open, it's above the sheet if there's room, else just above the sheet's buttons (`ui/useOverSheet.ts`), so it never covers the title. Its Undo works there too, and leaves the sheet open. While a newer change is being saved, its Undo is off and Ctrl-Z waits (`lib/saving.ts`), since the message is still about the one before.
  - **The coin** is marigold with money waiting, sage at $0.00 and brick when over-assigned. At $0.00 it says "every dollar has a job", or "no money yet" while nothing has happened in the plan (the month view's `empty`: no stored months). On a wider screen it's 40 px (`size="bar"`) with its amount beside it, the largest figure on the screen. The month's name and the amount have fixed room (`MonthNav`, `Coin`), so the arrows and buttons stay put from month to month; "Back to" this month is under the name. On a phone the month is in the header, in the logo's place (`PhoneHeader`), and the coin has one line with the most urgent action; the rest open under it. The Spent column is left out there, and a long name takes two lines, so names aren't cut off. A transaction to approve takes two lines, with a tick to approve it.
  - **What stays at the top** (`plan/PlanScreen.tsx`): on a wider screen, one piece (`data-plan-bar`) with the month, the coin and its buttons (`WaitingBar`) over the columns' names and the month's totals (`Totals`). `WaitingBar` reaches over the details' column too, so its buttons fit on one line more often, and gives its height as `--waiting-bar` for that column to stay under it. On a phone, `PlanBar` names the columns with the totals, and holds the amount waiting and its button once the coin has scrolled away. Both go under the offline strip, which gives its height as `--status-bar`. Group headings have their group's totals; totals count hidden categories.
  - **The plan's columns** go by the plan's own width (container queries in `PlanScreen.tsx`), so the details can stay beside it. Assigned and Available are each one width in every row, and grow from their usual sizes when the month's longest amount needs more (`lib/amountEms.ts`), which takes room from every name. The totals don't count towards that: on a phone, long ones are smaller instead. On a phone narrower than 360 px, Available has no room to spare, so the names get it. Where names have less than 88 px they're smaller, and a word that still doesn't fit is cut off, never broken. The names narrow first, to 160 px. Then the amounts tighten (under 596 px), Spent goes (under 500), and Available's slot leaves its amount alone (under 380). Under 350 px, or sooner with long amounts, the table scrolls sideways with the names staying in place, which is mostly when the details are over it. The headings are apart from the table, to stay at the top, and `useSideways` keeps the two in step.
  - **The register's columns** can be dragged, and keep their widths on the device (`lib/columnWidths.ts`). Amount is at least as wide as the longest amount in the loaded rows, their splits and what waits to be approved (`registerEms`, given to the page as `--amount-room`), whatever width it was set to, and takes that room from the names.
  - **An account in a narrow window** keeps the wider screen's layout, but with less than 780 px beside the sidebar (`useNarrow` in `lib/useBeside.ts`) its header leaves the name its room: what's cleared, what's not and the bank's balance move together to a line of their own under it, and "Link a bank" to the bank's line. The fields of a row that's added or changed in place then take two lines, with the payee on the first and the category on the second.
  - **The sidebar** (`Sidebar.tsx`) is beside every screen but a phone's: the logo, the plan switcher, `Sections`, `AccountNav` and Settings. It stays in view under the offline strip, and its middle scrolls on its own. From 40rem to 64rem it's always the strip of icons below. Counts and balances each have a column, the count for each account is a quieter marigold than the total beside Accounts, and cents are quieter than dollars (`Money`'s `scan`). Each group's total is larger and bolder than the balances under it, and a credit card with money owing (`owesOnCard`) has a Marigold outline round its balance, here and on a phone, and "To pay" beside it in its register. It usually takes 280 px, but can take from 68 to 400, so a layout that needs a wide screen goes by the room left, not the window: `roomy:` and `tight:` classes, from 1000 px (`lib/useBeside.ts`). Its edge can be dragged from 200 to 400 px, and past that it collapses to a 68 px strip of icons, where Accounts opens the list of them, with adding and linking (`lib/sidebar.ts`; remembered on the device).
  - **A category's details** (`plan/CategoryDetails.tsx`) are in the column beside the plan (`useDetailsPlace`), under the money waiting. On a phone, the category's name opens them in a sheet, with Cover, Move money and the menu of changes. With 940 px beside the sidebar the column is always there. From 700 it's there while a category is open. With less, the details slide over the plan's right side, and Escape closes them. In those two, using a row's amounts doesn't open them, as that would move the columns. They add no API: the figures and quick-assign come from the month view, spending by month from the spending report, asked for that category only (`categoryId` on `GET …/reports/spending`), and the transactions from the report's lines. From the top: what's available and the signed sum behind it, spending by month with the average of up to 3 months before (none until the plan has 2), the amounts Assigned could be, and the month's 5 newest transactions. Only what can be pressed is in a box. The open category is kept from month to month, not in the address.
  - **Right clicks** (`ui/Menu.tsx`): `MenuArea` around something with an `ActionMenu` opens that menu at the pointer too. A long list's rows use `onRightClick` and share one `PointMenu`, so they don't each draw a menu: the plan's categories, the accounts and the transactions (`accounts/TransactionMenu.tsx`, or `BulkBar` for ticked ones). An account is a link, so its menu has "Open in a new tab", as the browser's would.
  - **Shortcuts of one key** (`lib/shortcuts.ts`) are ignored while typing, with Ctrl, Cmd, Alt or Shift, and while a menu or dialog is open. `ToApprove` uses them on the row that has the focus, and moves the focus on before a row goes. J, K and the arrows go on from its last row into the register (`accounts/rows.ts`), which keeps the row in focus and those beside it rendered when they scroll away. Undo is Ctrl-Z and redo Ctrl-Shift-Z, handled apart (§12). A key held down approves only once. Escape unticks the register's rows, unless one is being changed.
  - **Rows** are one line (28 px) where the plan is at least 820 px wide, by a container query: what's missing from a target and what's owed, either way, have a column beside the name. Narrower, they come right after the name, in fewer words, and go when Spent does. On a phone they're under the name.
  - **Development data:** `POST /api/dev/seed` adds a made-up budget to each development plan (`worker/devBudget.ts`), and `POST /api/dev/reset-budgets` clears them, with everything those plans share, and adds them again.
- **Copy (product plan §3.2):**
  - User-facing strings live next to their components, but every string passes a **copy lint** in CI: a test that scans `src/client` for the banned words and patterns (a list in `copy-rules.ts`) and for vague button labels ("OK", "Submit", "Confirm").
  - Plural-aware formatting helpers (`1 transaction`, `6 transactions`) and date helpers (`Dec 13`) keep wording consistent.
  - Each new screen gets a copy review against the rules before it ships.
- **Accessibility:** keyboard navigation for the plan grid and register on desktop, "Skip to content" as the first stop when there's a sidebar (`SkipLink.tsx`), a visible focus (`styles.css` lets `focus-visible:outline-2` show beside `outline-none`; where it would be cut off or covered by the next row, `-outline-offset-2` or `outline-offset-0` keeps it inside), and contrast checked in both themes. When a button that has the focus goes away or turns off, the focus stays close by: `ui/focus.ts` has `keepFocus` for what surrounds such buttons, and `useOpener` for the button that opens a form in place.

## 15. Security
- **Access:**
  - Cloudflare Access at the edge plus JWT verification in the Worker;
  - only the webhook path bypasses Access, and it requires Plaid's signature;
  - the Worker answers at one address only: preview URLs are off, and so is `workers.dev` when Allot is on a domain.
- **Changes from other websites** are refused (403 `other_site`, `worker/sameSite.ts`): a page elsewhere could otherwise send some through the browser of someone who's signed in. Every request but a read is checked by its `Sec-Fetch-Site` and `Origin`. One with neither isn't from a browser (Plaid's webhooks, scripts) and still needs its own sign-in or signature.
- **Secrets** are Worker secrets only: `PLAID_CLIENT_ID`, `PLAID_SECRET`, `TOKEN_ENC_KEY`, `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `BACKUP_PUBLIC_KEY` (§18).
- **Plaid tokens** are encrypted at rest and never sent to the client. **Never rotate `TOKEN_ENC_KEY`** without re-encrypting, or every bank must be re-linked, which uses up Items.
- **Logs:** query strings redacted. No transaction descriptions or amounts in logs; IDs only.
- **Data:** real exports live in `private/` (git-ignored). Test fixtures are made up.
- **Content Security Policy** (`scripts/securityHeaders.ts`): the build writes Cloudflare's `_headers` file, so every static file has it. Only Allot's own scripts and Plaid's run, and the page can only send requests to Allot, YNAB and Plaid. **A new outside address the browser uses must be added there.** The dev server, and so the end-to-end tests, run without it, because Vite puts scripts of its own in the page. Plaid's window opens without the `'unsafe-inline'` scripts its docs ask for. Styles do allow it, for React Aria and Plaid.
- **On the device:** nothing Allot keeps in the browser is encrypted, since the key would have to be beside it. API answers are `no-store`, so the browser's cache has no copies. Settings, **Data on this device** (`lib/deviceData.ts`) removes the saved data (§14), an import's data, a remembered YNAB token and layout choices, and closes Allot in every tab so none saves it again. It works offline. It doesn't sign out of Cloudflare Access.

## 16. Backups and recovery
- **D1 Time Travel:** restore to any minute in the last 7 days (free plan).
- **Weekly backup to R2, run by the Worker itself (decided T2).** Time Travel covers the last 7 days to the minute, so a weekly copy, kept for a year, covers everything older and the loss of the database itself. In that last case up to a week of changes is lost. The data never leaves Cloudflare, no Cloudflare API token is needed, and nothing about it depends on GitHub.
  - **Trigger:** a cron on Sundays at 11:00 UTC (`0 11 * * SUN`, 4 a.m. in Vancouver), an hour before the daily sync, starts a `BackupDatabase` Workflow. **Back up now** starts one at any time (`POST /api/backups`). While one runs, asking again answers with that one.
  - **What's in it:** every table in the schema except those in `NOT_BACKED_UP` (`worker/services/backup.ts`): stored totals, which a restore works out again, and rows that only matter for a while (idempotency keys, the import's daily count, and `backups`, which changes while a backup is made). A new table is backed up unless it's added to that list.
  - **Steps:** one page a step, in primary-key order: at most 250 rows or about 200,000 characters, whichever comes first, because an activity entry's undo can be large. D1 writes the page as JSON Lines itself, so the Worker only compresses and encrypts it. Pages are `backups/<UTC time>/<table>-<n>.jsonl.gz.age`.
  - **Queries:** the free plan allows 50 D1 queries per invocation, and Cloudflare doesn't say whether each Workflow step counts as one. So an instance saves 40 pages and then starts another, which carries on.
  - **Manifest:** `manifest.json` is written last, so a folder without one is an unfinished backup. It isn't encrypted and holds no names or amounts: the tables with their columns, rows and pages, the migrations applied, and whether the backup is a clean snapshot.
  - **Encryption:** [age](https://age-encryption.org), using the `age-encryption` TypeScript library with WebCrypto, to a **public key** (`BACKUP_PUBLIC_KEY`). The private key lives offline (password manager), so R2 never holds readable data and a leaked R2 bucket is useless. The standard `age` command-line tool can open the pages too.
  - **`TOKEN_ENC_KEY` is in the backup,** in `secrets.json.age`, encrypted like the pages. Bank tokens are encrypted with it, so without it every bank must be linked again. The deploy makes it and Cloudflare never shows it, so nobody could save it by hand. Whoever has the backups' private key can therefore read bank tokens too, but using one also takes the Plaid keys, which aren't in the backup.
  - **Consistency:** the steps don't run inside one database transaction, so each plan's revision (§6.4) and every table's row count are compared with what was saved. If something changed, the backup is made once more; if it changes again, it's kept but marked as not a clean snapshot. Time Travel covers exact point-in-time needs.
  - **Setup:** `npm run deploy` asks once whether to make backups, creates the bucket and sends the public key, making the key pair in `private/allot-backup-key.txt` if there isn't one. Turned down, the key is `none`. They're on when the Worker has a key and the account has the bucket; the script then sets `ALLOT_BACKUPS` for the build, which adds the bucket's binding. `-- --backups` asks again.
  - **Retention:** one R2 lifecycle rule deletes `backups/` after 365 days. A deploy adds it when it sets backups up and leaves it alone after that.
  - **Cost:** a few hundred thousand D1 rows read once a week at most (5 million a day are free) and an estimated 1 GB in R2 for a year (free up to 10 GB).
  - **Retries:** each step retries with backoff after a CPU stop. Writing a page to R2 overwrites the same key, so a retry is harmless.
  - **Monitoring:** each backup is a row in the `backups` table: running, done or failed. Settings has a Backups page with the last good one, its size and when the next is due. A banner with **Back up now** shows on every screen but Settings when the last backup failed, when one has been running for 6 hours, or when there hasn't been a good one for 8 days (`services/backupStatus.ts`). Development has no cron, so nothing is ever late there. Without a bucket and key, the page and banner are hidden and the cron starts nothing.
  - **Restore:** `npm run backup:restore -- <backup> --key <file>` (`scripts/restore-backup.ts`) downloads a backup, decrypts it with the private key, and loads it into a new local database with the migrations it was made with, then applies any newer ones. It checks the row counts, that every table is accounted for and that no row points at a missing one, then works out the totals. The everyday dev data and production aren't touched.
  - **Restoring onto Cloudflare:** `npm run backup:upload -- <backup>` (`scripts/upload-backup.ts`) loads the copy a restore made into a new database, `allot-<backup>`, and `npm run deploy -- --database <name>` switches to it. The database in use is never written to, and the private key stays on the computer.
    - **How:** `cf d1 query` sends about 90 KB of rows at a time as one JSON value (Linux allows 128 KiB in an argument), and longer texts in pieces. D1 always checks foreign keys, so tables go parents first, and a column that closes a loop (`plans.settlement_account_id`) is filled in last. Each request can be sent twice without changing or writing anything, so it carries on from wherever it stopped (`upload.json` in the copy's folder).
    - **Daily limit:** rows count toward the free plan's 100,000 written a day, and two plans with about 10 years of history came to about 275,000 in the YNAB import (§10.4). It stops at 85,000 a day, less what an import wrote that day in the database in use, so it takes about four days. Creating the indexes last would write just as many rows (measured on local D1).
    - **Check:** at the end, every row is read back and compared with the copy. The deploy refuses a database that hasn't passed.
    - **Switching:** the deploy also sends the backup's `TOKEN_ENC_KEY`. Later deploys use the database the deployed Worker is bound to, not the one named `allot`, and stop if it's gone while another exists.
    - **Testing:** `cf d1 query` has no local equivalent, so tests stand in for `cf` with SQLite. It was also run against local D1 with a real-sized copy: about 216,000 rows over 3 simulated days, every row the same.
- **Restore drill:** restore a backup from production now and then, and check it.

## 17. Testing
- **Unit tests (Vitest)** for `domain/`:
  - **property tests (fast-check)** for the budget engine (incremental = rebuild; totals never drift), settlement (mirroring, rounding, sums), money parsing and matching;
  - example-based tests for each rule in product plan §4.
- **Integration tests** in the Workers runtime (`@cloudflare/vitest-plugin`) with a real local D1 and migrations applied:
  - API routes through the typed client;
  - the permission matrix (§5);
  - sync scenarios with the Fake provider;
  - Plaid's Sandbox scenarios against the real Sandbox, run by hand before a release that touches Plaid code, with `npm run plaid:sandbox` (keys from `.dev.vars`; skipped by `npm test`);
  - webhook verification with a test key;
  - the YNAB import with a made-up fixture plan;
  - undo.
- **Component tests (Vitest)** in real Chrome, `*.browser.test.tsx`: focus, keys, the pointer and layout, in one control or a whole screen. For a screen, `client/test/screen.tsx` has the test play the API, with answers typed from the Worker's routes. [development.md](development.md) says which kind of test to add.
- **End-to-end (Playwright)**, `npm run test:e2e` (`e2e/`): the daily approving flow on desktop and, with touches, on a phone; assigning; settling up, seen from both plans; every screen fitting a phone's width; and the app saying why it can't open without Access. Those run on Vite's dev server. `e2e/built.spec.ts` runs the app as it's built to deploy: every screen opens under the Content Security Policy with nothing missing, and the app opens offline. `e2e/server.ts` serves the app on ports 5181, 5182 and 5185 from empty databases in `.cloudflare/e2e/`, so the everyday dev data isn't touched. `e2e/servers.ts` starts all three together. CI runs half the tests on each of two machines, two at a time. `e2e/run.ts` lets one run go at a time on a computer, since they share those ports. A control without an accessible name fails the test that shows it. The Access test runs the Worker in a mode that takes production's sign-in path (`.dev.vars.access`). The built app lets the tests sign in, so it's built from a copy of the project in the system's temporary folder, never in `.cloudflare/output`, which deploys publish from. Each test makes its own plan. They ask for reduced motion, which makes them faster, so they don't cover the animations.
- **The import check (§10.5) against real plans** in `private/`, run locally with `npm run ynab:check`, is the most important correctness test for the engine.

## 18. Build, deploy and CI
- **Build:** `vite build` produces the static assets and the Worker in `.cloudflare/output/`. `cf deploy` publishes both.
- **Configuration per deployment:** `npm run deploy` (`scripts/deploy.ts`) finds the D1 database the Worker uses (§16), creates one named `allot` the first time, and gives its ID to the build as `ALLOT_D1_DATABASE_ID`. The first time it also asks for the address (`ALLOT_ADDRESS`, for the build only), and finds the Access application on it or offers to create one. The address is on a domain in the account, which later deploys leave alone, or the free workers.dev one, which each deploy has to turn on again. Only a Worker that exists says what its free address is, so on a new account the script first deploys without an address, sets up Access, then deploys again with it. The Access settings are Worker secrets. Nothing specific to one deployment is committed.
- **What's in the folder:** before anything else, `npm run deploy` checks it (`scripts/source.ts`). It stops if the installed packages differ from `package-lock.json`, as after a `git pull` without `npm install`, and asks first if there are uncommitted changes, apart from docs. A downloaded ZIP has no history, so only its packages are checked. It doesn't look at CI: someone who only deploys Allot couldn't do anything about a failure. `ALLOT_` variables and `NODE_ENV` from the terminal don't reach the build.
- **Migrations:** `npm run deploy` applies them (`cf d1 migrations apply`) after building and before deploying. Migrations must work alongside the previous Worker version for the seconds in between (add columns first, remove them later).
- **CI (GitHub Actions)** on every push to `main` and every pull request, unless only docs changed: typecheck, lint, tests, build, a **Worker size check** (fail above 2.5 MB compressed, leaving margin under 3 MB) and the end-to-end tests. It doesn't deploy.
- **Observability:** Workers Logs and traces on, with query strings redacted.
- **Secrets** (`npm run deploy` sets the ones that are missing, and replaces one only when asked for: §16): `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `TOKEN_ENC_KEY`, `PLAID_CLIENT_ID`, `PLAID_SECRET`, `BACKUP_PUBLIC_KEY` (§16). A Plaid key set to `none` turns Plaid off. `PLAID_ENV` isn't a secret: the config sets it from the build (Sandbox in development and tests, Production when deployed). [setup.md](setup.md) has the steps.
- **Background work deployed with the Worker:** the `SyncConnection` Workflow, declared in the config's `exports` as `allot-sync-connection` (retention 1 day after success, 3 after failure, the most the free plan allows), and a cron trigger (`0 12 * * *`) handled by `scheduled()` in `worker/index.ts`, which also handles the weekly backup's (§16). Both are created or updated by `cf deploy`; nothing is set up by hand. Renaming the Workflow orphans its instances. Locally, Vite's Cloudflare plugin runs Workflows (a dev server must be restarted after `cloudflare.config.ts` changes); it has no route to trigger the cron, so `runDailySync` is covered by tests.
- **Cloudflare Access and webhooks:** everything sits behind Access except `/api/webhooks/plaid`, which needs an Access Bypass policy on that path alone once Plaid is on; the Worker verifies Plaid's signature there (§9.4).

## 19. Free-tier budget

| Limit (free) | Expected use | Risk |
|---|---|---|
| 100k requests/day | Hundreds (static files don't count) | None |
| 10 ms CPU per request | API handlers do SQL and small JSON. Heavy work is batched (import), stepped (sync) or in the browser (parsing, charts). | **Medium.** Enforced inconsistently (§21). Allot is designed for it (§19.1, T10). |
| 3 MB Worker (compressed) | About 0.3 MB | Low. CI checks it. |
| D1 5M rows read/day | Monthly totals keep page loads to hundreds of rows. | Low |
| D1 100k rows written/day | Daily use: hundreds. The YNAB import: far more. | Import only. It stops itself at 85,000 a day and carries on the next (§10.4). |
| D1 reads for backups | A few hundred thousand rows a week at most | Low |
| D1 500 MB per database | Tens of MB | None |
| Workflows (free) | A few sync runs a day, one backup a week | **Medium.** Steps can be stopped for CPU; they're small, idempotent and retried (§19.1). |
| R2 10 GB | Compressed dumps of tens of MB | None |

### 19.1 Working within the 10 ms CPU limit (T10)
Cloudflare enforces the free plan's CPU limit inconsistently: some work is stopped at 50 ms, other work is allowed far longer (§21). So Allot makes a stop harmless rather than rare.

- **Small units of work.** Workflow steps and API requests do a small, bounded amount of work: Plaid pages of 100 transactions, backup pages of at most 250 rows, import batches of a few hundred rows. Sizes are tuned from the CPU time that Workers Observability logs for every invocation.
- **Every unit is safe to repeat.** A D1 batch is atomic, so a stopped request leaves nothing half-written. Writes use dedup keys or upserts (bank rows by `external_id`, imported rows by an ID made from YNAB's, backup pages by R2 key), and mutations from the app carry an `Idempotency-Key` (§8).
- **Background work retries on its own.** Workflow steps retry with exponential backoff (up to 10 attempts, starting at 10 seconds). Only a run that still fails is shown: the connection's status becomes `error` with **Sync now**, or the backup banner appears with **Back up now**.
- **Work someone is waiting for asks them to retry.** When Cloudflare stops a request, the app gets Cloudflare's error page instead of JSON. The client reports this as `server_stopped`: "Allot's server stopped before it finished. Try again." Reads retry automatically (up to twice); a change the user made shows the message with **Try again**, which repeats the request with the same idempotency key.
- **Long jobs are many small requests.** The YNAB and file imports are driven by the browser in batches and record their progress, so a stop costs one batch: the import tries again, then shows **Carry on importing** and picks up from the last batch saved.
- **When to pay instead:** if Observability shows steps that regularly need more than two attempts, or users see `server_stopped` more than occasionally, move to Workers Paid (US$5 a month, 30 seconds of CPU per step).

## 20. Not built yet
What other sections or the product plan describe, but Allot doesn't have:

- **A nightly check of the stored totals** (§6.2). It would compare each plan's totals with a rebuild, fix any difference and log it, within the 10 ms of CPU time. It would read about 50,000 rows a plan.
- **A "Rebuild totals" button** in Settings. For now it's an API request from the browser console (§6.2).
- **Exporting everything at once** (product plan §5.8). Reports can be exported as CSV.
- **Settled costs in the month they were spent,** in reports. A settlement's lines count in the month of the settling, so settling last month's rent takes it off this month's spending, which can even go below zero. That also throws off comparisons between months, so it's worth doing before any report that adds more of them. What was planned:
  - Reports leave out a settlement's lines and split it over its items' purchase months, by category, adding up to the settlement to the cent (`domain/settlement.ts`). Working from the items also covers costs that cancelled out and left no line. A category's transactions show the split amounts too, so they add up to its total.
  - It's always on, with no switch. The Plan screen, balances and "Spent by month" in a category's details stay by the date the money moved. An account filter goes by the account the settlement is in.
  - A settlement line since moved to another category stays in its settlement's month, and so do settlements imported from YNAB, which came without their items.
  - "My share only" would also add this plan's share of what the other one paid and isn't settled yet, which it leaves out now, so settling barely changes it.
  - It needs no migration and writes nothing. It would read an estimated one or two more rows for each settled item, whatever the dates, as shared items have no index by date.
- **The browser extension** (§9.6), and **SimpleFIN** as a second pull provider (product plan §7.3).
- **Currency details** for plans outside Canada (§6.5).

## 21. What was measured, and what isn't known

**CPU time on Cloudflare's free plan,** from a throwaway Worker with step retries off, read from Workers Observability:
- **Enforcement is inconsistent.** Cloudflare stopped some Workflow steps with "exceeded CPU" at 50 ms, but let other single steps finish at 81 to 849 ms. The same kind of work passed at 3,000 rows and failed at 2,000. The documented 10 ms is the only number to plan around.
- **Real work costs more than in Node.** One backup page (read from D1, JSON Lines, gzip, age) used 25–64 ms for 500–3,000 rows, including the isolate's start-up. Node took about 2 ms for the same compression and encryption. Since then D1 writes the JSON and pages are at most 250 rows (§16), which hasn't been measured there.
- **Requests** went over 10 ms without being stopped: storing 500 transactions used 8–28 ms.
- **Not known:** whether the limit counts for each Workflow step or for the whole instance.

**Rows written.** D1 counts a row for the table, for its primary key and for each index. That makes a transaction 5, or 6 until it's reconciled, and a line 5 (§10.4). Sending a row again with `INSERT OR IGNORE` costs nothing.

**Plaid in Canada,** from its institution list for `CA`. Check your own banks with the Production keys before linking.
- **Not every bank can sync.** Plaid lists some institutions only for their cards, not chequing or savings. Those accounts are entered by hand or imported from files (product plan D32).
- **OAuth banks** need the Production redirect URI on Plaid's allowed list and any OAuth institution registration Plaid asks for in the Dashboard. Update mode also renews OAuth consent; Plaid sends `PENDING_DISCONNECT` 7 days before consent expires (handled as the status `pending_disconnect`).
- **Banks that sign in with a password** through Link are the most likely to need signing in again (`ITEM_LOGIN_REQUIRED`).
- **Not known until a real login:** which investment accounts come through with only the Transactions product, and whether their balances arrive in `/accounts/get`.

## 22. Decisions log

| # | Question | Decision |
|---|---|---|
| T1 | What to build first | The YNAB import before bank sync, so the import check could test the budget engine against real plans early. |
| T2 | Backups | A Workflow in the Worker writes encrypted (age) backups to R2, with no GitHub involvement. Weekly, kept for a year: Time Travel covers the days between (§16). |
| T3 | Removing a bank | Two choices: **Pause syncing** (keeps the Plaid link, can resume) or **Remove the link at Plaid** (`/item/remove`, permanent). Transactions stay either way (§9.4). |
| T4 | Overspending attribution | All overspending is cash overspending: cards work like chequing, with no payment categories (§6.1, §6.3). |
| T5 | A public repo | Nothing in the repo is specific to one household (§24). |
| T6 | Backup to Plaid | A browser extension that captures the bank site's own data, as a push provider. Built only when a bank needs it (§9.1, §9.6). |
| T7 | Access | No per-plan permissions: every household member can open and edit every plan, through a plan switcher, with their own plan as the default. Plans aren't tied to logins, so plans for other people need no changes. Sharing is between two plans (§5, §11). |
| T8 | Money storage | Integer cents in `INTEGER` columns and a branded `Cents` type, with all arithmetic in `domain/money.ts` (§6.5). |
| T9 | Design and copy | Allot's own components on headless primitives (React Aria), design tokens, and a copy lint in CI (§14). |
| T10 | Workers plan | Allot is built for the free plan. CPU stops are made harmless: small units of work, idempotent writes, automatic retries for background work, and an error with **Try again** where someone is waiting (§19.1). |
| T11 | Currencies and regions | One currency per plan, in its ISO 4217 minor unit, fixed once the plan holds money; the household's bank country and time zone are settings. No conversion (§6.5, product plan D33). |

## 23. What came from Evenly
Evenly is an earlier app by Allot's author that splits shared expenses between two YNAB budgets. Allot started with parts of it, adapted:

- **Settlement math and its tests** (`domain/settlement.ts`, `money.ts`), converted to cents.
- **Token encryption** (`worker/crypto.ts`).
- **Cloudflare Access verification and the dev picker** (`worker/identity.ts`).
- **Category name matching** for mapping suggestions (`domain/categoryMatch.ts`).
- **Patterns:** an activity log with before-images, a permission test for every route, and redacted query strings.

## 24. What stays out of the repo
Everything specific to one household or one deployment:

- **Secrets** are Worker secrets, or in `.dev.vars` (git-ignored). `.dev.vars.example` lists names only. Development and test keys are made when they're needed. `gitleaks git` should find nothing.
- **Real data** stays in `private/` (git-ignored). Fixtures and development data are made up, with invented names, account numbers and amounts.
- **Emails, names and addresses** come from the deploy's answers or the database, never from code. `cloudflare.config.ts` takes the database ID and the address from the environment.
- **The model stays general** where that costs nothing: any number of plans, one currency per plan (§6.5), the household's bank country and time zone as settings, and the provider interface rather than Plaid everywhere. Still Canadian: the English locale and its formats, the payee name cleaning (`domain/bankNames.ts` knows Canadian banks' text) and the Fake bank's data.
