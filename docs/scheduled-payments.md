# Scheduled payments

PennyKeel is read-only. Monthly bills create separate register entries. Today, “scheduled”, “issued” and “submitted” record what the member reports. Saving a bill, connecting a bank or requesting a briefing never authorizes a payment.

## Payment practice

Open **More → Payment practice** or **Bills → Payment practice**. This is a simulation, including when a live bank is connected. No lender, landlord or bank receives a payment. Practice never reads the member’s bank data or modifies their cash plan.

1. Choose a fictional mortgage, rent, car or insurance bill. Select one submission or three monthly submissions. Choose a first day up to 30 days ahead in Eastern time. A monthly series returns to its original day after a short month.
2. Review the fixed amount, recipient, first submission and frequency. Approve the fictional schedule explicitly. Practice reserves the whole series up front. It protects $850 for essentials and a cushion. A stopped payment still represents a bill.
3. Tap **Jump to** to advance to the next event, or wait for the daily check. Each sample bill is due two days after its submission date. A sample submission becomes pending on day one, posts on day two, and receives separate biller confirmation on day three. Posting decreases checking and releases the same amount from reserves.
4. Stop future payments before submission or simulate a return after posting. A return restores the reserve and stops future submissions. **Reset practice** clears this fictional history. It has no effect on connected accounts.

The server keeps only the self-contained simulation in the household’s `paymentPractice` namespace. Its API accepts a fixed set of commands at `/api/autopay/practice`. No payment-account or destination details can be supplied by the browser. Each fictional bill can be scheduled once per run. Signed terms bind the member, run, payee, amount, practice account and calendar. The scheduler claims a due occurrence with a conditional write before handing it to the fictional processor. Concurrent requests compete for the same claim. Missing or invalid receipts trigger lookup and hold the reserve. A missed cutoff pauses the series. The scheduler visits up to eight due simulations per tick. Opening a simulation also checks overdue events.

`src/autopay.mjs` accepts an injected sandbox processor for failure tests. Its mock signing key lives in the simulation and is **only** a fixture. It cannot establish real bank, biller or person identity. No environment setting enables money movement. See `tests/autopay.test.mjs` for the calendar, authorization, race, replay, hold and reconciliation cases.

## Before enabling live payments

Production still needs a provider that accepts this use case and supports the intended payees, verified funding and recipient connections, explicit payment authorization separate from the planning permission, cancellation controls, an independent settlement and returns feed, and a production audit ledger. No current provider key or read-only connection supplies these capabilities in the application.

### Before sending

1. Obtain separate, revocable approval for each mortgage, rent, car or insurance schedule. Confirm the payee, funding account, amount or cap, frequency, start and end dates, delivery lead time and cancellation cutoff. Show the next submission and due dates in local time.
2. Require fresh approval for changed terms. Pause for an unverified statement, an amount above the cap, a possible duplicate or an existing autopay arrangement.
3. Recheck authorization, current bank data and funds immediately before submitting. Protect other bills, essentials and the checking cushion. Count this bill once. Exclude expected income until it posts. If a check fails, pause and explain why.
4. Save one durable attempt per household, schedule and billing occurrence before sending. Reuse its idempotency key across retries. If the outcome is unknown, keep the reserve and look up the attempt before considering another submission.

### What the member would see

Show a message like this in the signed-in briefing only after the payment service accepts the instruction and PennyKeel saves its receipt.

> Good morning! Your $1,200.55 mortgage payment was submitted. I’ve already accounted for it in your budget. I’ll watch for the debit to post to checking.

Keep the existing reserve until checking reflects the debit. Replace a pending match with its posted transaction. Never subtract the payment again. A partial posting leaves the remainder reserved. Report **posted to checking** on a bank match and **credited by the biller** only with separate biller evidence. Keep lock-screen alerts generic.

Stopping a schedule blocks future submissions. Track cancellation of any accepted payment separately until confirmed. On failure, return or ambiguous matching, flag the bill for review and reserve the outstanding obligation. Never resend automatically after a return.

### Release checks

Simulate month-end dates, concurrent workers, lost responses, replayed events, revoked approval, insufficient cash and cancellation during submission. Verify one submission, one budget deduction, accurate status through pending, posting and reversal, and no claim of payment based on a model response or manual entry.
