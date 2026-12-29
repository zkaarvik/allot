# Allot

**A budgeting app for a household, where every dollar gets a job.**

You divide the money you have between categories like rent, groceries and vacation. As you spend, Allot shows what's left in each one, and whatever you don't spend carries into next month. This is often called zero-based or envelope budgeting.

You run your own private copy of Allot, on your own [Cloudflare](https://www.cloudflare.com) account. Cloudflare's free plan is enough for most households. Only the people you choose can open it: see [how your budget is protected](#how-your-budget-is-protected).

![Allot's plan for a month: categories in groups, each with the amount assigned, spent and still available, beside a list of accounts](docs/images/plan.png)

_This budget is made up._

## What it does

- **Plan each month.** Assign money to categories, set targets, and move money when you overspend.
- **Bring in transactions.** Sync with your bank, import files from it, or enter transactions by hand.
- **Track every account.** Bank accounts, credit cards and transfers, with search, split transactions, scheduled transactions and reconciling.
- **Share expenses.** Each person can have their own plan. Mark what's shared, and Allot works out who owes whom.
- **See where the money goes.** Reports on spending, income and net worth, which you can export as CSV.
- **Undo mistakes.** A list shows who changed what.
- **Use it on your phone.** Install it from the browser. Without a connection, you can look but not make changes.
- **Move from YNAB.** Bring your full history with you.
- **Keep backups.** Encrypted, made every week and kept for a year in your own Cloudflare account.

## Try it on your computer

This runs Allot with made-up budgets. You don't need a Cloudflare account or a bank.

1. On a Mac or Linux computer, install [Node](https://nodejs.org), version 24.2 or later. On Windows, first [install WSL](https://learn.microsoft.com/windows/wsl/install), then install Node inside it.
2. Open a terminal and get the code:
   ```bash
   git clone https://github.com/zkaarvik/allot.git
   ```
   ```bash
   cd allot
   ```
   If you don't use git, choose **Code → Download ZIP** on GitHub instead, unzip it, and open a terminal in its folder.
3. Install the packages, then start Allot:
   ```bash
   npm install
   ```
   ```bash
   npm run dev:fresh
   ```
4. Open <http://localhost:5183>, select **Add test users**, then choose Sam or Riley.

Press Ctrl-C in the terminal to stop it. It starts empty every time, so don't keep a real budget in it.

## How your budget is protected

Setting up Allot puts everything in your own Cloudflare account, behind [Cloudflare Access](https://www.cloudflare.com/sase/products/access/), Cloudflare's sign-in service:

```mermaid
flowchart LR
    people(["Anyone who opens<br/>Allot's address"])
    plaid["Plaid<br/>(optional)"]

    subgraph account["Your own Cloudflare account"]
        access["<b>Cloudflare Access</b><br/>Sign-in page: lets in only<br/>the emails you choose"]
        allot["<b>Allot</b><br/>Checks every<br/>sign-in again"]
        database[("<b>Database</b><br/>Your budget")]
        backups[("<b>Backups</b><br/>Encrypted<br/>(optional)")]
    end

    people --> access --> allot
    allot <--> database
    allot --> backups
    plaid <-->|Bank transactions| allot
```

- **Only the emails you choose get in.** Anyone who opens Allot's address gets Cloudflare Access's sign-in page, and Allot checks each sign-in again.
- **Backups are encrypted** with a key that only you keep.
- **Bank syncing is off until you set it up.** It uses [Plaid](https://plaid.com), so your bank data passes through Plaid, but Allot never sees your bank password.
- **Nothing is sent to Allot's developers.** There are no analytics or ads.

Whoever gets into your Cloudflare account can read the budget, so protect that account well. The setup guide has [the details, and what's left to you](docs/setup.md#how-your-budget-is-protected).

## Set up your own

Setting up means typing a few commands and answering some questions, but no programming. You need:

- a free Cloudflare account. Cloudflare asks for payment details to turn on sign-in and backups, though Allot is designed to stay within the free amounts
- a Mac or Linux computer with [Node](https://nodejs.org) 24.2 or later (on Windows, use [WSL](https://learn.microsoft.com/windows/wsl/install) and install Node inside it)
- the email address of each person who should have access

**[Follow the setup guide →](docs/setup.md)**

## Guides

| Guide | What's in it |
| --- | --- |
| [Setting up Allot](docs/setup.md) | Installing, choosing who can open it, updating, fixing problems, removing it |
| [Bank transactions](docs/banks.md) | Importing files, and syncing with your bank automatically |
| [Importing from YNAB](docs/importing-from-ynab.md) | Bringing in your history, and using both for a while |
| [Backups and restoring](docs/backups.md) | Undoing a big mistake, or getting everything back |
| [Developing Allot](docs/development.md) | Running, testing and changing the code |

## Good to know

- **Everyone you let in sees everything.** Each person can have their own plan, but anyone in the household can open and change all of them. Allow only people you trust with that.
- **Allot is new.** Syncing with real banks and loading a backup back onto Cloudflare have been tested, but not yet used for real.
- **Each plan has one currency.** Allot doesn't convert between currencies.
- **You can't export everything at once yet.** Reports can be exported as CSV.

## Questions, bugs and changes

Bug reports and ideas are welcome as [issues](https://github.com/zkaarvik/allot/issues). Please open one before you write a pull request, so you don't spend time on something that won't be added. Leave out your real transactions and keys. Report security problems [privately](SECURITY.md) instead.

## Built with

TypeScript, React and Hono, on Cloudflare Workers with a D1 database. [Developing Allot](docs/development.md#how-allot-is-built) has the details.

## Licence

Allot is free to use, change and share under the [MIT licence](LICENSE). It comes without a warranty.
