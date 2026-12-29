# Allot

A budgeting app: a React front end and a Hono API on a Cloudflare Worker, with D1. Code both sides need is in `src/domain`.

## Read first

- `docs/development.md` before changing code: the layout, conventions, checks, which test to add, and database changes.
- The parts of `docs/technical-design.md` and `docs/product-plan.md` about what you're changing. Both are long, so search them rather than reading them whole.
- Product plan §3.2 before writing anything people read.

## Commands

| | |
| --- | --- |
| `npm run dev` | The app on http://localhost:5173 |
| `npm run dev:sample` | The app with made-up budgets, on http://localhost:5190, from an empty database. Needs no secrets. |
| `npx vitest run --project unit <path>` | Some of the tests. The projects are `unit`, `browser` and `worker`. |
| `npm run test:e2e -- <spec>` | Some of the end-to-end tests. Playwright doesn't run on its own. |

Before committing: `npm run format`, `npm run lint`, `npm run typecheck`, `npm test`, and only the end-to-end specs for the screens the change affects. CI runs them all.

## Rules

- **This repository is public.** Real financial data stays in `private/`, which git ignores. Never put amounts, payees, account names or people from it in code, tests, docs or commit messages.
- **Cloudflare's tool is `cf`,** configured in `cloudflare.config.ts`. Don't add Wrangler or its commands.
- **`cf d1 query --local` doesn't work.** Change local data through the development routes in `src/worker/routes/dev.ts`.
- **Commit messages** are one plain sentence saying what's true now, like the ones in `git log`, with no attribution lines.
- **A migration reaches production before the new Worker,** so it has to work with the previous version too.
- **Add a unit test unless it can't catch the problem.** End-to-end tests are the last resort.
- **Dependencies are pinned to exact versions.** Dependabot updates them.
