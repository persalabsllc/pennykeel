# Recurring payments · future design

PennyKeel is read-only. Monthly bills create separate register entries. Today, “scheduled”, “issued” and “submitted” record what the member reports. Saving a bill, connecting a bank or requesting a briefing never authorizes a payment.

## Before sending

1. Obtain separate, revocable approval for each mortgage, rent, car or insurance schedule. Confirm the payee, funding account, amount or cap, frequency, start and end dates, delivery lead time and cancellation cutoff. Show the next submission and due dates in local time.
2. Require fresh approval for changed terms. Pause for an unverified statement, an amount above the cap, a possible duplicate or an existing autopay arrangement.
3. Recheck authorization, current bank data and funds immediately before submitting. Protect other bills, essentials and the checking cushion. Count this bill once. Exclude expected income until it posts. If a check fails, pause and explain why.
4. Save one durable attempt per household, schedule and billing occurrence before sending. Reuse its idempotency key across retries. If the outcome is unknown, keep the reserve and look up the attempt before considering another submission.

## What the member sees

Show a message like this in the signed-in briefing only after the payment service accepts the instruction and PennyKeel saves its receipt.

> Good morning! Your $1,200.55 mortgage payment was submitted. I’ve already accounted for it in your budget. I’ll watch for the debit to post to checking.

Keep the existing reserve until checking reflects the debit. Replace a pending match with its posted transaction. Never subtract the payment again. A partial posting leaves the remainder reserved. Report **posted to checking** on a bank match and **credited by the biller** only with separate biller evidence. Keep lock-screen alerts generic.

Stopping a schedule blocks future submissions. Track cancellation of any accepted payment separately until confirmed. On failure, return or ambiguous matching, flag the bill for review and reserve the outstanding obligation. Never resend automatically after a return.

## Release checks

Simulate month-end dates, concurrent workers, lost responses, replayed events, revoked approval, insufficient cash and cancellation during submission. Verify one submission, one budget deduction, accurate status through pending, posting and reversal, and no claim of payment based on a model response or manual entry.
