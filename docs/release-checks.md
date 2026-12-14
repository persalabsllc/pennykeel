# PennyKeel household release checks

## Repeatable checks

Use Node 24 and `npm ci`. Run `npm run verify` with `CHROMIUM_PATH` set to the installed browser. The browser tests start the standalone app on a loopback port with an in-memory database and reject external requests. Vercel runs the Node suites before the optional private setup check. The test process receives no production credentials. A failure stops the build. GitHub also runs the browser checks on pushes and pull requests.

| Scenario | What must stay true |
| --- | --- |
| [Shared plan](../tests/workspace.test.mjs) | An expired, mismatched or unreconciled snapshot cannot quote cash. Household midnight refreshes the date without advancing the bank observation. |
| [Mobile session](../tests/browser/journeys.mjs) | Today, Penney and Budget agree through a pending bill, posting, return, reload and sign-out. |
| [Credit tracking](../tests/browser/credit-entries.mjs) | Compare the same score model and bureau, preserve a zero balance, confirm disputed accounts before changing status and verify clearing after reload. |
| [Collection planning](../tests/browser/credit.mjs) | PennyKeel and Penney use one order. Adjusting the timeline leaves cash untouched. A linked bill reserves the payoff once. A second-tab dispute cancels eligibility. |
| [Optional payoff](../tests/credit-bills.test.mjs) | Stale terms, insufficient funds, account changes and duplicate submissions cannot add a new linked bill. |
| [Interrupted sessions](../tests/browser/refresh.mjs) | A draft survives balance expiry. A dropped reply recovers from a saved read. A second tab stops using an obsolete decision after an edit or sign-out. |
| [Bills and reserves](../tests/plan-integrity.test.mjs) | Partial and returned payments keep the correct reserve. A one-cent mismatch prevents a payment recommendation. |
| [Bank failures](../tests/bank-integrity.test.mjs) | New transaction evidence survives a balance failure. Incomplete history cannot fund advice. An old snapshot cannot overwrite newer evidence. |
| [Payroll](../tests/pay-integrity.test.mjs) | A same-day draw and commission remain separate deposits and count as one payday. No forecast funds spending. |
| [Penney](../tests/penney-integrity.test.mjs) | Past deposits, projected income and purchases stay distinct. Local follow-ups never replay an AI request. |

## Earlier pilot verification · December 13, 2026

The private pilot can test a full payday with these changes. Keep live billing disabled and payments in practice mode. Use fictional accounts for repeatable tests. The examples below are synthetic.

## What customers can check

| Area | How to verify | Expected result |
| --- | --- | --- |
| Today | Open a plan with two bills due today. | The first message shows both, the total reserved and a link to review them. A routine refresh has one status. An unusable balance pauses spending advice. |
| Pay | Save a Dec 15 estimate with a distinct Dec 1 deposit in a monthly history. Reload. | The amount is still visible. If prompted in Payday manager, confirm the checks are separate only when true. Pending, changed or newly arrived pay still requires review. |
| Penney | Ask about a $500 fish tank next month. Reply “18th”. Then give a total for incoming deposits. | Penney keeps the price and date separate from income, names what went into the forecast and leaves the saved budget alone. |
| Goals | Ask about a $4,000 vacation in six months. Review the draft under More → Goals & savings. | Tracking starts after saving. Optional protection reserves the share due from available allocations. A gap stays visible. Customers transfer funds themselves and record progress. |
| Bills | Partially pay a sample bill, match the remainder and simulate a return. Edit an older copy in another tab. | The returned amount goes back into reserves. Stale edits cannot erase a newer payment. Review or undo an incorrect assignment. |
| Account | Open More → Accounts & security. | Eligible accounts can download a budget, create a reset key before lockout and review deletion eligibility. A budget download excludes bank activity and credentials. Two-step recovery codes are separate. |

## Historical baseline

Run `npm test` with Node 24. All 490 tests passed. The baseline at `9b0b6f8` had 374 passing tests and missed several financial errors.

- [Cash safety](../tests/cash-safety.test.mjs) covers two separate $1,000 debits with $1,600 checking, one $1,000 bill and a $100 cushion. The old offer of $83.33 becomes $0 with a $500 gap. A known near-term shortfall also stops conflicting savings and spending suggestions.
- All 72 qualifying twice-monthly calendars in a 195-pair grid now agree on payday timing. Previously 15 agreed. An independent calculation checked daily low and closing balances for 1,000 seeded households in expected and stressed scenarios.
- [Penney](../tests/penney-scenarios.test.mjs) passed the 56 audit conversations locally, with a simulated outage and with a deliberately conflicting classification. The original baseline passed 35. Eleven expected results were recalculated and checked after a stricter pending reserve changed the sample amounts. These checks measure specific conversational outcomes, with no prediction about general AI accuracy.
- [Bank refresh](../tests/live-pilot.test.mjs) uses simulated provider data. A failed 2,500-transaction refresh withdraws old guidance. Retry makes a new read. A corrected deposit reopens review and partial updates keep payment evidence.
- Additional local browser checks covered 115 page and layout combinations in Chromium, including mobile, desktop, enlarged text, short viewports and empty plans. No horizontal page overflow or clipped control labels appeared in those checks. Separate disposable-account runs covered password reset, signing back in, JSON download and deletion.
- All 600 local reads across 12 fictional households returned the correct household. At 36 concurrent clients the 95th percentile was 159 ms. One of eight simultaneous edits succeeded and seven were asked to reload. Hosted capacity remains unmeasured.

## Operating limits and next decision

The daily job is scheduled at 18:00 UTC, outside the default quiet period in US states. Custom quiet hours can still defer delivery. The job can retire up to 50 eligible abandoned demo logins per run after seven days. See [account and retention limits](billing.md). Test subscriptions do not grant banking or AI access. Real sales need an eligibility check before checkout, service continuity when the 60-day review ends and tested cancellation.

Before opening a paid pilot, reconcile an actual paycheck, a bill and a return against the bank. Verify a real notification, refresh recovery, keyboard behavior in iPhone Safari and an opt-in AI exchange. Exercise hosted backup recovery and account closure on dedicated test records. Then evaluate whether households can answer what is due, what is protected and what they can spend without help across two pay cycles. Measure actual willingness to pay before offering a $5.99 plan.
