# Pilot and deployment

The first pilot should establish whether someone can use the plan to pay the right bill on time, see the posted transaction matched, and understand the resulting allowance. A new customer starts with an isolated household.

## Standalone

The Node server starts a recurring review timer while it is running. For a Worker installation, copy `wrangler.example.jsonc` to `wrangler.jsonc`, create your D1 database and enter its ID. Existing installations should retain their existing database binding and ID. Using an authenticated Wrangler CLI, apply `wrangler d1 migrations apply pennykeel --remote` for a new database, set server secrets, then run `wrangler deploy`. The example requests a five-minute cron tick. Household and credit records have their own review intervals.

Test the clock trigger in the target environment. A Worker export alone does not register a trigger. A private preview can still exercise refreshes from the app. Before a multi-user pilot, verify scheduled execution, backups and restores, access revocation, stale bank data, transaction corrections, enrollment limits, and tenant isolation on the actual deployment.

## Real providers

1. Begin bank onboarding for the Transactions and balance data required by the product. Test consent, reconnect, disabled institutions, delayed transaction history, and item removal. The supplied bank adapter restricts upstream requests to Plaid Sandbox. Production requires a reviewed deployment change with separate credentials and verified account ownership. [Plaid production access](https://plaid.com/docs/quickstart/#request-production-access)
2. Request Equifax Consumer Engagement Suite enrollment, reports and monitoring for a consumer-facing budgeting app. Confirm fields, permitted use, retention, price and access to a test environment. Implement identity binding, event verification and revocation against the approved partner documentation. [Credit integration](credit-partner.md)
3. Confirm privacy disclosures, access control, account recovery and deletion, retention policy, encryption and incident response before accepting real personal data. Confirm the permitted use of data with each provider before sending it to an external AI service. The default planning engine can run without one.
4. Validate daily use with a small consenting group. Measure incorrect matches, missed bills, return handling, and occasions when the plan suggests more discretionary money than the household can safely use. Resolve these before offering paid access.

A bank match records evidence of cash leaving checking. Use a customer or creditor confirmation for a biller receipt or a current payoff balance.
