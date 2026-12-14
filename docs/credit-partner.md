# Connect a customer's credit

## Available without a credit provider

**Today → Credit** opens the manual tracker. The score chart compares up to twelve readings for the latest known scoring model and bureau. It skips other models and unknown sources. The card section calculates utilization from the sum of balances and the sum of limits. A temporary target estimates how much balances would have to fall in total and on individual cards.

**Collections** uses a separate list. A member confirms ownership, age, dispute status and written terms to resolve the entire debt. Verify these terms again after 30 days. An open dispute, a changed bureau, a possible matching payment, or a related bill can move an entry to review. Payments sent and resolved accounts stay outside the ranking. A status change here cannot file a dispute, authorize a payment or change a credit report.

The order uses the likelihood that a known scoring rule applies. It groups reported collections with a relevant paid-account rule first, uncertain cases next, and items with limited relevance last. The smaller full payoff breaks ties within each group. The original amount controls the small-collection exclusion. See [FICO's treatment of collections](https://www.myfico.com/credit-education/faq/negative-reasons/collections-affect-credit) and [VantageScore's guidance](https://www.vantagescore.com/consumers/consumer-faqs/). A score change is never guaranteed.

The timeline carries unused cents forward and assumes unchanged terms. It ignores future deposits, interest and fees. Editing a monthly amount has no effect on the cash plan. To add the first payoff as a bill, the current plan must cover the full amount after protected expenses and goals. The server checks the saved version, checking account, amount and ranking again. Enter existing obligations directly in Bills even when a proposed new payoff would exceed the plan.

Use fictional entries in sample and Plaid sandbox households. The optional **Load example** works only in an empty sample tracker. In a private bank review, manual entries belong to that encrypted review and are removed with it. Access ends with the review. Clearing the tracker leaves separately saved bills intact. The budget download excludes the underlying tracker. Penney handles supported credit questions locally.

## Future provider integration

For a U.S. pilot, evaluate **Equifax Consumer Engagement Suite** first. It offers the three pieces a paid budgeting app needs to evaluate together. The detailed API reference requires sign-in, and the suite has its own onboarding process. This project has no live Equifax connection. [Equifax suite overview](https://developer.equifax.com/products/consumer-engagement-suite)

| Product | Customer experience | Technical use |
| --- | --- | --- |
| [Consumer Enrollment](https://developer.equifax.com/products/apiproducts/consumer-enrollment) | The customer opts in and completes identity verification. | Register a consumer through the approved enrollment flow and check feature eligibility. |
| [Credit Reports](https://developer.equifax.com/products/apiproducts/credit-reports) | The customer sees reported accounts without uploading a file. | Request an initial snapshot and arrange scheduled refreshes. The product supports individual report components and one- or three-bureau coverage. |
| [Credit Report Monitoring](https://developer.equifax.com/products/apiproducts/credit-report-monitoring-0) | A customer can see that a collection has appeared or an existing account has changed. | Add monitoring to the core reports product. Use an alert to trigger a review of the latest licensed fields. Confirm the exact delivery mechanism and supported events during integration. |

## How the planner should interpret credit

Show the source bureau, date reported and last successful sync. A creditor can report a balance after its customer has paid. A posted bank debit can support a payment match while the credit entry still shows the previous balance. Preserve both observations. Match entries for the same debt across bureaus, and flag uncertain matches for review before including a balance in totals. Where a bureau reports a change in payment status, compare dated records before notifying the customer. Some Equifax-only alerts may arrive in near real time. [Monitoring coverage](https://developer.equifax.com/products/apiproducts/credit-report-monitoring)

A new collection creates a review item. Ask the customer to verify the creditor, amount, ownership and any dispute before using it for a payment recommendation. A current bill or servicer statement can supply a due date or minimum that the credit feed omits. [CFPB guidance about debt verification](https://www.consumerfinance.gov/consumer-tools/debt-collection/know-your-rights-when-a-debt-collector-calls/)

## Before connecting real customers

Request approval for a customer to view their own data, receive monitoring and get personalized cash-flow recommendations. Secure written terms covering server-side planning, permitted inputs to any AI provider, allowed retention and deletion, supported bureau fields, update cadence, sandbox access, per-user pricing and minimum commitments. Federal law recognizes an individual's written instructions as a permissible purpose for furnishing their report. Use the terms and identity flow approved for this product, record the enrollment scope and date, and provide a disconnect control that stops further report access. [15 U.S.C. § 1681b(a)(2)](https://uscode.house.gov/view.xhtml?req=granuleid:USC-prelim-title15-section1681b&num=0&edition=prelim)

**Backup vendor.** Array's My Credit Manager offers bureau reports, authentication and monitoring alerts. Confirm what data a partner's budgeting engine may access outside the customer-facing components. Credit Karma's public partner information describes advertising and personalized offers. We found no publicly documented interface there for customers to share continuously updated reports with this product. [Array product terms](https://array.com/legal/) · [Credit Karma partnerships](https://www.creditkarma.com/about/partners)

## Partner inquiry

> We are building PennyKeel, a U.S. consumer cash-flow planning app. Customers can authorize read-only access to their own checking and savings accounts. We would also like to let them enroll in credit monitoring so they can review collections and past-due accounts alongside their bills. Can your team provide test access and pricing for Consumer Enrollment, Credit Reports and Credit Report Monitoring? Please confirm which account-level fields we may use for personalized budgeting, whether those fields may be processed by a contracted AI provider, and the requirements for identity verification, revocation and deletion.

[Equifax Developer Center contact form](https://developer.equifax.com/contact)
