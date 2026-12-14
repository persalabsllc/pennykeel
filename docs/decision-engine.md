# Planning rules

A household selects one checking account and its relevant savings accounts. Upcoming income is an estimate until a deposit is observed. The service calculates in integer US cents using the household's local calendar.

## Recommendations

PennyKeel reserves outstanding bills, essential living costs and the checking cushion through the later of month-end or three calendar days after the next expected payday. It counts outstanding checks immediately and leaves out amounts already reflected in the checking balance. The monthly fun-money budget includes spending already identified this month. The spendable amount through payday is the nearer-term figure. Savings balances inform the split between building reserves and setting money aside for investing.

Each bill has a due date, amount and funding source. Repeating monthly bills create a separate occurrence per month. The customer can correct amounts or dates and review uncertain matches. A pending observation can indicate an in-progress payment. A complete posted match settles the bank-side occurrence. A partial match leaves a balance, and a return or ambiguous match can put the occurrence back into review. The bank observation does not establish when a creditor credited the account.

Show the observed balance and report times. Missing inputs or stale financial data can put a recommendation on hold. An unverified collection prompts a check with the creditor. A debt payoff recommendation depends on a verified figure and cash remaining after commitments. A reported balance can describe an older statement.

## One household snapshot

The client asks for `GET /api/state?include=workspace` with its signed-in member header. The server returns the decision and the selected public bank feed used to compute it, along with the review status. The private book, provider access and credentials stay on the server. The original lightweight endpoints remain available.

Before giving advice, the planner checks checking funds plus any shortfall against the reserves and allocations, then checks the daily calendar through the protection date. It excludes forecast income from those checks. A failed check clears payment recommendations, optional allocations and spending guidance. A partial payment keeps the unpaid balance reserved and requires verification. Essential bills that cannot all be covered are flagged for review together.

The browser uses `spendingStatus` to distinguish a stale bank reading from a payday, credit, setup or allocation issue. It expires the displayed decision after the remaining bank lifetime or at household midnight. Other tabs receive a change signal without account data and reload under their own session. A saved-plan reload does not request a new bank balance. A lost response never causes an automatic replay of a user edit.

## Payday manager

The first complete checking import establishes a baseline. During the private review, successful manual and scheduled refreshes compare likely posted payroll against the last complete reading. A recent check can prompt a review if it posted within the last seven days and no more than three days before the previous complete reading. Incomplete history never advances the baseline. Pending deposits, transfers and likely reversals are excluded. A later bank correction can remove a notice.

The manager groups likely checks by employer and shows amounts and dates separately for each. A stable interval over at least three checks may suggest a future date. The user confirms the next expected date across jobs. An estimate from a previous employer can be ignored. The forecast has stricter requirements for projecting repeated pay, including a consistent transaction description.

New payroll pauses the allowance and optional set-asides. Confirming the next date acknowledges the displayed deposits and recalculates from available checking without adding those deposits again. A separate early-pay or data-quality hold can still apply. Testing a low or median amount sends a single hypothetical check to the browser's forecast. It never updates income, sends a payment, or changes the review period.

## Savings timelines during bank updates

“How many months until I have $10,000 saved?” works in this tab even during a bank update. A timeline uses an explicit starting amount or the current selected savings outside other goals. Without a verified starting point it illustrates a zero start. A recurring rate can come from the member or the existing 90-day stress test. Otherwise Penney compares clearly labeled example rates. For a deadline in whole months, required contributions round up to the cent. This calculation never updates goals, authorizes a transfer or releases checking funds.

The latest continuous savings discussion can survive a refresh of the same account. Only user inputs carry forward, and all figures are recalculated. Questions waiting for checking are re-evaluated in order on the device when the matching update arrives. A typed purchase price and date can carry forward on the same account with unchanged sharing permissions. Previous decisions, hypothetical income and AI responses expire. A dropped update response triggers a read of the saved workspace before another bank request. Balance and payment checks still require current matching information.

## Pay ranges from recent deposits

Budget, Penney and Payday manager use up to 120 calendar dates of posted payroll ending today. The start is limited to the earliest observed activity in the selected checking account. Payroll must match the reconciled report by ID, date and amount. Transfers, pending credits, unrelated deposits and reversals stay out. Draws and commissions can both count. Split checks on one date count as a single payday. Past employers may still affect the range, especially during a job change.

Penney ranks overlapping complete one-month totals, including quiet periods, and interpolates the 25th, 50th and 75th percentiles to the nearest cent. These are conservative, typical and optimistic scenarios. They describe observed variation and carry no guarantee. At least two pay dates and seven complete window end dates are required. For a specific period of 28–90 days, the same calculation uses windows of that length. Per-payday ranges require at least three pay dates.

Next month's income is separate from the change in checking through the same date next month. A comparison starts with the cash plan's opening amount, subtracts bills and essentials and adds each scenario total once. Saved and calendar pay are never added on top. A user-supplied trial total replaces the assumption. A purchase without dated pay can show a closing range after subtracting the price and protected goals. None of these estimates establishes an intraday minimum or approves spending.

The calculation runs locally with the existing synchronized data. It cannot increase spending limits or savings, fund bills, edit income or send payroll history to chat. Recognized pending payroll pauses cash guidance even if a bank includes it in available checking. New posted payroll still goes through the usual review.

## Forecast and purchase simulation

Each forecast starts today in the household's time zone and covers 90 days. It includes one-time and monthly bills, respects skipped and rescheduled months, and rounds up cumulative essential costs to whole cents. The forecast generates missing future occurrences in memory. A bill due on payday reduces the daily low before that day's pay arrives.

PennyKeel looks for at least three recent posted payroll deposits from one payer in up to 120 days of checking history. It uses a median amount, a recognizable cadence and the household's next payday. Amounts and timing can vary. The app omits automatic estimates when payroll history is ambiguous or stale. A possible early paycheck pauses extras pending review. The forecast, payday preview and stress test use the same two calendar dates for a recognized twice-monthly pattern. They allow for shorter months. The projection does not adjust for holidays.

For a usable pattern, the first stress-test paycheck arrives three calendar days late at 75% of its usual amount, rounded down. Later checks stay on schedule. The lowest stressed balance above the cushion can lower the cash available to divide among goals. It can never increase the near-term cap. A saved estimate can also tighten the limit if its stress case through the following payday exposes a smaller margin. Without either source the plan uses the near-term reserve. Missing or stale checking information puts the forecast on hold.

The customer can also model skipping one check or all deposits. A test purchase comes out once on the selected date, before any same-day deposit. Purchase tests protect currently funded goals on day one. When you include all suggested set-asides, the calculation deducts only the remaining amount. Changes on the Forecast screen are temporary, stay in the browser and reset on navigation or refresh. They never change the ledger, send data to the optional model or create a payment instruction.

## Personal plan and paycheck preview

Under **More → About me**, save each section separately. Profile notes appear as reminders in PennyKeel. Enter amounts in Bills or Essentials for them to affect the budget. The three essentials amounts replace the previous combined living expense for the same number of days. Each preview prorates the existing total and allocates rounding pennies across categories so they add up exactly.

**Income** records an estimate of net pay on one date. Enter the draw, commission and other pay expected that day, optional bounds and the following payday. A manual estimate disables automatic income projections. During a job change or irregular pay, historical checks remain visible, but PennyKeel waits for an estimate. Otherwise a single reliable payroll pattern that agrees with the saved date can supply the estimate. Existing early-pay checks and conservative limits on current funds remain in effect.

The preview starts with current checking after outstanding debits and runs through the following payday’s expenses. It credits the expected check once, after that day’s expenses. The following check is excluded. The alternative scenario delays pay three days and uses the smaller of 75% of expected pay or a user-entered low estimate. No pay is counted if the delay extends beyond the window. A possible deposit match pauses the preview. Changing checking accounts, changing the payday outside Income or confirming new pay clears the estimate. A late split deposit or correction can keep an unchanged following estimate when the entire review matches one earlier payday from the same payer, more than three days before the saved date. Estimates never add to the current allowance. A date or budget change recalculates what needs protection.

**Confirm next payday** normally saves just the date. If a saved estimate falls close to an older deposit, you may be able to confirm they cover separate pay periods. Verify the earlier check first. This does not bypass a pending credit, a new payroll match, or a changed bank feed. To carry a check into other forecasts, open **Income** and choose **Save estimate**. You can start with a single check from Forecast, from Penney, or from **Import paycheck** in Payday manager. The file picker reads the amount and dates on your device. Review both dates and the net amount before saving. The original file stays on your device.

The paycheck JSON format uses four fields. Use `format` set to `pennykeel-paycheck-v1`, `date` and `followingDate` as calendar dates in `YYYY-MM-DD` format, and `netCents` as a positive integer. An earlier Payday Desk v1 bill review can also supply one expected amount. If its payroll date is blank, the review uses your saved next payday. The import skips bills and notes. A different saved payday, an existing estimate, or posted pay awaiting review prevents a new import.

If you open Income from the latest purchase question and save an estimate for the expected day, Penney runs that calculation again on your device. A total across several deposits stays in the simulation. The following payday identifies where the known estimate ends, so Penney can flag any missing later income.

Open **More → Payment practice** to try [scheduled payments](scheduled-payments.md) with fictional payees and a separate practice balance. PennyKeel cannot submit real payments.

## Checking in between paydays

**Breathing room** compares current checking with days 30, 60 and 90, counting today as day one. The chart shows daily lows before deposits and closing balances after deposits. Try the late and smaller check or remove all future deposits. The essentials section uses current funds through the first payday, after protected bills and the cushion. A gap against the cushion can exist even when checking stays positive.

**Payday manager** shows the payday report card. It keeps the earlier estimate when a newly identified live payroll deposit needs review. A draw and commission can appear as separate deposits. Amount and timing comparisons require a consistent payer within three days of the estimate. Check transactions if an expected deposit has no match or a prior match changed. Confirming the next payday never adds posted income to checking a second time.

**Goals & savings** tracks the checking cushion, a starter emergency fund and months of expenses. The initial targets of $1,000 and three months are editable. Savings milestones use the same pool, less the savings you marked for other goals. A month of costs uses the highest of three 30-day blocks. Estimated reserve dates require current savings and consistent payroll that can withstand the late and smaller scenario. Dates stop at 90 days.

You can plan a longer savings goal using a target amount, a deadline and the amount already saved. The monthly pace uses calendar months and rounds up to the cent. Review and save changes yourself, including any money you set aside. The default tracks progress only. If you turn on **Protect this goal in my budget**, the first monthly share is due now. Another share accrues on each monthly anniversary, with the balance due on the target date. Money recorded as saved offsets the schedule. Changing the amount or deadline recalculates the schedule. The calculation funds earlier deadlines first, using suggested savings, then suggested investments, then extras. It displays the gap if those funds are insufficient. You still make every transfer yourself.

## Ask Penney

On **Today**, type a question or open the **Penney** tab. The browser uses the same checking account, bill matches and plan as the other views. Try “Can I spend $40?” followed by “What if pay is late?” or ask about a bill by name. Open the linked bill to inspect its bank evidence. A posted debit does not prove the biller credited the payment.

Try “Can I buy a $200 bike next month?” and reply “I was thinking around the 15th.” Penney keeps the month and price from the question. Penney checks the balance before and after the purchase, including projected bills and essentials. It flags earlier dips separately. If pay is missing, a take-home amount in reply tests a single check. **See this forecast** opens the same scenario. **Review pay estimate** lets you check the amount, add the following payday and explicitly save the estimate. Only saved or eligible detected pay appears in Budget. Forecast income never increases today’s spending limit.

You can also give a total such as “I expect $3,000 in deposits by the 15th.” Penney keeps the purchase price separate and tests the total once, after that day’s expenses. The total replaces all projected pay in this simulation so income is counted only once. Earlier bills can still leave a gap. Open **See this forecast** to adjust the date or **Reset simulation** to restore the usual schedule. The estimate stays out of your saved plan.

Try “Will I be better off this time next month? I’m worried about gas.” Penney checks the same calendar date next month and can test a revised take-home total. “How much can I spend this weekend?” uses the remaining funded allowance. If the weekend extends beyond this pay period, check again after payday. Ask about rent, electricity and phone together to see which entries need attention. Confirm service deadlines with each provider.

“I want a $4,000 vacation in six months” prepares a draft. Follow up with “I’ve already saved $500” or “What about eight months instead?” Use **Review goal** to check the details before saving. Ask “How much should I put aside each payday?” and supply the pay frequency or remaining check count if needed. Penney distinguishes a target contribution from money available today. Ask “How much can I save?” to compare the current savings suggestion with the pace needed for your goals.

Questions stay in this tab by default. **More → AI privacy → Use OpenAI for chat → Save preference** enables interpretation for typed messages on the selected plan. Briefing permission alone leaves chat local. When enabled, OpenAI receives the question, up to two earlier shared questions from that conversation and the preferred tone. Anything in those messages can be shared, so leave out passwords, account numbers and private identifiers. Quick suggestions and supported savings timeline calculations stay local.

**Include plan totals in chat** is a separate opt-in. It lets the server add a limited summary of balances, planned costs, allowances, dates, plan focus, estimated pay and forecast risks to help select calculations. This summary excludes transaction rows, individual bills, saved goal names, personal notes and login details. Existing permissions leave this option off. Clear it and save to continue using chat without the summary.

OpenAI helps distinguish a price change, a date correction and an income estimate. It can also select a greeting or clarification. PennyKeel still computes the answer and looks up bank evidence. Each request uses the Responses API with `store: false` and may use API credits. After 40 attempts an hour or if the provider is unavailable, Penney can answer supported questions locally. Clearing the conversation or changing chat permission resets this tab’s context. A plan reload clears shared history and past cash decisions. Clear the checkbox and save to stop chat sharing. **Off** disables both chat sharing and briefings.

## AI briefing

The invited member can select **My briefing** on **Today** or **Penney** when the plan is current. The briefing explains the plan and suggests an item to check. It cannot edit a bill, change a spending limit or move money.

Choose a setting under **More → AI privacy**.

| Setting | When OpenAI receives data |
| --- | --- |
| Ask each time | The default. Confirm sharing for a single briefing. |
| Allow when I ask | PennyKeel remembers permission for future briefings you request for this plan. |
| Off | PennyKeel blocks OpenAI requests. Local questions and forecasts remain available. |

Changing the setting, asking a local question, signing in, refreshing the bank or running a scheduled check never calls OpenAI. The server checks the signed-in member, selected accounts, approved fields, current plan and data freshness for each request. Changing the account selection or reconnecting a bank requires a fresh opt-in. Live review preferences are stored inside the encrypted review. Switch to **Off** to block further requests. A request already sent cannot be withdrawn. If the plan or permission changes while a response is pending, PennyKeel discards it.

For a briefing, the server sends the selected focus, dates, goal, briefing style, checking balance, reserves, living costs, cushion, pending debit total, shortfall, remaining allowances, suggested savings and forecast risk. When available, the paycheck preview adds estimated take-home pay, bills, gas and grocery totals, dates and the smaller late-paycheck scenario. These are sensitive financial figures. The briefing excludes the conversation, nickname, employers, pay labels, commute, notes, identifiers, credentials, individual bills, bill counts, transaction history, credit reports and unsaved forecast experiments.

The request uses the Responses API with `store: false`. [OpenAI's data controls](https://developers.openai.com/api/docs/guides/your-data) describe provider retention. PennyKeel supplies the figures and dates directly from the plan. OpenAI chooses an explanation from applicable facts and suggests one check. A timeout, invalid response or hourly limit can trigger a local **Plan summary**. This does not retry the request or change the plan. PennyKeel logs the failure category without recording the request, response or financial data.

When expanding the recipient, purpose or shared fields, update the disclosure and increment `sharingPolicy` in `src/analyst.mjs`. This invalidates older permissions. Keep the field checks in `tests/api.test.mjs` aligned with the approved disclosure.

### Set up on Vercel

1. Use the existing invited account's `PENNYKEEL_LIVE_MEMBER_ID` from [private review setup](private-review.md). This limits paid calls to that member, including when using sample balances. The disposable demo always runs without AI.
2. Use a dedicated [OpenAI project](https://platform.openai.com/settings/organization/projects) and a key that can create Responses. Review billing controls. Set `OPENAI_API_KEY` as a sensitive Production variable in [PennyKeel settings](https://vercel.com/persa-labs/pennykeel/settings/environment-variables). The default is [gpt-5.4-mini](https://developers.openai.com/api/docs/models/gpt-5.4-mini). An optional `OPENAI_MODEL` override must support strict structured output on the Responses API. Redeploy after changing settings.
3. On the invited login with a current plan, open **Today → My briefing**. Confirm the source and sharing notice before requesting the briefing. Check that the bill decisions and spending allowance stay the same. The server accepts up to six briefing attempts per clock hour. Requests can use API credits even if the response is discarded.

Run `npm test` to exercise the flow with simulated providers. The tests need no project key and never send bank information to OpenAI.
