# Planning rules

A household selects one checking account and its relevant savings accounts. Upcoming income is an estimate until a deposit is observed. The service calculates in integer US cents using the household's local calendar.

## Recommendations

PennyKeel reserves outstanding bills, essential living costs and the checking cushion before suggesting discretionary amounts. It compares the time through payday and the remaining calendar month. The monthly fun-money budget includes spending already identified this month. The spendable amount through payday is the nearer-term figure. Savings balances inform the split between building reserves and setting money aside for investing.

Each bill has a due date, amount and funding source. Repeating monthly bills create a separate occurrence per month. The customer can correct amounts or dates and review uncertain matches. A pending observation can indicate an in-progress payment. A complete posted match settles the bank-side occurrence. A partial match leaves a balance, and a return or ambiguous match can put the occurrence back into review. The bank observation does not establish when a creditor credited the account.

Show the observed balance and report times. Missing inputs or stale financial data can put a recommendation on hold. An unverified collection prompts a check with the creditor. A debt payoff recommendation depends on a verified figure and cash remaining after commitments. A reported balance can describe an older statement.

## Additional model review

PennyKeel calculates bills, reserves and allowances in integer cents. The optional model reviews the timing of funded bills. It can defer a bill within those bounds. The input contains dates, amounts, savings balances, goals and anonymous bill indexes. Contact details, passwords and bank credentials stay out of the request. The planner displays which engine ran.

### Enable AI review on Vercel

1. Create a dedicated PennyKeel API project, set its spending limit, and issue a project key with permission to create Responses. [OpenAI project settings](https://platform.openai.com/settings/organization/projects) · [API keys](https://platform.openai.com/api-keys)
2. Enter the key directly as a sensitive Production environment variable named `OPENAI_API_KEY`. The default model is `gpt-5.4-mini`. To use another model that supports the Responses API with strict JSON Schema, set `OPENAI_MODEL` alongside the key. [PennyKeel environment settings](https://vercel.com/persa-labs/pennykeel/settings/environment-variables) · [Model reference](https://developers.openai.com/api/docs/models/gpt-5.4-mini)
3. Redeploy after saving the variables. Sign in to a personal PennyKeel account, select a sample or linked planning account and refresh a plan with a funded upcoming bill. Check the plan's engine status. On-demand and scheduled reviews for eligible personal accounts can use API credits. One-click disposable demo households always use the local cash-flow rules.

The model call runs on the server with `store: false`. The application validates the response and applies the same cash bounds after the call. If the service is unavailable, funded bills under review can be deferred and the plan reports that status.
