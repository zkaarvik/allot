# Allot — Product Plan

Allot is a zero-based budgeting app for a household, usually two people. Each person runs their own plan: they budget only money they actually have, give every dollar a job, and let unspent money roll forward. Transactions arrive from their banks automatically. Shared expenses are marked as shared and settled between two plans inside the app.

This doc covers **what** Allot does and **why**. The [technical design](technical-design.md) covers how. Comments in the code cite both, so section numbers stay the same. A few things described here aren't built yet, and say so.

---

## 1. Context and constraints

| | Decision |
|---|---|
| Users | A household, usually two people. Not a commercial product. |
| Plans | **One plan per person**, two to start. Anyone in the household can open and edit any plan through a plan switcher; your own plan opens by default. More plans can be added later, such as one for a relative. |
| Access | Behind Cloudflare Access. Identity comes from Cloudflare, so there's no sign-up or login in the app. |
| Region | **Built in Canada, usable elsewhere.** Each plan has one currency, chosen when it's made; the household chooses the country its banks are in and its time zone (D33). Allot never converts between currencies (§11). |
| Bank sync | **Core.** Allot is built around it. Accounts at banks Plaid doesn't cover are entered by hand or imported from files (D32). |
| Joint accounts | A joint account goes in one person's plan. A better way to show a joint account (such as a mortgage) in both plans is a future feature (§11). |
| Shared expenses | Built in (see §6). |
| Mobile | Installable web app (PWA). Important, but it doesn't need everything desktop has (§9). |
| History | The whole history can come from YNAB at setup (see §5.9). |
| Notifications | None. In-app banners only. |
| Cost | Plaid's free Trial plan (see §7). |

## 2. Product principles

1. **Real money only.** You can't budget income you haven't received yet.
2. **One number at the top.** On the plan, "Waiting for a job" is always the most visible thing. The goal is $0.
3. **The bank does the typing.** The daily job is to *review and categorize* transactions, not enter them.
4. **Fast review on a phone.** Clearing the day's new transactions takes under a minute.
5. **Plain words.** No finance jargon and no guilt-based messaging.
6. **Your data stays yours.** It's in your own Cloudflare account, and bank sync is replaceable (§7.1).
7. **History is sacred.** Years of imported history must come across exactly, and nothing should quietly change it later. The exception is the bank, whose own corrections are followed (§10.4).

## 3. Brand

**Name: Allot.** "To allot" means to hand out shares, which is exactly what the app does.

**Logo concept:** a lowercase "a" drawn as a coin dropping into a slot. Solid and rounded, still readable at favicon size. Marigold on ink for the app icon.

**Colours**

The palette is **Sage**, chosen from four options (D29). Each colour has a dark-mode pair. Surfaces and lines are cool neutrals, not tinted green, so the green, marigold and brick that carry meaning stand out.

| Role | Name | Light | Dark |
|---|---|---|---|
| Text, primary buttons | Ink | `#1F2A2E` | `#E8ECEC` |
| Secondary text | Slate | `#4E595D` | `#A5AFB2` |
| Background | Mist | `#EFF1F1` | `#13181B` |
| Panels | Chalk | `#F9FAFA` | `#1C2326` |
| Brand accent, "Waiting for a job", a category running low | Marigold | `#E8A33D` | `#E8A33D` |
| Empty slot | Well | `#E0E5E5` | `#0D1214` |
| Money left in a category, however full (on a phone) | Sage | `#B0D2C0` | `#2F5545` |
| The same on a wider screen, and what's done, such as a finished step | Deep sage | `#7CB497` | `#2C6D50` |
| Overspent | Brick | `#B9443A` | `#B0443B` |
| "Shared" marker | Wheat | `#D9C27A` | `#C9B26A` |
| Transactions to approve | Marigold tint | `#FCF3E2` | `#2A251C` |

**Typefaces:** Gabarito for headings and large amounts, Figtree for everything else, both with tabular figures for money. Chosen from four pairings (D29).

**Voice:** calm, a little dry, encouraging and never preachy. Examples (following the writing rules in §3.2):

- Everything assigned: *"Every dollar has a job."*
- Nothing in the plan yet: *"No money yet."*
- Money to assign: *"$412.00 is waiting for a job."*
- Overspent: *"Groceries is $38.00 over. Cover the $38.00 from another category?"*
- New from the bank: *"6 new transactions from RBC to review."*
- Bank needs attention: *"Scotiabank needs you to sign in again before Allot can sync your accounts."*
- Settle up: *"You're owed $123.45 for shared spending since Nov 15."*

**Glossary** (used everywhere in the app):

| Term | Meaning |
|---|---|
| Waiting for a job | Money in budget accounts (cards count as negative) that isn't assigned to a category yet. It can go below $0 if you assign ahead |
| Assigned | Money put in a category this month |
| Spent | Transactions in that category this month |
| Available | Money left in the category; it carries into next month |
| Cover | Move money from one category to another to fix overspending |
| Rollover | Available money carrying from one month to the next |
| To approve | New transactions from the bank or an import that are waiting for approval. They're pinned to the top of their account. |
| All accounts | Every account's transactions in one list, including everything to approve |
| Connection | A link to one bank login, which can include several accounts |
| Shared | A transaction (or part of one) that is split with another plan, normally your partner's |
| Tab | A group of shared transactions that are settled together |
| Settle up | Close a tab and record who owes whom |

### 3.1 Design principles
Good design is a requirement, not polish. **Function comes first, every time**, but Allot should feel delightful to use. It **must not look like a generic app**: anyone who has seen a dozen dashboards should notice it's different.

**Function first**
- The most important number on each screen is the most visible thing on it ("Waiting for a job" on the plan, the count to approve on each account).
- Common tasks take the fewest steps: assigning, categorizing, approving and ticking shared are one action each.
- Money is always easy to read: aligned columns, figures of equal width (tabular numerals), clear signs and colours for negative amounts.
- Nothing decorative slows a task down. Animations are short and never block input.

**Not generic.** Avoid the look of a default component library or template:
- no stock cards-with-shadows everywhere;
- no purple or blue gradients, glassy blur, or glow;
- no emoji used as icons;
- no wall of identical KPI tiles;
- no default font stack (the system font or Inter) as the brand face.

Instead, build on the identity in §3: the coin and the slot from the logo, the ink-and-marigold palette, and a typeface pairing chosen for character and for excellent numbers.

**Delight, in service of the task**
- **Reaching $0** in "Waiting for a job" gets a small, satisfying moment: the logo's coin drop plays once over the coin.
- **Moving money** between categories is visible: both amounts count to their new values.
- **On the phone, transactions to approve work with swipes:** approve with one direction, open the details with the other. In the register, the first direction marks a transaction cleared or not cleared. Every swipe has a button equivalent.
- **On desktop, the plan grid is keyboard-first:** type amounts, move from category to category with the arrow keys (from wherever a category was clicked, landing on its Assigned amount), and use shortcuts for quick-assign.
- **A right click opens the menu** of what it's on: a category, a group, an account, a transaction, an upcoming one, a bank link or the tab being settled. A ticked transaction's menu changes every ticked one. All that's in these menus can be done without a right click too. Fields and other links keep the browser's own menu.
- **Loading** uses layout-shaped placeholders, not spinners. Figures known to be old dim while the new ones load.
- **Empty states** explain what will appear there and how to get it.
- **Motion** respects the system's reduced-motion setting.

**Chosen direction: Coin slot (D29).** Three directions were explored (Ledger, Signal and Coin slot), and Coin slot was chosen.
- **Dense and flat on a wider screen (D34),** so as much of the money as possible is in view: the plan is one table, with every account in a sidebar beside every screen, and a category's details beside the plan. Details follow the category being worked on.
- **Roomier on a phone:** rounded panels, large tap targets, and no shadows but the slots' own.
- **The coin:** the logo's coin at the top of the plan holds "Waiting for a job": marigold while money is waiting, sage at $0 and brick below it.
- **The slot:** each category's Available amount has a recessed slot, and its fill shows how much is left. With less than a fifth left the fill is Marigold. An overspent category's is Brick. On a wider screen the coin and the slots are the ledger's only round things.
- **Red is for problems:** overspending, an overdrawn account, something missing. Owing on a card is ordinary, so its balance isn't red. A Marigold outline marks it as something to pay.
- **Kept apart from YNAB's look:** no rounded green "available" pills.

The technical design §14 has the sizes and layouts.

### 3.2 Writing rules
All text in the app (labels, buttons, messages, errors, empty states, emails, docs shown to users) follows these rules.

**Clear and precise**
- **Name the thing.** Don't use "it", "this" or "that" unless what they refer to is in the same sentence and there's only one candidate. Repeat the noun instead: "Cover the $38.00 from another category?", not "Cover it?".
- **Buttons say what they do, in as few words as possible:** "Save", "Delete", "Add". Name the object only when the screen doesn't already show it, or when a count or amount helps: "Approve 6 transactions", "Settle $123.45". Never "OK", "Submit", "Confirm" or "Yes".
- **Leave out what people already know or can see.** No sentence that repeats a heading, a button or a label, and none that explains how budgeting works.
- **Exact numbers:** amounts with the currency's symbol and all its decimals (`$38.00`, or `¥1,234` in yen), counts with their noun ("1 transaction", "6 transactions"), dates as "Dec 13" or "Dec 13, 2025" when the year isn't the current one.
- **Errors say what happened, and what to do next:** "RBC didn't respond. Allot will try again in an hour, or you can sync now." Never "Something went wrong" on its own.
- **Use the glossary terms** (§3), and always the same term for the same thing.
- **Sentence case** for everything, including buttons and headings.
- **Canadian English:** colour, cheque, cancelled, centre, and -ize: categorize, authorize. Names in the code and database keep the spelling they have.
- **Short sentences, active voice, no jargon.** Talk about the user's money, not the app's internals.
- **Never judge spending.** Describe what happened, then offer the fix.

**No AI tics.** These read as machine-written and are not allowed in app copy:
- filler and hype words: *seamless(ly), effortless(ly), simply, just, easily, unlock, elevate, empower, supercharge, streamline, robust, delve, dive in, journey, magic, game-changer*;
- chirpy openers and exclamations: *Let's…, Oops!, Uh-oh!, Great!, Awesome!, Voilà, Here's…*, and exclamation marks in general;
- rhetorical patterns: *"It's not X, it's Y"*, *"Not only… but also…"*, *"Whether you're X or Y…"*, lists of three added only for rhythm, rhetorical questions;
- em dashes used as decoration (use a period, comma or colon);
- emoji;
- vague hedges: *"You might want to consider…"*. Say what to do.

**Before and after.** The first versions broke no banned-word rule, and were still wrong:

| Before | After | Why |
|---|---|---|
| "The settlement comes out of both plans, and the tab opens again. To put the settlement back, you'd have to settle the tab again." | "This removes the settlement from both plans and reopens the tab." | The second sentence follows from the first. |
| "An e-Transfer already matched to the settlement stays, to be approved." | "Any matched e-Transfer will need approval." | Says what the person has to do, in the order they'd say it. |
| "There's no month at this address. A month in the address looks like 2026-12." | "Page not found" | Nobody types addresses. Explaining how the app works doesn't help. |
| "There's no page at that address, so the plan opened instead." | "Page not found", with a "Go home" button | Shows a familiar page, not an account of what the app did. |
| "Open the plan", as the way out of that page | "Go home" | The words people already use there. |

**Checking:** a test scans the app's text for the banned words and patterns, and every new screen gets a copy review against these rules before it ships.

## 4. How the money works

This is the core of the product and must be precise.

### 4.1 Accounts
- **Budget accounts:** chequing, savings, cash and credit cards. Their balances feed the plan.
- **Tracking accounts:** investments (RRSP, TFSA, FHSA, non-registered), mortgage, loans and other assets. They count toward net worth only.
- **Adding a card or loan by hand** asks for the amount owed, with or without a minus. If a minus is typed, the form says that it's ignored and offers a button that changes the amount to one owed to you, as for an overpaid card.
- **Several accounts from one bank login** are linked through a single connection. One Wealthsimple login might include chequing (budget), a TFSA and an RRSP (both tracking).

### 4.2 Categories and months
- **Income** goes into "Waiting for a job" for the month it arrives. It never goes straight into a category.
- **Per category, per month:** `Available = last month's Available + Assigned − Spent`.
- **Positive balances roll over** with no limit and no expiry.
- **Assigning into future months** is allowed, up to a year ahead: this month and the 12 after it. Later months can be opened, but nothing can be assigned or moved there. Money already assigned there, or imported from YNAB, stays, and can be lowered or removed.
- **Assigning ahead of income is allowed** (decided D31), up to that limit, for money you expect to have. "Waiting for a job" goes below $0 and turns brick red, and stays red until income or money taken back from categories brings it to $0. Allot never takes money out of categories by itself.
- **"Waiting for a job" is the same in every month**: today's figure, as YNAB shows Ready to Assign. A past month's own figure is usually income that got its jobs the month after, so it isn't shown.

### 4.3 Overspending
- **Overspending** on any budget account (chequing, savings, cash or a credit card): the category shows red during the month. If it isn't covered by month end, **the shortfall comes out of next month's "Waiting for a job"** and the category starts the new month at $0. A card is no different from chequing here (D1).
- **Spending that needs a category** works the same way (D19): it sits in a "Needs a category" row, which shows what was spent and no Available, and doesn't change "Waiting for a job" during the month. Whatever is still there at month end comes out of next month's "Waiting for a job". Categorizing it moves it to its category, in the month it happened.
- **Money in that needs a category**, such as pay waiting to be approved, isn't in Spent or in any Available: until it has a category, it could be income or a refund. It has the same row, in its month and those after, without an amount when there's no spending to categorize.

### 4.4 Credit cards
A credit card is a budget account like chequing whose balance is usually negative (D1). There are **no payment categories**.
- **Spending on a card** comes out of its category, exactly like a debit purchase.
- **Paying the card** (for example, a transfer from chequing to a card) is a transfer between budget accounts, so the plan doesn't change.
- **Refunds and returns** go back to their category, like any refund.
- **A card in credit** (overpaid, or after a refund) is simply money in a budget account.
- **Cashback** and other rewards on a card are income when categorized as income.
- **Interest and fees** are spending, categorized like anything else.
- **Can the cards be paid?** If no category is overspent and "Waiting for a job" isn't below $0, the money to pay every card in full is in your accounts. The account list shows each card's balance.
- **Debt you start with**, or carry past a month, counts against "Waiting for a job" like any other negative balance, so it shows red until it's covered. A debt you mean to pay down over years belongs in a loan (tracking) account instead.
- **Compared with YNAB:** YNAB keeps a payment category per card, and has extra rules for cards in credit. Allot leaves both out. Your categories come across unchanged; "Waiting for a job" equals YNAB's Ready to Assign plus any surplus in YNAB's payment categories: money they hold beyond what the cards owe for categorized spending (§5.9).

### 4.5 Transfers
- Between two budget accounts: no category, and it doesn't affect the plan.
- From a budget account to a tracking account (for example, a TFSA contribution): it's spending and needs a category. Without one, such as when its category was deleted while it was still scheduled, it counts in "Needs a category" like any other spending.
- **Matching:** when both sides of a transfer come in from the bank (the chequing debit and the card's payment credit), Allot suggests pairing them into one transfer.

### 4.6 Pending vs posted
- Pending bank transactions **appear and count against the plan right away**, because the money is spoken for. They're shown as "pending".
- When the posted version arrives it **replaces** the pending one and keeps any category, memo, split or shared marking you already set.
- If a pending transaction disappears (for example, a released hotel hold), it's removed, and its account notes the removal.

## 5. V1 features

### 5.1 Plan screen (giving every dollar a job)
- Month grid: category groups and categories, with **Assigned / Spent / Available** columns.
- A large **"Waiting for a job"** banner: marigold when there's money to assign, sage at $0, brick when below $0 (assigned ahead).
- **A reminder under the banner** when transactions need a category and the month has no "Needs a category" row, with their count (for example, "3 transactions need a category"). It has no amount, because money in and spending can both be among them. Its link, like the row's, opens All accounts with only those, the ones to approve included (D19).
- Edit amounts inline. Fields accept math (`+50`, `*2`), and a decimal comma (`12,50`, `1.250,50`). In an Assigned field with an amount, a sign goes after it wherever the cursor is, so the whole sum shows (`300.00+50`). Clearing one makes it $0.00.
- **Cover overspending:** tap a red Available amount and pick a category with money to pull from. A hidden category shows while it's overspent, so it can be covered too.
- **Move money** between any two categories. Any amount can be moved, assigned or covered. Before you choose, it shows what the category giving the money will be left with, or what will be left waiting for a job when assigning.
- **Quick-assign** per category: last month's assigned, last month's spent, the average spent over the last 3 months (or 2, in a plan that new), or enough to bring it to $0. Planning two or more months ahead, the average covers the latest 3 months up to this one, and last month's spent isn't offered, because that month hasn't happened.
- **Monthly target** per category ("I want $X here each month") plus an "assign all targets" button. Targets stay quiet (D34): a category only says how much is missing from its target, and nothing once it's reached. Richer goal types aren't included (§11).
- An **"owed to you"** or **"you owe"** marker on categories with unsettled shared spending (for example, "Groceries: $62.00 owed to you"), so a category that looks overspent because of shared costs makes sense, and money that isn't all yours isn't mistaken for it (§6.4). It shows in the current month, which settling pays into, and never changes Available. A hidden category shows while it has one. An amount for a shared category with no category in the plan is listed above the groups, with a link to choose one. A shared transaction with no shared category yet counts in its category in the payer's plan, and is listed above the groups in the other plan, with a link to Settle up. It's listed there in both plans when the payer hasn't categorized it, or it's income. Either way, what one plan is owed is what the other owes.
- Rename, reorder, hide or merge categories. Deleting a category asks where its history goes.
- **Names are different from each other,** so lists to choose from can tell them apart: categories in a group, and groups and accounts in a plan, hidden and closed ones included. Capitals don't make a name different. A second one is refused, and the message names the one that's there. Names that came from YNAB stay as they are. A new account for a bank account whose name is taken gets the bank account's last digits after its name.
- **Hiding a category or group that has money** says how much it has, and offers to move it to Waiting for a job or another category first. The totals count hidden categories, so while they're left out, the plan says what they have available beside "Show hidden categories".
- Month navigation, and a notes field per month, which a phone leaves out.
- **Plan switcher:** open any plan in the household at any time, with no new sign-in, and edit it like your own (§10.6). The plan's name is always visible in the header, so it's clear whose plan is open.

### 5.2 Approving transactions (in each account)
Reviewing what came from the bank happens in the accounts themselves, not in a separate inbox (D30). This is the main daily task, especially on a phone.

- New transactions from the bank or a file import wait **to approve**, pinned to the top of their own account, newest first.
- **Every account shows its count** in the account list, so the account with new activity is one click or tap away. The navigation shows the total.
- **All accounts** lists everything to approve from every account, for clearing it all in one pass.
- Each one shows a **suggested category**, the one its payee's latest transactions used most. One tap approves it; tap the category to change it.
- **On desktop, one key does each thing** to the row in focus: J moves down and K up (or the arrows), A approves and goes to the next one, C changes the category, S shares or says why it can't, T makes the suggested transfer, M says it is the same as the one offered, and Ctrl-Z (Cmd-Z on a Mac) undoes, as everywhere, with Shift to redo. A row that needs a category goes to choosing one instead of being approved. Moving down from the last one goes on into the register below, and up from the register's first row comes back. C and S work on the register's rows too, and L there marks one cleared or not cleared, but leaves a reconciled one alone. Each list has its own list of keys.
- **The list loads older ones as you scroll,** like the register. Its heading always has the full count.
- **Approve 200 transactions** approves the ones in the list that are ready in one press, with one Undo. The button has their number, which grows as more of the list loads: nothing is approved before it's in the list. Any transaction that needs a category stays until it has one.
- **Usually shared:** when most of a payee's latest transactions were shared (at least two of the last 10), its next one says so, and one tap or S shares it at the usual split. Approving never shares by itself.
- **Mark as shared** while approving (§6.1).
- Split, add a memo, or mark as a transfer while approving.
- Sync problems ("Sign in again") show at the top of that account and in the account list.

### 5.3 Transactions (register)
- A register per account plus an "All accounts" view: date, payee, category, memo, outflow, inflow, cleared/pending status, and a shared marker.
- **Manual entry** is supported for cash, accounts without sync, and corrections. Payee autocomplete fills in the last category used. It never replaces a category the person chose.
- **Split transactions** across categories. The lines show under the transaction, joined to it, with their categories and amounts, and on desktop they're entered and changed there too. Each split line can be shared or not.
- **Transfers** between accounts. One between a budget and a tracking account that came from YNAB split across categories shows its lines like any split, and they're changed the same way.
- **Changes made at the same time:** saving a transaction or transfer changes only what was changed in it, so what someone else changed while it was open is kept. If both changed the same thing, such as the amount, nothing is saved, and the message names it.
- **Search and filter** by payee, category, amount, date, memo, account, status, or shared. Capitals and accents make no difference to a search, and it reads an amount as the fields do, decimal comma included, but without the math. What waits to be approved isn't searched, and the results say how many that leaves out. The one exception is the "Needs a category" filter by itself: the ones to approve that need one stay above the list and are counted with it.
- **Bulk edit:** recategorize, mark shared, delete, or mark cleared. What a change can't apply to (a category on a split, for example) is left as it was and counted. If it would recategorize or delete something in a closed account, nothing is changed, and the message names the account.
- **Closing an account** needs a balance of $0.00 and no scheduled transactions, by redo or undo too, and stops its bank from adding to it. Its balance then stays as it is: adding, changing or deleting its transactions, or undoing something that would change the balance or put a scheduled transaction back in it, is refused until it's reopened. What's left in it can still be approved, and marked cleared or shared. Reopening it doesn't link its bank again, but undoing the closing does.
- **Reconcile:** compare to the bank's balance (pulled automatically for linked accounts). The app shows the difference, offers an adjustment if needed, and marks the cleared transactions reconciled. A transaction marked cleared in the dialog stays in its list, ticked, until the dialog closes, so it can be unticked. The reconciled mark records what was compared with the bank; it doesn't lock anything. An adjustment in a budget account comes out of, or goes to, Waiting for a job. Transactions still to approve count in the balance but aren't marked. For a card or loan, the balances are in words ("$120.00 owed"), and the amount typed is what's owed, with or without a minus. It's what's owed to you instead when the bank's balance is in credit, as for an overpaid card, or the cleared balance is and no bank is linked. When the balances don't match, a button beside the adjustment changes it from one to the other.
- **Scheduled transactions** (rent, salary) appear as upcoming and don't affect the plan until their date. A bank transaction that matches a scheduled one is paired with it automatically. A new transaction dated after today is scheduled; on its date it's entered, not cleared, with nothing to approve.

### 5.4 Payees
- **Clean names:** `TIM HORTONS #4412 TORONTO ON` becomes "Tim Hortons".
- **Remembered names:** change a bank transaction's payee and the next one from there gets that payee too, as do the others from there waiting to be approved. The last change wins, so changing it back corrects it. Names that could be anyone's, such as "Interac e-Transfer sent", aren't remembered.
- **No rules to manage:** the category and sharing suggested come from the payee's own history (§5.2), so they follow a change of habit. Nothing is filled in until it's approved.
- **Canadian bank descriptors** handled out of the box: Interac e-Transfer sent/received, pre-authorized debits, bill payments, and cross-border card purchases (already converted to CAD).
- **YNAB's history counts** from the first day: suggestions look back over the last couple of years.

### 5.5 Bank sync
- **Link a bank** through the provider's linking screen. Each bank login becomes one **connection**, and you choose which of its accounts to add (budget, tracking, or skip). Choosing **"link to an existing account"** connects it to an account brought over from YNAB, so history and new transactions end up in one register.
- **Automatic sync** at least daily, plus a **"Sync now"** button.
- **Matching:** manually entered, scheduled and settlement transactions are paired with the bank's version when it arrives, so nothing is counted twice. When one entered by hand has a different payee than the bank's, Allot asks while approving instead.
- **Remove a bank:** two choices. **Pause syncing** keeps the Plaid link so it can be resumed later without using a new link. **Remove the link at Plaid** ends it for good. Either way, the accounts and transactions stay in Allot as manual accounts.
- **Connection health:** "Synced Dec 15, 3:04 p.m.", and a clear **"Sign in again"** prompt when the bank needs you to sign in again. Signing in again fixes the existing connection; it never creates a new one (this matters for the Plaid cap, §7.2).
- **Balance check:** the bank's balance is shown next to Allot's balance, and reconciling shows any difference (§5.3). It isn't flagged before that, since pending and uncleared transactions often make the two differ.
- **Taking over from YNAB:** a bank starts two weeks before YNAB's last update (§5.9), with no date to choose. What both have is matched. When Allot isn't sure, it asks while approving: "May be Landlord on Dec 1", with a button that says it's the same transaction.

### 5.6 File import (fallback)
- CSV with a column-mapping wizard that remembers each account's mapping, plus OFX/QFX. A file laid out differently from the last one has its columns worked out again.
- The same duplicate detection as bank sync: the bank's ID if present, otherwise the same amount, a date within ±4 days, and a similar payee. Between two files, only the same day counts, so the same purchase a day later isn't taken for a repeat. A row left out for being like one from another day is listed after the import, and can be imported anyway.
- Imported transactions wait to be approved at the top of their account.
- For accounts that don't sync, and as a fallback when a connection is broken.

### 5.7 Spending reports
- **Spending by category:** a ranked list for any date range. A category opens its transactions.
- **What changed:** one month's spending in each category against its usual, the median of the 6 months before. A month that isn't over goes with the same days of those months. Each change is a bar from one line, right for more and left for less, the largest first; the smaller ones fold into one line. A category opens on its months, how many purchases it had and its transactions. What isn't spent on in most months, such as a yearly bill, has no usual, so it's listed apart and not counted in the total. A menu compares with the last 12 months instead, or with the same month last year, where everything counts and a category lists last year's transactions too. Moving money to and from savings isn't spending, so it has its own list, "Saved and withdrawn", outside the total: any transfer with a tracking account that isn't a debt. Paying a debt, such as a mortgage, is spending.
- **Spending over time:** monthly trend per category or group. Each month's bar is as tall as its total: a category with more refunds than spending isn't drawn, and its refunds come off the top of the bar. The table has every category's own amount. With 10 years of history, long ranges and year-over-year comparisons must be fast.
- **Income by payee:** a ranked list (§10.11). An adjustment made while reconciling a budget account counts, as it does in Waiting for a job, under "Balance adjustment". Starting balances don't, here or in Income vs spending.
- **Income vs spending:** monthly bars with the net amount.
- **Net worth:** budget plus tracking accounts, minus debts, over time. The change at the top counts from the start of the range, so it's what the months in the table add up to. In the plan's first month there's nothing before it to count from, so a range that begins there counts from that month's end.
- **Shared vs personal:** a toggle on spending reports to show **my share only** (shared transactions counted at your percentage, after settlement) or **full amounts**.
- **Spending that needs a category** counts in every spending report, in a "Needs a category" row, so a month adds up to the plan's Spent. Money in counts once it has a category.
- Every report filters by account and date; What changed takes a month instead of a range. The spending reports, What changed included, also filter by category. Export to CSV.

### 5.8 Data
- **Full export** (CSV and JSON) of the plan, transactions, categories and tabs. _Not built yet:_ only reports can be exported, as CSV.
- **Backups:** weekly, encrypted, kept in Cloudflare R2 for a year. Cloudflare's own Time Travel covers the last 7 days to the minute. Losing the server must never mean losing years of history. Details in the technical design §16.

### 5.9 YNAB history import (one-time migration)
Each person can import their own YNAB plan at setup. This must be **exact**.

**What comes across**
- **Accounts:** names, budget or tracking, open or closed. Closed accounts are kept for history.
- **Category groups and categories**, including hidden ones (kept for history, hidden in the plan).
- **Every transaction:** date, payee, category, memo, amounts, cleared/reconciled status, and splits.
- **Transfers**, paired between both accounts.
- **Monthly plan history:** what was assigned to each category, each month. This is what makes rollover and "Available" correct for past months.
- **Credit cards** as ordinary budget accounts. YNAB's credit card payment categories, and money assigned to them, aren't imported (§4.4); the preview says so.
- **Scheduled transactions** that are still upcoming.

**What doesn't come across:** YNAB's own goal/target settings (Allot has monthly targets), flags, and anything that isn't a transaction or a plan amount. Allot has no flags: the single **shared** tick (§6.1) replaces them.

**Transfers inside a split** aren't supported. One in a transaction stops the import until it's changed in YNAB; one in a scheduled transaction comes in as an ordinary line, without a warning (technical design §10.3).

**Verification:** after import, Allot shows a check screen comparing the YNAB figures with Allot's:
- each account's balance today;
- each category's Available amount this month;
- "Waiting for a job" this month, against YNAB's Ready to Assign plus any surplus in YNAB's card payment categories (§4.4);
- monthly totals for a sample of past months.

Expected differences are shown as explained, not as errors: in a past month when a card was in credit (overpaid, or after a refund), YNAB's Ready to Assign can differ from Allot's for that month and sometimes the next, because YNAB handles a card's credit with rules of its own. The difference always clears.

Anything that doesn't match is listed with the transactions involved. Every number should match, apart from what was changed in Allot since.

**Following YNAB:** after the import you can keep budgeting in YNAB and try Allot alongside it. **Update from YNAB** brings in what changed since last time, lists what changed besides transactions, checks every figure again, and says what to do next. You can use Allot normally: what you change there is kept, listed, and one press puts back YNAB's version. A saved file older than the last update says what it would undo, and asks first. Meanwhile bank links, bank files and settling up are off, because YNAB brings the transactions.

**Leaving YNAB:** when you're satisfied, **Stop following YNAB** updates one last time, says how many figures still differ, and stops following. From then on, linked banks supply new transactions (§5.5).

**Source:** YNAB's API, straight from the browser. You paste a YNAB access token and choose a plan; the token never reaches Allot's server, and the browser keeps it only if you ask it to. A file saved by the export script works too.

**Scale:** 10 years of history and over 10,000 transactions is fine. All of it comes across, on Cloudflare's free plan. That plan limits how much can be saved in a day, so an import may take two or three days: it stops before the limit, says when it carries on, and does so by itself. The plan's other screens wait until it's finished. It can be run again from scratch.

## 6. Shared expenses (settle up)

The model comes from Evenly, an earlier app by Allot's author that splits shared expenses between two YNAB budgets. In Allot both plans live in the same app, so nothing has to be synced or written back.

### 6.1 Marking something as shared
- **Shared expenses stay in their normal category**, at the full amount, like any other transaction.
- Mark a transaction, or one line of a split, as **shared** with a tick while adding or changing it, while approving, or in the register. It then shows as "Shared" (§6.2).
- **Share ratio:** defaults to the usual split (50/50 unless changed in Settings). Per item, choose 50/50, the usual split, "partner owes all of it", or a custom percentage.
- **Partial sharing:** share only part of a transaction (for example, $40 of a $100 Costco run).
- **Refunds** of shared purchases are shared too, and they reduce what's owed.
- **Shared cash spending** is a transaction in a cash account, ticked as shared like any other.

### 6.2 Shared states
A shared item moves through three states, and the state is always visible wherever the transaction appears (accounts and Settle up).

| State | Meaning | How it gets there | Marker |
|---|---|---|---|
| **Shared** | Ticked as shared, but not on a tab yet | Ticking the shared box | Filled marker, wheat: the one that needs something done |
| **On a tab** | Part of an open tab and counted in who owes whom | Added to a tab on the Settle up screen | Outlined marker, wheat: waiting to be settled |
| **Settled** | Its tab has been settled | Settling the tab | Muted text with a tick, no marker |

- **Ticking doesn't add an item to a tab by itself.** Shared items that aren't on a tab wait in a **list to add to a tab** at the top of the Settle up screen, from both plans. There you review them, adjust the ratio or shared amount if needed, and **add them to a tab**: one at a time, or "Add all" to the default tab.
- **Unticking** an item that isn't on a tab simply makes it unshared. An item that's **on a tab** has to be removed from the tab first, which takes it back to "Shared". A **settled** item can't be changed without undoing the settlement.
- **Filters** in the registers: "Not on a tab", "On a tab" and "Settled", so it's easy to find anything that's been ticked but not added to a tab yet. The first isn't called "Shared", because the ones on a tab are shared too.
- The Settle up entry in the navigation shows a count of items waiting to be added.
- Wheat is used rather than red for "Shared", because red (brick) already means overspent.

### 6.3 The Settle up screen
- Laid out like an account's register. At the top, and staying there as the page scrolls: **who owes whom**, with the sum behind it (what you paid less your share, or the other way round when you owe) and the Settle up button. Only items **on a tab** count.
- Below it, the **list to add to a tab** (§6.2), then the **open tab**: every item on it from both plans, with date, payee, category, payer, cost, and what it does to the balance. The list says what the balance would be with those items added.
- **By category** shows the same figures per category in place of the items.
- **Either person can edit any shared item** (ratio, shared amount, remove it from the tab). Every change is logged and can be undone.
- **The default tab is called "Everyday expenses"**, which sets it apart from a trip's, and can be renamed. After it's settled, adding items opens a new one. Opening any new tab asks for its name, with that one filled in unless an open tab has it.
- **Several open tabs** are allowed, such as a separate "Japan trip" tab. One shows at a time, chosen by name at the top. Items can be moved between open tabs. No two can have the same name, so undoing a settlement waits if another open tab has taken its tab's name.
- **Shared categories:** two people's categories won't match exactly ("Groceries" and "Food: Groceries"). Allot keeps a short list of shared categories, and each person maps their own categories to them once. Matching names are suggested automatically, and shared categories started from a plan's own are matched to them at once. Either person can rename a shared category, or remove one once everything in it is settled: past settlements keep it. Until it's settled, an item's shared category follows its transaction's category, unless someone chose another by hand.

### 6.4 Settling
1. Either person clicks **Settle up** on a tab.
2. A preview shows the net amount and direction ("You owe your partner $123.45"), the per-category breakdown, and the exact transaction that will appear in **each** plan. If either plan has no settlement account, or no category for a shared one, it's chosen there, and saved in Settings for next time.
3. On confirm, Allot creates **one settlement transaction in each plan**, in each person's chosen settlement account (normally chequing). It's split by category:
   - For the person **owed money**: inflow lines into the categories where they paid more than their share. This reduces their spending to their true share.
   - For the person who **owes**: outflow lines into their mapped categories for their share of what the other paid.
   - The total of each transaction equals the e-Transfer amount.
4. The tab is closed and frozen, and its **receipt** opens: who pays whom, with what each paid by shared category, and the dates the spending covers. It's an image to copy into a message such as Slack, save, or share from a phone. Both people read it, so it uses names rather than "you", and leaves out each plan's own categories and accounts. **Recently settled**, at the bottom of Settle up, has the 5 latest settlements and opens their receipts again. When there are more, **See all** opens a page with every settlement still in place, newest first and 25 to a page, each with its receipt and Undo.
5. The person who owes sends the money themselves, such as by Interac e-Transfer. When it comes in through bank sync, it's **matched automatically** to the settlement transaction in both plans.
6. **Undo a settlement:** removes both settlement transactions and reopens the tab. It can't be undone itself, so Allot asks first, wherever it's undone from. That's also the only way to remove one or change its amount, so one plan's can't change without the other's. Its other details can still be changed. If a settlement has already been matched to the real e-Transfer, undo explains this and unmatches it first, so the bank transaction isn't lost.

The settlement math (per-category balances, ratios, and rounding so both sides mirror exactly) is in the technical design §11.

## 7. Bank sync providers

### 7.1 Connection layer
All bank data goes through one **connection layer** with interchangeable providers. The rest of the app never knows which provider a transaction came from.

| Provider | Use |
|---|---|
| **Plaid** | Production bank sync (primary) |
| **Fake** | Local development and tests. Generates realistic data with no API calls (§7.4). |
| **Plaid Sandbox** | Integration tests against Plaid's real API with test data. Free and unlimited. |
| **File import** | Manual fallback (§5.6) |
| **Browser extension** (not built) | **The planned backup to Plaid,** for a bank Plaid handles badly (D27). While you're on your bank's website, it would capture the transactions the site loads and send them to Allot with one click. No third party and no stored password. |
| **SimpleFIN** (not built) | Another possible backup, if a bank breaks on Plaid or the Plaid Items run out |

### 7.2 Plaid's free Trial plan
Plaid's free **Trial plan** is open to new Plaid teams in the US and Canada created on or after 2026-04-15. It includes:
- **real production bank data**, free;
- **Transactions** (including on-demand refresh), Balance, Liabilities and Investments;
- **a hard cap of 10 Production Items for the life of the plan.** An Item is one bank login. **Removing an Item doesn't free its slot.**
- No expiry or API call limit is stated.
- On a paid plan, the subscription products bill per Item per month.

**Counting Items:** the cap is small, so the product needs to **show the count clearly** and avoid wasting slots.

**Rules the product must follow:**
1. **Never create production Items in development.** Use the Fake provider locally and Plaid Sandbox for integration tests.
2. **Reconnect with Plaid's update mode**, which re-authenticates the existing Item rather than creating a new one.
3. **Never delete and re-link** to fix a connection. Removing a bank you no longer want is fine. You can pause syncing and keep the link, or remove the link at Plaid, which still counts toward the 10 (D25).
4. **Show the count:** the Bank links screen shows "6 of 10 Plaid links used", and linking a new bank says first that it uses one for good.
5. **One login, all its accounts:** link every account from a bank in one go.
6. **Don't use slots on experiments.** Plaid is off until it's set up, and a plan that follows YNAB can't link a bank until it stops (§5.9).

**Before signing up, check in Plaid's institution search** (the Sandbox can search institutions for free, so this uses no Items) that each of your banks supports Transactions, whether it uses OAuth, and which account types come through.

**At the cap, or when a bank doesn't work:** use file import for that bank, or upgrade to Plaid's pay-as-you-go plan. An account can move to another source at any time; transactions from the old one stay, and the overlap is matched so nothing is doubled.

### 7.3 Alternatives (Canada)

| Provider | Notes |
|---|---|
| **SimpleFIN Bridge** | Reported to work in Canada. The user pays about $15/year (allows 25 institutions). Read-only, daily refresh. Check each bank in its search first. |
| **Browser extension** | The planned backup (§7.1). Free and no third party, but you have to visit each bank's site, and each bank needs an adapter that breaks when the bank changes its site. |
| **Canadian open banking** | The Consumer-Driven Banking Act passed in March 2026 and draft regulations were published in June 2026. The final regulations will say when it starts. Revisit then. |
| **A scraper that signs in for you** | Rejected: it means storing bank passwords and carries the most risk. |

### 7.4 Fake provider (development)
The Fake provider has to be good enough to build and test almost everything without Plaid: realistic Canadian accounts and payees, pending transactions that change or vanish, near-duplicates, transfers seen from both sides, overlap with an imported YNAB history, bank errors, and a clock that can be moved. Details in the technical design §9.5.

## 8. Key flows

1. **Setup (per person, once):**
   1. Arrive through Cloudflare Access, and set up a plan (D35).
   2. Import the YNAB history. Someone starting fresh adds accounts and chooses categories instead, and skips to mapping categories.
   3. Check that the numbers match.
   4. Keep Allot up to date from YNAB for as long as it helps, then stop following it (§5.9).
   5. Map categories to the shared categories, at any point before settling up.
   6. Link banks to the existing accounts. Bank sync takes over.
2. **Daily (about 1 minute, on a phone):** open Accounts, approve what's new, mark anything shared, done (§5.2).
3. **Payday:** income arrives, and you assign it until "Waiting for a job" is $0.
4. **Monthly:** settle up (§6.4), reconcile, glance at reports, plan next month.

## 9. Platforms
- **Desktop web** is the full app.
- **Phone: installable web app (PWA).** It's built for the daily jobs, not for everything. No native apps.
- Cloudflare Access with a long session on phones, so nobody has to sign in constantly.

**What the phone does**

| Area | Phone | Desktop |
|---|---|---|
| Approving (review, categorize, mark shared) | Full | Full |
| Add a transaction | Full | Full |
| Plan | Full, except the month's notes and the Spent column | Full |
| Accounts and registers | View, search, edit one transaction | Full, including bulk edit and reconcile |
| Settle up | View tabs, edit items, settle | Full |
| Reports | All reports, with their dates and filters | All reports, and export to CSV |
| Bank links | Full | Full |
| Plan switcher (any plan in the household) | Yes | Yes |
| Settings | Full | Full |

The phone layout is designed on its own terms (big tap targets, the account list with its counts as the home screen, or the plan until setup is finished). It isn't the desktop screen squeezed down.

## 10. Further decisions
These are also logged in §12.

1. **What a settlement from another app becomes.** An ordinary transaction, imported with the YNAB history. Tabs from other apps aren't imported.
2. **Trial runs and the switch.** See §5.9 and D37.
3. **Transactions without a category** still count. They have a **"Needs a category"** row on the plan, whose name is the red tag they have in Accounts. The amount spent isn't red, which would read as overspending. In a month without the row, there's a reminder under "Waiting for a job" while another month has some. They don't change "Waiting for a job" during the month; what's still uncategorized at month end comes out of next month's (§4.3).
4. **Editing the past.** Any month can be edited, and changes ripple forward. Reconciled transactions aren't locked: they're edited and deleted like any other, without asking first. Changing one's amount or account makes it cleared instead of reconciled (a new category, payee, date or memo doesn't, since the bank's balance is the same), and marking it not cleared takes the mark off, unless the screen still showed it as only cleared. The bank is the source of truth, so its updates change and remove reconciled transactions too, by the same rule for the mark. Imported history is treated like any other history.
5. **Offline on the phone.** The PWA opens offline and shows the last-synced data read-only. Changes need a connection.
6. **Household access.** Nothing is secret: everyone in the household can open and edit every plan (§5.1), and the activity log shows who changed what. A plan isn't tied to a login, so plans for other people can be added later, such as a relative's.
7. **Undo.** There's an activity log with undo. It covers most changes, small ones included. A YNAB import can't be undone; it can be run again.
8. **Shared categories.** See §6.3.
9. **Dark mode:** yes, following the system setting.
10. **Tags:** none.
11. **Income breakdown:** no income categories. Income reports group income by payee (employer, interest, tax refunds). Settle-up money isn't income, because it goes back into spending categories (§6.4).
12. **Locale:** English, Canadian formats (`$1,234.56`, dates like `Dec 13, 2026`), weeks start on Sunday, calendar months. Amounts are shown in the plan's currency (`¥1,234` in a plan in yen), and "today" is in the household's time zone, Pacific by default (D33).

## 11. Not included
- Richer goal types (a target amount by a date, refill-up-to amounts)
- Loan and debt payoff planner
- Multi-currency: one plan in several currencies, or converting between them (cross-border purchases are handled in the plan's currency, as the bank converted them). A bank account in another currency than the plan's can't feed it.
- Investment holdings and performance (balances only)
- AI auto-categorization beyond history
- Native mobile apps
- Cash-flow forecasting
- A shared household plan (each person keeps their own plan, and shared spending is settled up)
- **Joint accounts shown in both plans**, for example a joint mortgage, where each person sees their share of the balance and payments. For now, a joint account lives in one person's plan.
- Offline editing on the phone

## 12. Decisions log
Missing numbers no longer apply.

| # | Question | Decision |
|---|---|---|
| D1 | Credit cards? | Yes, as budget accounts that work like chequing, with no payment categories (§4.4). |
| D2 | Overspending policy? | What isn't covered by month end comes out of next month's "Waiting for a job", on any budget account (§4.3). |
| D3 | Audience? | A household, usually two people, behind Cloudflare Access (§1). |
| D4 | Plans? | One per person, and more later. Anyone in the household can open and edit any of them (§10.6). |
| D5 | Region? | Canada and CAD by default; others through settings (D33). |
| D6 | Bank sync? | Core to the app (§5.5). |
| D7 | Shared expenses? | Stay in their normal category, marked shared, and settled up (§6). |
| D8 | History? | All of it imported from YNAB, verified to match exactly (§5.9). |
| D9 | Notifications? | None (§1). |
| D10 | Pending transactions? | Count right away; replaced when posted (§4.6). |
| D11 | Bank sync provider? | Plaid's Trial plan behind a connection layer, with a Fake provider for development (§7). |
| D12 | Plaid's 10-Item cap? | Show the count, and follow the rules that avoid wasting links (§7.2). |
| D13 | Joint accounts? | In one person's plan. Showing one in both is a future feature (§11). |
| D14 | Flags? | None. A single **shared** tick replaces them (§6.1). |
| D16 | Mobile? | PWA built for the daily jobs (§9). |
| D19 | Uncategorized transactions? | A "Needs a category" row with what was spent, or a reminder in a month without the row. What's left at month end is overspending (§4.3, §10.3). |
| D20 | Editing the past? | Allowed, reconciled transactions included, and changes ripple forward (§10.4). |
| D21 | Offline? | Read-only; changes need a connection (§10.5). |
| D22 | Undo? | Activity log with undo, for most changes, small ones included (§10.7). |
| D23 | Dark mode, tags, income, locale? | Dark mode yes; no tags; income grouped by payee; Canadian formats (§10.9 to §10.12). |
| D24 | Shared states? | Three: Shared, On a tab, Settled. Ticking doesn't add to a tab (§6.2). |
| D25 | Removing a bank? | Pause syncing, or remove the link at Plaid. Transactions stay either way (§5.5). |
| D26 | Backups? | Weekly, encrypted, kept in R2 for a year (§5.8). |
| D27 | Backup to Plaid? | A browser extension, built only when a bank needs it (§7.1). Real-time capture isn't a priority. |
| D28 | Design and copy? | Distinctive and delightful without putting function second; clear copy with no AI tics (§3.1, §3.2). |
| D29 | Visual direction? | **Coin slot**, chosen from three directions, with the **Sage** palette and **Gabarito and Figtree**, each chosen from four options (§3). |
| D30 | Where are new transactions approved? | **In each account**, with a count, and **All accounts** for one pass. No separate inbox (§5.2). |
| D31 | Assigning money you don't have yet? | Allowed, up to a year ahead (§4.2). No expected-income tracking. |
| D32 | Banks Plaid doesn't cover? | **Entered by hand, or imported from files.** The browser extension can come later. |
| D33 | Plans outside Canada? | A plan's currency (any ISO 4217 currency) is chosen when the plan is made in Settings, and is fixed once the plan holds money. The household chooses the country whose banks Plaid offers and the time zone "today" follows; both default to Canada and Vancouver. One currency per plan and no conversion: a bank account or a YNAB plan in another currency can't come into it. |
| D34 | How dense should the screens be? | **Flat and dense on a wider screen**, like a ledger: small corners, 28 px rows, the plan as one table, and a sidebar with the sections and every account beside every screen. It replaces D29's soft, rounded look there; the coin, the slot, the palette and the typefaces stay, and so does the phone's roomier layout. Targets show only what's missing. |
| D35 | How does someone get started? | **Whoever Cloudflare Access lets in sets themselves up** the first time their email is seen: the first person makes the household, the rest join it. No invitations and no SQL. An empty plan asks for accounts and categories, or a YNAB import. |
| D36 | How does the YNAB history fit Cloudflare's free plan? | **All of it, over a few days.** The import stops itself before the daily limit and carries on the next day, rather than leaving out older years or paying for a month. |
| D37 | How do you switch from YNAB? | **Allot follows YNAB until you're satisfied.** You keep budgeting in YNAB, Allot updates from it when asked, and changes made in Allot are kept and listed. Budgeting fully in both was turned down: it doubles the work, and the two drift apart. |

---

### References
- Plaid billing and Trial plan: https://plaid.com/docs/account/billing/
- Plaid pricing: https://plaid.com/pricing/
- Plaid institution coverage (US and Canada): https://plaid.com/docs/institutions/
- Plaid supported institutions: https://support.plaid.com/hc/en-us/articles/17549112773783-What-institutions-does-Plaid-support
- SimpleFIN Bridge: https://bridge.simplefin.org
- Canada Gazette, proposed Consumer-Driven Banking Regulations (2026-06-27): https://gazette.gc.ca/rp-pr/p1/2026/2026-06-27/html/reg3-eng.html
