# Planning rules

A household selects one checking account and its relevant savings accounts. Upcoming income is an estimate until a deposit is observed. The service calculates in integer US cents using the household's local calendar.

## Recommendations

PennyKeel reserves outstanding bills, essential living costs and the checking cushion before suggesting discretionary amounts. It compares the time through payday and the remaining calendar month. The monthly fun-money budget includes spending already identified this month. The spendable amount through payday is the nearer-term figure. Savings balances inform the split between building reserves and setting money aside for investing.

Each bill has a due date, amount and funding source. Repeating monthly bills create a separate occurrence per month. The customer can correct amounts or dates and review uncertain matches. A pending observation can indicate an in-progress payment. A complete posted match settles the bank-side occurrence. A partial match leaves a balance, and a return or ambiguous match can put the occurrence back into review. The bank observation does not establish when a creditor credited the account.

Show the observed balance and report times. Missing inputs or stale financial data can put a recommendation on hold. An unverified collection prompts a check with the creditor. A debt payoff recommendation depends on a verified figure and cash remaining after commitments. A reported balance can describe an older statement.

## Additional model review

The deterministic engine produces the cash bounds and dates. With server-side `OPENAI_API_KEY` and `OPENAI_MODEL`, an optional structured review can defer an otherwise funded bill. The model receives a minimized numeric and date-based representation. The application exposes no payment, brokerage or transfer tool to it. The source and status on the recommendation identify which engine ran.
