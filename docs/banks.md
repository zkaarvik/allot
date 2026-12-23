# Bringing in bank transactions

[← Back to the README](../README.md)

Transactions can reach Allot in three ways, and each account can use a different one:

| Way | What it takes |
| --- | --- |
| **Enter them by hand** | Nothing. |
| **Import a file from your bank** | A CSV, OFX or QFX file, downloaded from your bank's website. |
| **Sync automatically** | An account with [Plaid](https://plaid.com), the service that connects to banks, and some setup. |

Synced and imported transactions wait at the top of their account until someone approves them.

## Import a file from your bank

1. Download your transactions from your bank's website, as an OFX, QFX or CSV file.
2. In Allot, open the account's menu and choose **Import a bank file**.

Allot recognizes transactions it already has, so files whose dates overlap are fine.

## Turn on automatic syncing

This is for whoever set Allot up on Cloudflare. Before you start, check that Plaid covers your banks and what its plans cost and include.

Do this before linking a real bank. A deployed Allot always uses Plaid Production, and development always uses Sandbox.

1. **In the Plaid Dashboard** (its Launch Center lists the steps for your account):
   - Request Production access, and complete the application and company profiles. Banks that sign in on their own site need both.
   - Add `https://<Allot's address>/plaid/oauth` to the allowed redirect URIs.
   - Under Link customisation, set the name, logo, colours and country. The country should match the bank country in Allot's Settings, and the language should be English. On a paid plan, also choose a use case under Data Transparency Messaging.
2. **In Cloudflare Access,** add a separate application for `<Allot's address>/api/webhooks/plaid` with a **Bypass** policy for everyone. Keep it to that path only. Plaid can't sign in, so its webhooks would never arrive otherwise; the Worker checks each one's signature.
3. **Set the Production keys:**
   ```bash
   npx cf workers secrets update PLAID_CLIENT_ID --worker allot
   npx cf workers secrets update PLAID_SECRET --worker allot
   ```
4. **Link your banks** in Allot, with **Link a bank** beside the accounts.

Allot syncs every linked bank once a day, and when Plaid says there's something new.
