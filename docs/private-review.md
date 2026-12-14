# Private 60-day review

PennyKeel runs beside the household’s usual routine. It reads bank data and records recommendations. The household makes every payment, transfer and investment. The private review uses local cash-flow rules and forecasts. Automated checks never contact OpenAI. The review requests no credit reports and sends no emails. Keep normal bill reminders and bank alerts on.

## Optional chat and AI briefing

Ask **Penney** about your budget or a bill directly from **Today**. Your typed questions stay in that tab by default. The invited member can enable **More → AI privacy → Use OpenAI for chat**. Each typed question then shares its text, up to two previous questions already shared in this chat and your tone preference with OpenAI. Leave out credentials and private identifiers. PennyKeel calculates the figures locally. See [chat privacy and controls](decision-engine.md#ask-penney).

The separate **Include plan totals in chat** option is off by default. It adds a limited financial summary to typed questions. The summary excludes individual bills, transaction rows and saved goal names. Penney can still calculate answers with this option off.

The invited member can also request an **AI briefing** based on selected financial totals. Under **More → AI privacy**, keep **Ask each time** (the default), choose **Allow when I ask** to remember permission for this plan, or select **Off**. Remembering the choice never starts a request. The review works with AI off. A briefing cannot change the plan and does not enter the review history. See [AI briefing](decision-engine.md#ai-briefing) for the fields, limits and checks.

## Try it with fictional data

Use a sample household with a ready plan. Choose **More → 60-day review → Start practice review** and confirm. Open **More → Transactions** to simulate a pending payment, a posting or a return. Refresh in **60-day review** to record the change. Refreshes on one calendar day update a single entry and preserve the first valid forecast. Disconnecting the sample or erasing practice deletes the practice history. Temporary demo logins are unsuitable for a long test.

## Before real data

1. Use a permanent PennyKeel login. Enable two-step verification under **More → Accounts & security → Manage security**. Store the recovery codes privately. **More → Accounts & security → Live bank review → Single-person setup ID** contains the identifier for that login. End any practice review and disconnect sample or Sandbox accounts.
2. Check [Plaid Trial eligibility](https://support.plaid.com/hc/en-us/articles/39994173227159-What-is-the-Plaid-Trial-plan), review its terms and confirm access to the US institution, Transactions, Balance, Link and the Users API. If eligible, [apply in the Plaid Dashboard](https://dashboard.plaid.com/trial-plan). Each new production connection can consume a lifetime Trial slot, including a repeat link. Test with the [Sandbox](plaid.md) first.
3. Verify the deployed HTTPS origin, durable database, working authenticator enrollment and authenticated daily cron. A deployment should use its own database and secrets. Give production data access only to the production server. Never send bank credentials, keys or recovery codes through chat, commit them or expose them to browser code.
4. In Vercel, add the following production-only server variables. Keep the existing `PENNYKEEL_IDENTITY_KEY` intact. The production pilot ignores the Sandbox secrets. Redeploy production once the values are in place.

| Name | Required value |
| --- | --- |
| `PENNYKEEL_LIVE_MEMBER_ID` | The single enrolled member’s setup ID |
| `PENNYKEEL_LIVE_ORIGIN` | Exact site origin such as `https://pennykeel.vercel.app`, without a trailing slash |
| `PENNYKEEL_LIVE_KEY` | Independent 32-byte random key encoded as unpadded base64url. Generate privately using the command below. |
| `PLAID_PRODUCTION_CLIENT_ID` | Plaid client ID |
| `PLAID_PRODUCTION_SECRET` | Plaid Production secret |

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

5. Confirm that a second login cannot open production Link. On the enrolled login, use **More → Accounts & security → Live bank review** in your browser. Complete the bank's own sign-in. Share only the intended checking and savings accounts. The provider can return balances for every account shared at the bank. PennyKeel uses one selected USD checking account for bills, optional savings and up to 120 days of selected activity. Selection starts a separate plan with no sample bills. Setup expires 24 hours after linking. After account selection, PennyKeel loads bank data automatically while the app is visible. The daily scheduled check requires a separate review start.
6. Enter essential living costs, a cushion, the next expected payday, unpaid bills and outstanding checks. Confirm the actual available balance, pending charges, bank history and bill matches against the bank or biller. The bank may take time to prepare historical transactions. Use **More → Accounts & security → Start 60-day review** once everything is accurate. Day 1 requires a fresh, complete plan. The household time zone is fixed for the duration.

## What to measure

The daily job is scheduled for 18:00 UTC (1 PM Eastern standard time, 2 PM Eastern daylight time). The private review runs independently of the sample queue. Check deployment logs for successful cron requests and **More → 60-day review** for gaps. Opening the app also updates stale or missing data. A successful check can fill today's entry. A household can choose **Check now** to request an extra update. An outage can leave a missed day. PennyKeel never fills a past day with a later balance. After 15 minutes the current spending plan needs fresh data. A provider transaction update older than 48 hours, missing balance or incomplete history puts the live plan on hold.

**Check now** reads the available balance and imports the transactions Plaid has already received. It leaves Plaid’s paid on-demand transaction pull off. In **Transactions**, compare the newest transaction date, the time Plaid updated its feed and the time PennyKeel checked. Balances can change before deposits or debits appear. A check with unchanged activity leaves the list alone. When Plaid updates during a multi-account import, PennyKeel reads those transactions again once within the original time limit. A missing debit alone cannot confirm whether a bill was paid.

| When | Review |
| --- | --- |
| Day 1 | Compare balances and every known commitment. Record any missing reserve or double count. |
| First two paydays | Open **Budget → Payday manager**. Verify each new deposit, confirm the next expected date and compare the cash split with actual obligations. Flag a projected check counted as spendable, or a deposit counted twice. |
| Each week | Review missing days, holds, duplicate or missed bill matches, and the largest balance differences. Confirm the biller credited each payment. |
| Day 30 | Review the first month-end and recurring bill rollover. Record changes and dates before tuning the rules. |
| Day 60 | Compare first and second month results. Treat any unsafe allowance, missed essential bill or duplicate payment suggestion as a release blocker. |

The comparison uses the first valid projected close for each day and the next day’s first fresh available balance. Overnight activity can affect the difference. The average absolute difference measures the size of misses across valid pairs. There are at most 59 pairs. A recorded spending allowance is historical. Open **Today** and wait for current guidance before using a figure.

Saved paychecks and transactions stay visible while new data loads. If the bank corrects a recently posted paycheck, the app reopens the comparison so you can check the updated amount, date or payer. A partial import keeps earlier matches until a complete update arrives. To correct a manual assignment, open the bill and choose **Undo match**. If only the age of a complete snapshot prevents guidance, Forecast offers a labeled what-if preview. This preview cannot authorize spending or supply a daily forecast. Incomplete updates retry after 1, 2, 5 and then 15 minutes while the app is visible. Returning to the app rechecks the timer. Each automatic update rechecks the member, funding source, account and current data before it contacts the bank. It cannot enroll a member in a review or request an AI analysis.

## Alerts for the private review

If a transaction import times out or the service briefly fails, PennyKeel can retry the interrupted read once. This retry never repeats a paid balance check. If an update still fails, spending guidance pauses immediately. After a previously complete import, the first temporary failure while the app is open gives the normal one-minute retry a chance to finish before showing a connection alert. **Try again now** remains available.

Another failed refresh, a confirmed connection error or a failed scheduled check can alert immediately. After two days, a missing or stale checking balance or a persistently incomplete transaction history can also trigger a warning. If the app closes before retrying, the alert becomes eligible on the next check after 90 seconds. A successful refresh clears the warning. Each check still respects notification preferences and quiet hours.

Open the bell and choose **Preview** to see the lock screen message without sending anything. On iPhone, add the site to the Home Screen from Safari and launch from the new icon. Sign in, tap the bell, choose **Set up notifications**, then **Enable notifications** and allow the device prompt. **Send test** requests a single generic notification, even during quiet hours. Check delivery on the enrolled device. The pilot supports one device at a time.

Enabling push registers a signed Plaid callback at `/api/alerts/plaid` for the linked Item. The callback checks transaction updates and connection errors. It does not request an extra paid balance check. If a temporary outage interrupts a transaction callback, PennyKeel asks the provider to retry. A later scheduled check can also recover missed activity. Cash suggestions wait for a current balance from a regular review. If registration fails, the normal daily and in-app checks still work. Choose **Retry bank alerts** to retry registration.

Quiet hours default to 9 PM through 8 AM in the household time zone. The daily check falls outside these hours in all US states. The next eligible check reconsiders unread alerts and skips any that have resolved. Custom quiet hours that overlap the daily check can delay or prevent reminders if there are no other checks before they expire. Delivery depends on the bank, the push service and the device. Signing out keeps push on. Choose **Turn off** to revoke it. Ending the review also stops sends. The endpoint, signing keys and delivery status are stored in the encrypted private workspace. See the [notification roadmap](notification-roadmap.md) for test cases and future channels.

## Stop, retention and recovery

The private workspace is stored in an encrypted member-bound record, including its Plaid access token, plan, selected account balances, recent transaction cache, matches and review history. Account and transaction references use scoped hashes. No card or bank login is stored by PennyKeel. The app rejects a private record over 600,000 bytes. A refresh that exceeds this limit pauses spending guidance and keeps the previous history for reference. A successful smaller refresh restores the plan. If the history still exceeds the limit, review the account selection and the consequences of disconnecting before starting again.

At the end of day 60 bank reads stop. On the next working scheduled run PennyKeel requests removal at Plaid, drops the private plan and cached transactions, and keeps the encrypted summary for review until erased. **Stop and erase review** requests immediate disconnection and removes the report as well. This applies to PennyKeel's active records. Provider records and infrastructure backups have separate retention policies.

If removal fails, check **More → Accounts & security** and retry. The app keeps the revocation handle encrypted and disables further reads. Verify removal in the provider dashboard and bank authorizations. Do not remove or change the configuration or keys before confirming disconnection. If the original encryption key is unavailable, the app can lock the record but needs that key restored for provider cleanup. If cron stops, restore it or disconnect manually. If the bank authorizes access but Link fails before the app can confirm enrollment, check the authorization at the bank and in Plaid before linking again.

Run `npm test` on Node 24 before each release. The integration tests simulate Plaid with a local database and real MFA logic. A real connection, institution-specific OAuth, transaction timing, production cleanup and the accuracy of advice still need supervised verification before broader use.

## Deployment check

Include `[check-pilot]` in a production commit message to check the configured site, key format and separation, MFA eligibility for the invited member and Plaid production authentication. The Vercel build prints only the status of these checks. It performs a read-only eligibility query and one Plaid institution directory request. Ordinary releases and previews skip these calls. Inspect the readiness results before trying Link. The check does not start a session, connect an institution, fetch financial activity or authorize enrollment. A successful directory request does not guarantee bank-specific OAuth or product eligibility.
