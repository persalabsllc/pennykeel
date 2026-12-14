# PennyKeel

PennyKeel gives each household a read-only cash-flow plan. Customers choose a checking account, identify savings, confirm their next payday and enter or confirm bills. The plan recommends what to pay, protects essentials and a checking cushion, and shows how much the household can spend, save or set aside for investing. Customers make payments in their usual bank or biller app. PennyKeel compares subsequent bank activity with the corresponding bill occurrence.

## Run the application

Use Node.js 24 or later. The standalone service uses the built-in SQLite driver and has no npm dependencies.

```sh
npm start
```

Open the local address printed by the server. Choose the sample household to explore a fictional account, or create an account to start with an empty household. The demo works without credentials or a paid AI account. Use a loopback address or HTTPS for the secure session cookie.

```sh
npm test
```

The default SQLite database is `data/pennykeel.sqlite`. An upgrade will use an existing `data/daybook.sqlite` when the new path does not exist. The server accepts `PENNYKEEL_DB`, `PENNYKEEL_ORIGIN`, `PORT` and `HOST`, and recognizes the earlier database and origin variables. Supply secrets only in the server environment.

Run `npm ci` with Node 24 before testing. `npm test` runs the local Node suites. `npm run verify` also runs browser journeys with a temporary database and fictional households. Set `CHROMIUM_PATH` to a local Chrome or Chromium executable if it is outside `/usr/bin/chromium`. See the [household release checks](docs/release-checks.md) for failure cases and live verification steps.

## What to try

1. Open a sample household. **Today** shows the spending estimate through payday, the balance timestamp and what needs attention. Open **Full cash plan** to see how PennyKeel calculated the estimate.
2. Ask **Penney** “Can I spend $40?” and follow up with “What if pay is late?” Try “Did Housing clear?” using a bill from the register. Questions use the current plan in your browser. No API key is needed.
3. In **Bills**, inspect a suggested recurring bill and confirm the payee, due date and amount. Use a fictional bank event to observe a pending debit, a posted payment or a return. Check the monthly bill and activity views after each change.
4. In a fresh sample household, open **Today → Credit → Load example**. Try a utilization target, open **View payoff plan** and change the monthly amount. Ask Penney which collection comes first. Verify that checking and the spending allowance stay unchanged. **Plan in Bills** opens an unpaid, one-time draft when the full amount fits. The separate fictional monitor remains under **Explore sample credit monitor**.
5. For an integration test, configure the Plaid Sandbox secrets and connect test accounts under **More → Accounts & security**. Select a checking account and approve the planning inputs. Activity loads automatically. The sample and Plaid connections have separate sources.
6. Open **Budget** to see current checking, the through-payday allowance and the projected amount above or below the cushion. When enough payroll history is available, Budget and Payday manager show the same conservative, typical and optimistic monthly ranges. If pay is missing, use **Plan paycheck**. In **90-day forecast**, try a purchase on a future date and compare a typical paycheck with a smaller late check, a missed check or no deposits. Tap the chart or move the slider to see each day's math. Forecast edits are temporary and never initiate payments.

## Integrations

| Area | Included in this release |
| --- | --- |
| 60-day review | Practice with a sample household or configure a single invited account for an opt-in, read-only review. See [Private review setup and checks](docs/private-review.md). |
| Alerts | Open the bell for current reminders and cash-flow warnings. Choose categories and quiet hours, preview a generic lock screen message or opt into push during a private review. [Notification roadmap](docs/notification-roadmap.md) covers future SMS, email and native apps. |
| Bank data | Optional Plaid Sandbox Link, balance reads, transaction sync, pending-to-posted updates, returns, monthly matches and recurring-bill suggestions. See [Plaid setup](docs/plaid.md). |
| Spending | Review posted spending for the current and two preceding calendar months. Expand a category for the underlying charges and refunds. Subscriptions shows likely monthly services separately from other recurring charges. Estimates never create bills without confirmation. |
| Payday manager | Open **Budget → Payday manager** to review likely posted pay by source and confirm the next expected date. During a live review, newly detected pay pauses extras until reviewed. Test one low or median check in Forecast without changing actual funding. |
| Planning | Integer-cent reserve checks, payroll pattern detection, a 90-day cash forecast and temporary purchase simulations. See [Planning rules](docs/decision-engine.md). |
| Payments | **More → Payment practice** simulates recurring mortgage, rent, car and insurance payments with a fictional checking account. It cannot send money or change your household plan. See [Scheduled payments](docs/scheduled-payments.md). |
| Credit | Enter scores, card limits, balances and collections by hand. Compare like scores and model a payoff sequence. A separate opt-in monitor simulates a bureau connection. [How the tracker works and credit partner requirements](docs/credit-partner.md). |
| Penney and AI briefings | The invited member can enable OpenAI for typed chat separately from plan briefings. Both are optional. See [chat privacy](docs/decision-engine.md#ask-penney) and [briefing settings](docs/decision-engine.md#ai-briefing). |
| Account billing | Optional Stripe test-mode billing infrastructure. See [Test configuration](docs/billing.md). |
| Deployment | Local SQLite server and a Cloudflare Worker entry point with D1. See [Pilot and deployment](docs/production.md). |

The packaged app has read access only. The private preview uses fictional data until test providers are configured. Handling real customer records requires the bank and credit onboarding described in the pilot notes.

## Account security

Personal accounts can save a full name, phone number and US mailing address under **More → Accounts & security**. The fields are optional. The contact profile is separate from the budget, credit-report enrollment and model inputs. Choose **Manage security** to enable two-step sign-in with an authenticator app. Save the one-time recovery codes somewhere you can reach if you lose your authenticator.

Set `PENNYKEEL_IDENTITY_KEY` as a server secret to enable encrypted account settings. Use 32 cryptographically random bytes, encoded as unpadded base64url. Keep this value stable across restarts and releases.

## Run on Vercel

The repository's `main` branch is the production source. Run `npm ci` and `npm test` using Node 24. Vercel serves `public/` and routes `/api/*` to a Node function. The function uses a separate persistent SQL database across deployments. Personal financial data, database files and secrets do not belong in Git.

The hosted pilot uses a dedicated D1 database. The Vercel project stores the database service credentials and a cron secret in its production environment. Customers sign into PennyKeel to open their own workspace. The sample household works without third-party credentials. The default Plaid connection uses Sandbox. The separate [private bank review](docs/private-review.md) stays disabled without explicit production configuration and enrollment. Credit monitoring uses fictional records pending partner approval.

See [Vercel deployment and storage](docs/vercel.md) to rebuild this setup, rotate credentials or choose an independent SQL provider.
