# Backups and restoring

[← Back to the README](../README.md)

Allot can back itself up every week and keep each backup for a year. You choose whether to turn backups on when you first [set Allot up](setup.md#first-time-setup), and you can turn them on at any time after that.

**To see whether they're on,** open Settings in Allot. If backups are on, there's a **Backups** page, which shows the last one and has a **Back up now** button. If there's no Backups page, they're off.

> **Caution:** backups can only be opened with their private key. Allot doesn't have it, and nobody can get it back for you. Keep it in your password manager.

## Turn on backups

If you said no to backups during setup, or skipped them:

1. [Turn on R2](setup.md#what-you-need) in your Cloudflare account, if it isn't already. It's where the backups are stored.
2. In a terminal, in the folder you deploy Allot from, run:
   ```bash
   npm run deploy -- --backups
   ```
3. When it asks for a public key, press Enter to have a key pair made for you.
4. Save the private key in your password manager, as it says at the end.

## Change the backup key

If backups are already on and you want a new key, for example because someone else may have seen the old one:

1. Check that the old private key is in your password manager. Backups made before the change still need it.
2. Delete `private/allot-backup-key.txt` from the folder you deploy Allot from, if it's there. Otherwise the same key is used again.
3. Run the same command, and press Enter when it asks for a public key:
   ```bash
   npm run deploy -- --backups
   ```
4. Save the new private key in your password manager as well.

## Restoring

The commands on this page run in a terminal, in the folder you deploy Allot from.

Which way to go depends on what went wrong:

| What happened | What to do |
|---|---|
| A mistake in the last 7 days | [Go back in time](#go-back-in-time). It takes a minute and loses the least. |
| Something older, or the database is gone | [Load a backup onto Cloudflare](#load-a-backup-onto-cloudflare). It can take a few days on the free plan. |
| You only want to look something up | [Open a backup on your computer](#open-a-backup-on-your-computer). |

### Go back in time

Cloudflare keeps its own history of the database, called Time Travel. It puts the database back to how it was at any minute in the last 7 days (30 on the paid plan). It replaces what's there now, for everyone.

1. Find the database's ID (`uuid`). If you've switched to a backup before, use that database's name instead of `allot`:
   ```bash
   npx cf d1 list --name allot
   ```
2. Go back, giving the time in UTC:
   ```bash
   npx cf d1 time-travel restore <uuid> --timestamp 2026-12-27T18:30:00Z
   ```
3. Keep the bookmark it prints. To undo this, run the same command with `--bookmark <bookmark>` in place of `--timestamp`.

### Open a backup on your computer

1. Save the private key from your password manager to a file outside this folder, such as `~/allot-key.txt`.
2. List the backups:
   ```bash
   npm run backup:restore
   ```
3. Restore one into a new local database:
   ```bash
   npm run backup:restore -- <backup> --key ~/allot-key.txt
   ```
4. Delete the file with the key.

It checks that everything is there and prints how to open the copy. The deployed Allot isn't touched.

> **Caution:** the copy, in `.cloudflare/restored/<backup>`, isn't encrypted and has the key to your bank links in it. Delete that folder when you're done.

### Load a backup onto Cloudflare

The backup goes into a new database, and Allot switches to it at the end. The old database stays as it was, so you can go back.

**Before you start:**

- **Anything newer than the backup is lost,** unless you enter it again. Allot keeps working during the upload, but what you enter then won't be in the new database either.
- **It takes days on the free plan,** which allows 100,000 rows written a day. Two plans with 10 years of history take about four. On the paid plan it takes minutes.
- **Don't run a YNAB import on the same days.** Both use the same daily limit, and past it Allot stops working until midnight UTC.

**Steps:**

1. [Open the backup on your computer](#open-a-backup-on-your-computer) and check that it's the one you want. Don't change anything in it.
2. Upload it:
   ```bash
   npm run backup:upload -- <backup>
   ```
   It stops before the daily limit and says when to carry on. Run the same command again then, until it says every row is on Cloudflare.
3. Switch Allot to it, with the command it prints:
   ```bash
   npm run deploy -- --database allot-<backup>
   ```
   If the Worker is gone too, this sets it up again and asks what a [first-time setup](setup.md#first-time-setup) asks.
4. Open Allot and check your balances. Then press **Back up now** in Settings → Backups: the new database has no backups listed yet, so a banner may say one is late.
5. Link again any bank you linked after the backup was made, and start over any YNAB import that wasn't finished.
6. Delete `.cloudflare/restored/<backup>`.

**To go faster:** on Cloudflare's paid plan, add `--rows-per-day none` to the upload. On the free plan, if nobody is using Allot, `--rows-per-day 95000` uses more of each day.

**To go back** to the old database, with everything entered since the switch left behind:

```bash
npm run deploy -- --database allot
```

Later deploys stay on whichever database Allot uses. Once you're sure, you can delete the old one with `npx cf d1 delete <uuid>`.
