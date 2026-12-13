# Planning rules

A household selects one checking account and its relevant savings accounts. Upcoming income is an estimate until a deposit is observed. The service calculates in integer US cents using the household's local calendar.

## Recommendations

PennyKeel reserves outstanding bills, essential living costs and the checking cushion through the later of month-end or three calendar days after the next expected payday. It counts outstanding checks immediately and leaves out amounts already reflected in the checking balance. The monthly fun-money budget includes spending already identified this month. The spendable amount through payday is the nearer-term figure. Savings balances inform the split between building reserves and setting money aside for investing.

Each bill has a due date, amount and funding source. Repeating monthly bills create a separate occurrence per month. The customer can correct amounts or dates and review uncertain matches. A pending observation can indicate an in-progress payment. A complete posted match settles the bank-side occurrence. A partial match leaves a balance, and a return or ambiguous match can put the occurrence back into review. The bank observation does not establish when a creditor credited the account.

Show the observed balance and report times. Missing inputs or stale financial data can put a recommendation on hold. An unverified collection prompts a check with the creditor. A debt payoff recommendation depends on a verified figure and cash remaining after commitments. A reported balance can describe an older statement.

## Payday manager

The first complete checking import establishes a baseline. During the private review, successful manual and scheduled refreshes compare likely posted payroll against the last complete reading. A recent check can prompt a review if it posted within the last seven days and no more than three days before the previous complete reading. Incomplete history never advances the baseline. Pending deposits, transfers and likely reversals are excluded. A later bank correction can remove a notice.

The manager groups likely checks by employer and shows amounts and dates separately for each. A stable interval over at least three checks may suggest a future date. The user confirms the next expected date across jobs. An estimate from a previous employer can be ignored. The forecast has stricter requirements for projecting repeated pay, including a consistent transaction description.

New payroll pauses the allowance and optional set-asides. Confirming the next date acknowledges the displayed deposits and recalculates from available checking without adding those deposits again. A separate early-pay or data-quality hold can still apply. Testing a low or median amount sends a single hypothetical check to the browser's forecast. It never updates income, sends a payment, or changes the review period.

## Forecast and purchase simulation

Each forecast starts today in the household's time zone and covers 90 days. It includes one-time and monthly bills, respects skipped and rescheduled months, and rounds up cumulative essential costs to whole cents. The forecast generates missing future occurrences in memory. A bill due on payday reduces the daily low before that day's pay arrives.

PennyKeel looks for at least three recent posted payroll deposits from one payer in up to 120 days of checking history. It uses a median amount, a recognizable cadence and the household's next payday. Amounts and timing can vary. The app omits automatic estimates when payroll history is ambiguous or stale. A possible early paycheck pauses extras pending a new payday. Twice-monthly dates are approximate, and the projection does not adjust for holidays.

For a usable pattern, the first stress-test paycheck arrives three calendar days late at 75% of its usual amount, rounded down. Later checks stay on schedule. The lowest stressed balance above the cushion can lower the cash available to divide among goals. It can never increase the near-term cap. Without a pattern the plan uses the near-term reserve only. Missing or stale checking information puts the forecast on hold.

The customer can also model skipping one check or all deposits. A purchase or set-aside simulation subtracts money on day one. Changes on the Forecast screen are temporary, stay in the browser and reset on navigation or refresh. They never change the ledger, send data to the optional model or create a payment instruction.

## Additional model review

PennyKeel calculates bills, reserves and allowances in integer cents. The optional model reviews the timing of funded bills. It can defer a bill within those bounds. The input contains dates, amounts, savings balances, goals and anonymous bill indexes. Contact details, passwords and bank credentials stay out of the request. The planner displays which engine ran.

### Enable AI review on Vercel

1. Create a dedicated PennyKeel API project, set its spending limit, and issue a project key with permission to create Responses. [OpenAI project settings](https://platform.openai.com/settings/organization/projects) · [API keys](https://platform.openai.com/api-keys)
2. Enter the key directly as a sensitive Production environment variable named `OPENAI_API_KEY`. The default model is `gpt-5.4-mini`. To use another model that supports the Responses API with strict JSON Schema, set `OPENAI_MODEL` alongside the key. [PennyKeel environment settings](https://vercel.com/persa-labs/pennykeel/settings/environment-variables) · [Model reference](https://developers.openai.com/api/docs/models/gpt-5.4-mini)
3. Redeploy after saving the variables. Sign in to a personal PennyKeel account, select a sample or linked planning account and refresh a plan with a funded upcoming bill. Check the plan's engine status. On-demand and scheduled reviews for eligible personal accounts can use API credits. One-click disposable demo households always use the local cash-flow rules.

The model call runs on the server with `store: false`. The application validates the response and applies the same cash bounds after the call. If the service is unavailable, funded bills under review can be deferred and the plan reports that status.
