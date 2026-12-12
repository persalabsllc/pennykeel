# Plaid Sandbox connections

PennyKeel supports one Plaid Sandbox institution per household and multiple checking or savings accounts at that institution. Open the bank connection panel, select the Sandbox option, and finish Plaid Link with a Plaid test institution. Refresh retrieves balances on demand. The sample household has a separate fictional transaction feed.

## Configure the server

Provide `PLAID_CLIENT_ID`, `PLAID_SANDBOX_SECRET`, and `PLAID_TOKEN_KEY` through the host’s secret configuration. Generate the last value as 32 random bytes encoded in standard base64, for example with `openssl rand -base64 32`. Keep it stable between deployments. The connector checks provider ownership with the new Plaid Users API. Use a Sandbox client that returns a `user_id` from `/user/create`. Choose a standard non-OAuth test institution in this prototype. [Sandbox](https://plaid.com/docs/sandbox/) · [Plaid Users](https://plaid.com/docs/api/users/)

PennyKeel requests the Transactions product so the consent screen can initialize a US checking and savings Link session. It reads balances through `/accounts/balance/get`. Balance responses include short account labels, account types, currencies, amounts and dates. The activity view includes transaction dates, merchant descriptions and amounts. A missing available balance stays unknown. The observation time records when PennyKeel made the request. The separate source time records when the financial institution last updated a balance, when supplied. [Balance guide](https://plaid.com/docs/balance/add-to-app/) · [Link API](https://plaid.com/docs/api/link/)

Each exchange checks the Item against the member’s Plaid user before preserving the credential. Stored access tokens use AES-256-GCM with a random nonce and authenticated tenant and Item identifiers. The active encryption key must remain available to refresh or disconnect existing Items. Removing an institution immediately hides its cached balances and requests revocation at Plaid. A failed revocation can be retried. [Items API](https://plaid.com/docs/api/items/)

After changing the default port or public origin, keep the browser’s API requests same-origin. An installation with an explicit Content Security Policy must allow the hosted Plaid initializer, Sandbox API, and Plaid frame and style policy. The vendor documents a per-response nonce option. [Web SDK and CSP](https://plaid.com/docs/link/web/#csp-directives)

A release test with operator-supplied sandbox credentials should cover consent, exchange, freshness, disconnect, and a second independent customer. Automated tests mock the provider and use real SQLite storage and Web Crypto. No bank credentials, processor tokens, account numbers or live financial authority are required for the built-in demo.

## Sync transactions and build a plan

Select the primary USD checking account and optional savings accounts, then confirm the household’s planning inputs. The app requests changes using `/transactions/sync` and stores a cursor with the committed changes. Updates and removals can revise previously shown matches. Pending items, partials, transfers and returns require different handling. Ambiguous transactions can be reviewed and assigned to a specific occurrence. The planner combines the selected available balance with outstanding commitments. [Transactions sync](https://plaid.com/docs/transactions/sync-migration/)

Record when a refresh completed and review the bank’s own balances and statements for any remaining uncertainties. Transaction history can be delayed after connecting an account. The test credentials, database and sample activity remain separate from real customer enrollment.
