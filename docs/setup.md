# Setting up Allot

[← Back to the README](../README.md)

How to put Allot on your own Cloudflare account, choose who can open it, and update it later. One command, `npm run deploy`, does most of the work and asks for what it needs.

You'll type a few commands into a terminal, the app called Terminal on a Mac. You don't need to write any code.

**On this page:** [What you need](#what-you-need) · [How your budget is protected](#how-your-budget-is-protected) · [First-time setup](#first-time-setup) · [Who can open Allot](#who-can-open-allot) · [Updating](#updating) · [If something goes wrong](#if-something-goes-wrong) · [Changing the address](#changing-the-address) · [Removing Allot](#removing-allot) · [Reference](#reference)

## What you need

- **A Cloudflare account,** on the free plan.
- **Zero Trust turned on in it,** for Cloudflare Access, which handles signing in:
  1. Open the [Cloudflare dashboard](https://dash.cloudflare.com) and select **Zero Trust**.
  2. Choose a team name.
  3. Choose the Free plan. Cloudflare asks for payment details but doesn't charge for that plan.
- **R2 turned on in it,** if you want weekly backups. In the [Cloudflare dashboard](https://dash.cloudflare.com), choose R2 and go through its checkout. Cloudflare asks for payment details, but the first 10 GB are free.
- **A Mac or Linux computer** with [Node](https://nodejs.org) 24.2 or later. To see which version you have, type `node -v` in a terminal and press Enter. If it says the command isn't found, Node isn't installed.
- **On Windows,** [WSL](https://learn.microsoft.com/windows/wsl/install), which runs Linux inside Windows. Install Node inside WSL, by following the steps for Linux: one installed in Windows doesn't count. Type every command in this guide in the WSL terminal.
- **A domain in the Cloudflare account,** if you want your own address. Without one, Allot uses a free address like `allot.<your subdomain>.workers.dev`.

You don't need a Plaid account to start. Without one, you [import files from your bank](banks.md#import-a-file-from-your-bank) or enter transactions by hand.

## How your budget is protected

The [README has a diagram](../README.md#how-your-budget-is-protected) of what you're about to set up. In more detail:

- **Allot's address is public, but your budget isn't.** Anyone who opens the address gets Cloudflare Access's sign-in page. Only the emails you choose get past that page, and Allot has no passwords of its own to leak.
- **Every request for your data is checked twice.** Cloudflare Access checks who is signing in, then Allot checks Access's signed token. If the Access settings are missing, Allot refuses everyone.
- **The database and backups have no public address.** They're reached through Allot, or by someone signed in to your Cloudflare account.
- **Backups are encrypted** with a key that only you keep. Cloudflare can't open them, and neither can Allot.
- **If you turn on bank syncing,** you sign in to your bank through [Plaid](https://plaid.com), and Allot encrypts the access Plaid gives it before storing it. Plaid's update notices are the one thing let in without signing in, and Allot ignores any without Plaid's signature.

What's left to you:

- **Protect your Cloudflare account** with a strong password and two-factor authentication. Whoever gets into it can read the budget.
- **Protect your household's email accounts** the same way. Whoever gets into an allowed one may be able to sign in to Allot.
- **Lock your devices.** A sign-in lasts about a month, and a device keeps recently viewed parts of the budget for up to a week, for use without a connection. To remove them, open **Settings → Data on this device**. On a shared computer, clear the browser's cookies too, since that doesn't sign you out.

## First-time setup

1. **Open a terminal and get the code:**
   ```bash
   git clone https://github.com/zkaarvik/allot.git
   ```
   If you don't use git, choose **Code → Download ZIP** on the [project's GitHub page](https://github.com/zkaarvik/allot) instead, and unzip it. Cloning makes updating easier.
2. **Go to its folder:**
   ```bash
   cd allot
   ```
   If you downloaded the ZIP, type `cd` and a space, drag the unzipped folder onto the terminal window, then press Enter.
3. **Install the packages,** which are the code Allot is built on:
   ```bash
   npm install
   ```
   You can ignore its warnings, including any about vulnerabilities. Don't run `npm audit fix`, even if it's suggested: it changes which packages Allot uses.
4. **Start the deploy:**
   ```bash
   npm run deploy
   ```
5. **Answer its questions.** It skips any that are already settled, and the order can differ: with a free address, the ones about the database and backups come before the ones about Access. Pressing Enter on a yes/no question means no.

   | It asks | What to answer |
   | --- | --- |
   | To sign in to Cloudflare | Sign in and approve it in the browser window that opens. |
   | What address Allot should have | An address on your domain, such as `allot.example.com`, or nothing for a free one. It isn't asked if the account has no domain. |
   | Whether to set up Access | Yes, unless you've [set it up yourself](#who-can-open-allot). It isn't asked if Access already protects the address. |
   | The emails of everyone who should open Allot | Your household's, separated by commas. **Everyone on the list can open and change every plan.** It shows the list again and asks if it's right, so check the spelling: someone whose email is wrong can't sign in. |
   | Whether to create the database | Yes. |
   | Whether to set up weekly backups | Yes, if R2 is turned on. No leaves them off until you [ask for them](backups.md#turn-on-backups). |
   | For the backups' public key | Nothing, to have a key pair made for you, or the public key of an [age](https://age-encryption.org) pair you have. |
   | Whether to apply the migrations | Yes. This sets up the database's tables. |

   With a free address on a new account, it deploys twice: first without an address, to find out what the free one is, then again once Access protects it. Cloudflare may also ask you to choose your workers.dev subdomain.
6. **Save the backups' private key** if it made one, as it says at the end. See [Backups and restoring](backups.md).
7. **Open the address** it prints at the end. A new address can take a few minutes to start working.
8. **Sign in** on Cloudflare's page. If it asks for your email, it sends you a code to enter. Allot's setup screen comes next. If no code arrives, see [If something goes wrong](#if-something-goes-wrong).
9. **Set up your plan.** The first person also chooses the household's bank country and time zone.
10. **Ask everyone else to sign in** at the same address. They join the same household, with a plan of their own or one already made for them in Settings.

Plan names, people's names on plans, the bank country and the time zone can be changed later in Settings. A plan's currency can be changed only while the plan holds no money.

## Who can open Allot

> **Caution:** allow only your household's emails. Anyone Cloudflare Access lets in can open and change every plan.

Allot refuses every request that didn't come through Access. Every deploy also refuses to go on if the Access application on Allot's address lets everyone in.

**To add someone later:**

1. In the [Cloudflare dashboard](https://dash.cloudflare.com), go to **Zero Trust → Access controls → Applications**.
2. Open Allot's application.
3. Add their email to its policy, and save.

**To remove someone,** do both parts. A sign-in lasts about a month, so without the second part they can keep using Allot until theirs runs out.

1. Take their email out of the policy, in the same place, and save.
2. End their sign-in: go to **Zero Trust → Team & Resources → Users**, select the checkbox beside them, then choose **Action → Revoke**. This signs them out of everything else your Zero Trust team protects too.

Their plan stays in Allot. A device they used can still show recently viewed parts of the budget for up to a week.

**To set Access up yourself,** before you deploy:

1. In the [Cloudflare dashboard](https://dash.cloudflare.com), go to **Zero Trust → Access controls → Applications**.
2. Add a self-hosted application for Allot's address.
3. Give it a policy that allows only your household's emails.
4. Deploy. The script finds the application.

If yours covers the address another way, such as with a wildcard, the script won't find it. Answer no to setting up Access, then paste the application's AUD tag.

## Updating

Allot doesn't tell you when there's a new version. The [list of changes](https://github.com/zkaarvik/allot/commits/main) on GitHub shows what's new, and you can update whenever you like.

1. **Open a terminal and go to Allot's folder,** as in step 2 of the [first-time setup](#first-time-setup). If you cloned it into your home folder:
   ```bash
   cd ~/allot
   ```
2. **Get the new code:**
   ```bash
   git pull
   ```
   If it says "Already up to date", there's nothing new, so you can stop here unless your last update didn't finish.

   If you downloaded a ZIP, download it again instead, and use the new folder from now on. First move over anything in the old folder's `private/`, such as a backup key you haven't saved yet.
3. **Install the packages:**
   ```bash
   npm install
   ```
4. **Start the deploy:**
   ```bash
   npm run deploy
   ```
5. **If it asks to apply migrations,** answer yes.

The address, database, Access settings, backups and secrets stay as they are.

> **If you've changed the code yourself:** a deploy sends what's in your folder. In a Git clone, it names the files that aren't committed and asks first. In a downloaded ZIP, it can't tell.

## If something goes wrong

When a deploy stops, it says why. Fix the problem and run it again: it carries on with what's already there.

| Problem | What to do |
| --- | --- |
| The sign-in code never arrives | Cloudflare's page says it sent a code even when it didn't, because the email isn't on the list. Check the spelling [in the policy](#who-can-open-allot), then look in your spam folder. |
| `npm install` says "Not compatible with your version of node/npm" | Your Node is older than 24.2. Install a newer one from [nodejs.org](https://nodejs.org), open a new terminal, then run the command again. |
| `git pull` says changes to `package-lock.json` would be overwritten | `npm install` changed that file. Run `git restore package-lock.json`, then `git pull` again. |
| "The installed packages aren't the ones this version was tested with" | Run `npm install`, then deploy again. |
| "These files have been changed" | If you meant to change them, answer yes. If you didn't, answer no, run `git stash --include-untracked` to set the changes aside, then deploy again. |
| "Cloudflare didn't say which database Allot uses" | Choose the one you've been using, as it says. After a restore, that's the restored one. |
| "Couldn't find a Zero Trust team" | Turn on Zero Trust, as under [What you need](#what-you-need). |
| "Some plans may show old totals" | Allot is online, and no transaction is affected. Run the deploy again. |
| "R2 isn't turned on" | Turn it on, as under [What you need](#what-you-need), or answer no to backups. |
| "That isn't on a domain in this account" | Check that the domain is active and in the same Cloudflare account, or leave the address empty to use a free one. |
| It's using the wrong Cloudflare account | Run `npx cf auth login --force` and sign in to the right one. |
| Allot refuses you after you sign in | The Worker's Access settings may belong to a different application. The message says which one to check. |

## Changing the address

The deploy script can't do this yet, so do it by hand:

1. In the Cloudflare dashboard, add the new address to the `allot` Worker as a custom domain.
2. Add it to the same Access application.

## Removing Allot

> **Caution:** this deletes everyone's budget for good. Reports can be [exported as CSV](../README.md#good-to-know) first, and a [copy of a backup on your computer](backups.md#open-a-backup-on-your-computer) keeps everything.

1. **Remove any linked banks** in Allot, so Plaid stops reading from them: in an account with a linked bank, choose **Change link → All bank links**, then remove each one.
2. **Delete the app and its background work,** in a terminal in Allot's folder:
   ```bash
   npx cf workers delete allot
   ```
   ```bash
   npx cf workflows delete allot-sync-connection
   ```
   ```bash
   npx cf workflows delete allot-backup-database
   ```
3. **Delete the database.** The first command lists its ID (`uuid`), which goes in the second. If you've ever loaded a backup onto Cloudflare, there's more than one: delete each whose name is `allot` or starts with `allot-`.
   ```bash
   npx cf d1 list --name allot
   ```
   ```bash
   npx cf d1 delete <uuid>
   ```
4. **Delete the backups,** if you had them. In the [Cloudflare dashboard](https://dash.cloudflare.com), go to R2 and open the `allot-backups` bucket. Under **Settings**, empty it, then delete it.
5. **Delete the sign-in page:** in **Zero Trust → Access controls → Applications**, delete Allot's application, and the one for Plaid's webhooks if you added it.
6. **Delete Allot's folder** from your computer. It can hold copies of backups and their key.

## Reference

You don't need any of this to use Allot.

### What a deploy sets up

- **The Worker and the front end,** at one address: your domain's, or the free workers.dev one. Preview addresses are off, and so is workers.dev when Allot is on a domain. The Worker also checks the Access token itself, and refuses requests if the Access secrets are missing.
- **The `allot-sync-connection` Workflow,** which runs each bank sync in small steps that retry. Don't rename it: its history is kept under that name.
- **A daily cron** at 12:00 UTC that enters scheduled transactions due that day and syncs every working Plaid link.
- **With backups on:** the private `allot-backups` bucket in R2, with a rule that deletes backups after a year. A weekly cron, Sundays at 11:00 UTC, starts the `allot-backup-database` Workflow.

Logs are in the Cloudflare dashboard, under the `allot` Worker.

### Secrets

> **Caution:** never change `TOKEN_ENC_KEY` once a bank is linked. Every bank would have to be linked again.

- `TOKEN_ENC_KEY` is made for you.
- `PLAID_CLIENT_ID` and `PLAID_SECRET` start as `none`, which keeps Plaid off until you [turn it on](banks.md#turn-on-automatic-syncing).
- `BACKUP_PUBLIC_KEY` is what backups are encrypted to, or `none` when they're off.
- A deploy doesn't replace a secret that's set. The exceptions are the two Access settings, which are set again if the Worker has no address, `BACKUP_PUBLIC_KEY` when you deploy with `--backups`, and `TOKEN_ENC_KEY` when you [switch to a backup](backups.md#load-a-backup-onto-cloudflare), whose bank links need the key they were made with.

To change one:

```bash
npx cf workers secrets update <name> --worker allot
```
