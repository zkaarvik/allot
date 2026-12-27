# Importing from YNAB

[← Back to the README](../README.md)

Allot can bring in the full history of a [YNAB](https://www.ynab.com) plan, and check the result against YNAB's own figures.

> **Caution:** an import replaces everything in the plan it goes into, and can't be undone. Importing again removes the changes made in Allot since the last import, so Allot asks first.

## Import a plan

1. In Allot, open the plan to import into, then **Settings → Import from YNAB**. Do this on a computer: on a phone, Settings leaves it out. The Allot plan must use the same currency as the YNAB plan.
2. Create a personal access token in YNAB, under Account settings → Developer settings, and paste it in. The browser reads your plans straight from YNAB; the token never reaches Allot's server, and this browser keeps it only if you tick "Remember the token on this device".
3. Choose a plan and wait while Allot reads it. A long history can take YNAB a minute or two to prepare, and nothing changes in Allot yet.
4. Check the account types Allot isn't sure about, and import.
5. The check against YNAB's own figures runs at the end. Then the plan is ready to use.

## Keep using YNAB for a while

You don't have to switch right away. After an import, the plan follows YNAB: **Update from YNAB**, on the plan or in Settings, brings in what changed since last time. What you change in Allot is kept, and listed so you can take YNAB's version instead.

While a plan follows YNAB you can't link banks to it, import bank files or settle up.

When you're ready to leave, choose **Stop following YNAB**. It updates one last time, and then you can link your banks: Allot matches their transactions with the ones from YNAB, and asks when it isn't sure.

## How long it takes

On Cloudflare's free plan, a long history can take a few days. Ten years with 10,000 transactions takes 2 days. You can't use the rest of the plan until it finishes.

The free plan limits how much can be saved in a day, so the import pauses before that limit and carries on after midnight UTC. It does that by itself while the page is open, or when you open the page again in the same browser. Until the import finishes, that browser keeps a copy of the plan's history, which isn't encrypted, so don't import on a shared computer. The limit covers every plan together, so two people importing at once takes longer.

On Cloudflare's Workers Paid plan (not the Pro website plan), or when running Allot on your own computer, turn off **Pause at the daily limit of Cloudflare's free plan** in **Settings → Household**.

If you stop an import after the day's limit is used up, emptying the plan has to wait for the next day too, because deleting counts towards the limit. Allot finishes it by itself, or when you open the import page. You can also choose another import meanwhile, which waits for the same limit.

## Save a YNAB plan as a file

To keep a copy of a YNAB plan, or to import from a file, run these in a terminal in Allot's folder:

```bash
YNAB_TOKEN=your-token npm run ynab:export
YNAB_TOKEN=your-token npm run ynab:export -- "Plan name"
```

Put your YNAB access token in place of `your-token`. The first lists your plans; the second saves the one you name in `private/`. Choose it under "Use a saved file instead".

### Why not YNAB's own export?

**Export Plan** in YNAB's menu makes two spreadsheet files: a list of transactions, and each month's amounts by category. Allot could read them, but the import would be worse than one from YNAB's API, which both connecting to YNAB and the command above use. YNAB's files leave out:

- Account types, and which accounts are tracking accounts or closed.
- Scheduled transactions.
- Notes on months.
- YNAB's IDs. Without them, Allot couldn't tell which transactions it already has, so **Update from YNAB** wouldn't work.
