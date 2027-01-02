# Developing Allot

[← Back to the README](../README.md)

For anyone changing Allot's code. For how it works inside, read the [technical design](technical-design.md); for what it does and why, the [product plan](product-plan.md).

## Local development

You need:

- **Node 24.2** or later
- **Google Chrome**, for the browser and end-to-end tests
- **A Plaid account**, only to work on Plaid (its Sandbox is enough)
- **`cloudflared`**, only to receive Plaid webhooks locally

No Cloudflare account is needed.

```bash
npm install
cp .dev.vars.example .dev.vars
openssl rand -base64 32          # paste the result after TOKEN_ENC_KEY= in .dev.vars
npm run db:migrate:local         # creates or updates the local database
npm run dev                      # http://localhost:5173
```

There's no Cloudflare Access locally, so the app opens a dev picker instead. Select **Add test users** the first time, then choose Sam or Riley. Their plans are made up.

### Local settings

`.dev.vars` is ignored by git. Never put production values in it.

| Name | Local value |
| --- | --- |
| `TOKEN_ENC_KEY` | 32 random bytes in base64. Encrypts stored bank logins, and is needed to link any bank, including the Fake bank. |
| `PLAID_CLIENT_ID`, `PLAID_SECRET` | Empty, or Plaid **Sandbox** keys. |
| `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` | Empty. |

### Trying setup

- **As a new install:** `npm run dev:fresh` serves Allot on http://localhost:5183 with an empty database, emptied again at each start. It leaves your everyday local data alone.
- **As someone joining:** in the dev picker, enter an email that's new to Allot under **Or arrive with another email**.

### Trying a change

- **With made-up budgets, from nothing:** `npm run dev:sample` serves the folder it's run in on http://localhost:5190. It needs no `.dev.vars`, and starts from a new database each time.
- **A pull request:** `npm run review 42` does the same for pull request 42, in a folder of its own beside yours. Run it again for the latest commits. It removes the folders of pull requests that are finished, and doesn't run ones from forks. It needs the [GitHub CLI](https://cli.github.com).
- **A picture of a screen:** with `npm run dev:sample` running, `npm run screenshot -- "/plans/:sam" plan.png --phone`. The other options are at the top of `scripts/screenshot.ts`.

### Local data

- **Where it lives:** `.cloudflare/state`, ignored by git. To use another folder, such as a copy for an experiment, set `ALLOT_STATE` to its path when starting the dev server.
- **Starting the made-up budgets again:** run `await fetch("/api/dev/reset-budgets", { method: "POST" })` in the browser console on the dev server. This clears the test users' budgets first, and everything they share.
- **Backups:** the dev server encrypts them to a key pair of its own, in `.cloudflare/dev-backup-key.txt`. It makes the pair the first time it starts. Without that file, the backups it made can't be opened.
- **Real data:** keep bank files and YNAB exports in `private/`, and never commit them.

### Banks in development

The **Fake bank** is always available and needs no account. Choose **Link a bank** beside the accounts, as for any other bank.

To use **Plaid's Sandbox**, put your Sandbox keys in `.dev.vars` and restart the dev server. For banks that sign in on their own site, add `http://localhost:5173/plaid/oauth` to the allowed redirect URIs in the Plaid Dashboard.

**To receive Plaid's webhooks,** which can't reach localhost:

1. With the dev server running, run `npm run plaid:tunnel` in another terminal. It prints a public `https://….trycloudflare.com` address that passes on only Plaid's webhooks.
2. Link a Sandbox bank with that address. In the browser console on the dev server, run this with your plan's ID, which is in the page's address after `/plans/`:
   ```js
   await fetch("/api/dev/plaid/link", {
     method: "POST",
     headers: { "Content-Type": "application/json" },
     body: JSON.stringify({ planId: "<plan id>", webhookBase: "<the tunnel's address>" }),
   }).then((r) => r.json())
   ```
3. Watch the tunnel's terminal, which prints each webhook as it arrives. They're also kept in the `webhook_events` table.
4. Press Ctrl-C to close the tunnel. Banks linked through it get no more webhooks, because the address is new each time.

### If something goes wrong

- **The page stays blank after installing packages:** restart `npm run dev`. A running server keeps serving the old bundles.
- **A change to `cloudflare.config.ts` or `.dev.vars` has no effect:** restart `npm run dev`.

## How Allot is built

| Part | Built with |
| --- | --- |
| Front end | React, Vite, TanStack Router and Query, Tailwind, React Aria, Recharts |
| API | Hono on a Cloudflare Worker, zod |
| Database | Cloudflare D1 (SQLite) through Drizzle |
| Background work | Cloudflare Workflows for bank syncs and backups, started by a daily and a weekly cron |
| Backups | Cloudflare R2, encrypted with age |
| Sign-in | Cloudflare Access, checked again by the Worker |
| Tests | Vitest (Node, workerd and Chrome) and Playwright |

Cloudflare's `cf` CLI, Vite plugin and Vitest plugin all read [`cloudflare.config.ts`](../cloudflare.config.ts). The project doesn't use Wrangler.

```
src/client/    the React app; file routes are in routes/
src/worker/    the API: routes/, services/, queries/, bank providers/, workflows/
src/domain/    pure TypeScript shared by both: money, the budget engine, settling up, YNAB mapping
src/db/        the Drizzle schema
migrations/    SQL migrations
e2e/           Playwright tests
scripts/       command-line tools
private/       real financial data, ignored by git
```

## Code conventions

What lint and the type-check can't see. Lint covers the rest, including promises nobody waits for: `await` one, catch it, or mark it with `void`.

- **Where shared code goes:** a component or style that more than one screen uses goes in `src/client/ui`, which never imports from a screen's folder. Client helpers go in `src/client/lib`, and what the app and the Worker both need goes in `src/domain`.
- **Before writing a small helper, look for it:** `errorMessage` (`client/lib`) for what to show when something fails, `plural` (`domain/words.ts`) for "3 items", `negate` (`domain/money.ts`) for an amount with its sign changed, `among` and `chunks` (`worker/chunks.ts`) for lists in a query.
- **Field styles** are in `client/ui/fieldStyles.ts`, and a form's problem shows in `<Problem>`. `useProblem` (`client/lib`) keeps it, so that a message about a field goes once the field is fixed.
- **Routes** check the input and call a read in `queries/` or an operation in `services/`, without using the database themselves. `me.ts`, the plan check in `shared.ts` and the development routes are the exceptions.
- **A refusal** is thrown from a service with `notFound`, `invalid` or `conflict`, and becomes the API's standard error.
- **API tests** call the routes through the typed `api` and `planApi` in `src/worker/test/api.ts`: `parseResponse` for a request that should work, and the status and `json()` of one that should be refused. The end-to-end tests have the same two on their `allot` fixture.
- **Exports are named,** except where a tool needs a default.
- **Comments** say why, or what a name can't. One on a declaration is `/** … */`.
- **Spelling:** text people read is Canadian with -ize. Names in the code and database keep the spelling they have, such as `uncategorised`.

## Keeping it fast

The local database hides slowness: its answers take almost no time, and the made-up budgets are small. So check what the code does, not how it feels.

- **Trips to the database** take about 45 ms each in production. Send reads that don't need each other's answers in one batch, and never query in a loop.
- **Read only what's needed,** not a plan's whole history. A request's own work has to fit in 10 ms of CPU time.
- **After a change, read again only what it affects.** On screens with many rows, don't draw them all again.
- **When a change adds a trip or reads more rows,** count them in a test, with `tripsCounted` (`worker/test/tripsCounted.ts`) or `readsNoted` (`worker/test/rowsRead.ts`). Give the numbers before and after in the commit message or pull request.

Don't add caching or complexity for a gain nobody would notice. The [technical design](technical-design.md) has the details: §6.4 on trips and D1's limits, and §19.1 on CPU time.

## Tests and checks

| Command | What it does |
| --- | --- |
| `npm run lint` | Generates the Worker's types, which some rules need, then lints everything with oxlint (about 2 seconds). The rules are in `.oxlintrc.json`. |
| `npm run format:check` | Checks that the code is laid out the way oxfmt does it, 120 characters wide. `npm run format` fixes what isn't. |
| `npm run typecheck` | Generates the Worker's types from `cloudflare.config.ts`, then type-checks everything. |
| `npm test` | Runs the unit tests in Node, the component tests in Chrome, and the API tests in workerd with a local D1. |
| `npm run build` | Builds the front end and the Worker into `.cloudflare/output`. |
| `npm run check:size` | Checks the built Worker against the free plan's size limit. Run it after a build. |
| `npm run test:e2e` | Runs the end-to-end tests in Chrome, on new local databases of their own. Add file names to run only those: `npm run test:e2e -- register.spec.ts`. One run at a time: a second waits for the first. |
| `npm run ynab:check` | Imports and updates the real YNAB plans saved in `private/`, in a throwaway local database, and checks every figure against YNAB's. |
| `npm run plaid:sandbox` | Runs the Plaid scenarios against Plaid's real Sandbox, with the keys in `.dev.vars` (about three minutes). |
| `npm run backup:restore` | Lists the backups in R2, or restores one into a new local database: `-- <backup> --key <private key file>`. Add `--local` for backups made by the dev server, with **Back up now** in Settings. |
| `npm run backup:upload` | Loads a restored backup into a new database on Cloudflare, over several days on the free plan: `-- <backup>`. See [Restoring](backups.md#restoring). |

[CI](../.github/workflows/ci.yml) runs the first seven on every pull request, and on every push to `main` unless only docs changed. The end-to-end tests run beside the other checks. On a pull request, a newer push cancels a run that's still going; on `main`, every push is checked to the end. When an end-to-end test fails, even if it passes on its second try, its trace is kept for a week under **Artifacts** on the run's page: open it with `npx playwright show-trace <file>`. CI doesn't deploy.

A hook can check the formatting and lint before each commit, in about 2 seconds: run `git config core.hooksPath .githooks` once. `git commit --no-verify` skips it.

To have `git blame` look past the commits that only laid the code out again, run `git config blame.ignoreRevsFile .git-blame-ignore-revs` once.

### When to run what

- **While working:** the tests for what you're changing, such as `npx vitest run --project unit src/client/settle` or `npm run test:e2e -- settling.spec.ts`.
- **Before committing:** `npm run format`, `npm run lint`, `npm run typecheck`, `npm test`, and the end-to-end specs for the screens the change affects. Add `npm run build` and `npm run check:size` when dependencies, the build's settings or the Worker's imports change.
- **When the YNAB import, following YNAB or the budget engine changes:** `npm run ynab:check` too, if you have plans in `private/`. `npm test` and CI don't run it.
- **All the end-to-end tests:** only when a change can reach most screens, such as the shared controls in `src/client/ui`, routing, data loading, the test fixtures or a dependency update. CI runs them all.

### Which test to add

Add a unit test unless it can't catch the problem. Go down this list only as far as needed:

1. **Unit test, in Node:** rules, amounts, dates, what a form sends, and what's read again after a change. If the logic is inside a component, move it into a function and test that.
2. **API test, in workerd:** what's saved, refused or undone, and who may do it.
3. **Component test, in Chrome:** focus, keys, the pointer and layout, in one control or one screen. `src/client/test/screen.tsx` shows a whole screen with the API's answers played by the test, including slow ones and refusals, as in `PlanScreen.browser.test.tsx`. Type the answers from the Worker's routes, so one that changes fails the typecheck.
4. **End-to-end test:** only when both of these are true:
   - The problem only shows with the real app and Worker together.
   - It would lose or misstate money, block something done every day, or bring back a bug that really happened.

An end-to-end test follows one everyday task from start to finish. Before adding one, look for a test that already does that task, and add a step to it. Say in the commit message or pull request why a test further up the list can't catch the problem.

Test variations further up the list too: another kind of account, another report, a refusal, or the same thing by keyboard. Wording and decoration don't need a test.

## Database changes

1. Change [`src/db/schema.ts`](../src/db/schema.ts).
2. Run `npm run db:generate` to write the migration. Rename the file, and its tag in `migrations/meta/_journal.json`, to something readable.
3. Run `npm run db:migrate:local`.

A migration reaches production before the new Worker does, so it has to work with the previous version too: add columns first and remove them in a later release.

- **Renamed columns:** `db:generate` asks about them, so run it in a terminal. If you write the SQL by hand instead, run `db:generate` again afterwards and check that it finds no changes.
- **Rebuilding a table that other rows point at,** such as `categories`, fails when the migration commits, even with `defer_foreign_keys`. In the migration, first move the rows that point at it into plain copies without foreign keys, then put them back after the rebuild.
- **Try a risky migration on a copy first.** Stop the dev server, copy the local database out of `.cloudflare/state/v3/d1/`, and run the SQL on the copy with `sqlite3`.
- **Changing how totals are worked out** (in a migration or the budget engine) leaves the stored totals out of date. `npm run deploy` doesn't work them out again, so say in the pull request which plans are affected. After deploying, run this once for each of them, in the browser console on Allot:
  ```js
  await fetch("/api/plans/<plan id>/totals/rebuild", { method: "POST" }).then((r) => r.json())
  ```
  It answers with `rowsChanged`, which is 0 the second time. A long history can take more than the 10 ms of CPU time Cloudflare's free plan allows. Then it fails and changes nothing.
- **Fixing local data:** `cf d1 query --local` doesn't work, so use a development route (`src/worker/routes/dev.ts`).
