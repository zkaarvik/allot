# Security

## Reporting a problem

If you find a way to get at someone's budget, their bank connection or their backups, please report it privately:

**[Report a security problem](https://github.com/zkaarvik/allot/security/advisories/new)**

You need a GitHub account. Only you and Allot's maintainer can see the report. Please don't open a public issue, since people run their own copies and need time to update.

It helps to include:

- what someone could do, and what they'd need to do it
- the steps to make it happen, on made-up data
- the commit or the date of your copy

Never include real transactions, keys or tokens.

Allot is looked after by one person in their spare time, so there's no promised response time and no reward.

## Which version gets fixes

Only the latest code on `main`. To get a fix, [update your copy](docs/setup.md#updating).

## Problems in other services

Report problems in Cloudflare or Plaid themselves to those companies. If Allot uses one of them in an unsafe way, report that here.

If you think someone has got into your own copy, start with your Cloudflare account: check who can sign in, and change its password. [How your budget is protected](docs/setup.md#how-your-budget-is-protected) says what each part guards.
