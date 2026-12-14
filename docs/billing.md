# Testing subscriptions

PennyKeel runs as a free pilot with default settings. The optional Stripe adapter lets an operator rehearse selling access to one recurring plan, handling cancellations and stopping household work when paid access expires. Checkout, billing management and subscription records all use Stripe test mode.

## Configure a test plan

1. Create a recurring Price in a Stripe test environment. Choose its amount, currency and billing interval. These appear in hosted Checkout.
2. Enable the test customer portal in Stripe. Add an HTTPS webhook endpoint at `/api/billing/webhook`. Subscribe it to `checkout.session.completed` and `customer.subscription.created`, `updated`, `deleted`, `paused` and `resumed`.
3. Set `STRIPE_TEST_SECRET_KEY`, `STRIPE_TEST_PRICE_ID` and `STRIPE_TEST_WEBHOOK_SECRET` on the server. Use a test secret starting with `sk_test_`, the dedicated recurring Price ID and the webhook endpoint signing secret. An optional `BILLING_APP_ORIGIN` pins the public HTTPS return origin. The app's normal routing and worker deployment must allow Stripe to reach the webhook without an interactive sign-in. For local testing, forward Stripe CLI test events to that endpoint and use the CLI signing secret.
4. Leave `REQUIRE_TEST_SUBSCRIPTION` unset for a free pilot with optional test checkout. Set it to `1` to require an active test subscription for personal planning and scheduled bank reviews. If test credentials are missing, personal planning stays unavailable until configuration is repaired. The disposable demo remains free.
5. Sign in with a permanent test login. Open **Test subscription** on the access screen or in **More → Accounts & security**. Use only Stripe's test payment details. Leave checkout once and verify **Retry test checkout** still appears. Complete the test checkout, then refresh status after webhook delivery. Use **Manage test subscription** to cancel and check access after the effective cancellation.

## What remains available

Test billing does not enroll anyone in a live bank review. The invitation, two-step sign-in and 60-day review window are independent of the test subscription. Checkout does not create a free trial. Changing the subscription does not disconnect a bank or erase a review.

When planning access expires, the account screen still offers contact settings, security, billing and connection controls. People can stop AI sharing and push notifications, disconnect sample, Sandbox and credit connections, and stop and erase a private review. A failed provider removal must be retried. Keeping the encryption keys available is essential for cleanup.

Use **Download budget** before erasing a plan. The JSON file includes settings, bills, savings goals and expected pay for the selected plan. It contains personal amounts and labels. It excludes bank activity, account identifiers, contact details, review history and credentials. A locked or finished private plan cannot be exported. This download covers the budget only.

## Temporary demo retention

Use fictional data in the demo. Demo changes are saved on the server. Disposable logins cannot enter checkout, connect Plaid, save an About me profile or retain a pay source label. They can practice with paycheck amounts. Each scheduled run can remove up to 50 abandoned demo accounts at least seven days old. Cleanup requires the exact synthetic address format and no active session. It excludes invited, private, linked, billing, contact and two-step records. A personal login that uses a sample budget is unaffected. Verify scheduled execution and investigate failed cleanup runs. Copies in infrastructure backups follow separate retention settings.

## Delete a login and its household

From **More → Accounts & security**, select **Delete this demo** and confirm to erase an independent temporary login. For a personal login with an empty or sample-only workspace, download a budget copy first if needed. Expand **Account deletion**, select **Delete account**, enter the current password, supply a fresh authenticator or unused recovery code if two-step sign-in is enabled, type **DELETE** and confirm. The same controls remain available on the expired access screen. The confirmation expires after five minutes or a change to the selected household.

Deletion is permanent. It removes the login, household, local sample records, contact profile, sessions and sign-in factors from the application database. It does not cancel a subscription, send a message to a provider or remove infrastructure backups. Hashed rate-limit records follow their normal cleanup schedule.

If the account is ineligible, follow the displayed instructions before reopening deletion.

- End any review, disconnect credit and bank connections, retry any failed removals and reset scheduled simulations in **Payment practice**. Wait for any review in progress to finish.
- Ask the site operator to retire any private invitation. Every billing record, including a previous test checkout, requires operator reconciliation. Use the portal to check or cancel any subscription separately.
- If a provider record, past payment authority or incomplete workspace still prevents closure, the operator must verify the account and outstanding obligations before handling removal. Keep revocation keys until all provider work is complete.

The server checks that foreign keys are enforced and rechecks the signed-in member, session, security settings, provider records and exact saved plan in the deletion transaction. If storage cannot verify these conditions, self-service deletion must remain unavailable.

## Entitlement and operations

The server assigns Stripe customers to authenticated household members. It keeps a temporary idempotency key for repeated checkout submissions. Hosted Checkout and the customer portal handle test payment details. A browser redirect does not grant access.

The webhook verifies the signature over the exact payload, checks its timestamp and rejects live events. It refreshes the mapped customer's subscription from the Stripe test API and confirms the configured Price. An active or trialing subscription grants access until the end of its current period. Paused, past-due, unpaid and canceled subscriptions do not grant access. Failed or concurrent updates return a retryable response. Duplicate events are ignored after successful reconciliation. A new paid period requires a corresponding provider update.

Live subscription sales require a separate production credentials path, product and tax configuration, tested recovery for failed webhooks and customer support. Customer subscription billing and authority to move a household's bank funds are separate integrations.

[Stripe hosted Checkout sessions](https://docs.stripe.com/api/checkout/sessions/create) · [Subscription lifecycle](https://docs.stripe.com/billing/subscriptions/webhooks) · [Webhook endpoint management](https://docs.stripe.com/events/manage-webhook-endpoints) · [Testing Stripe payments](https://docs.stripe.com/testing)

## Sign-in recovery

Go to **More → Accounts & security → Manage password**. Change the password or create a one-use password reset key. Creating a key requires the current password and a fresh authenticator or unused recovery code if two-step sign-in is enabled. Store the key in a password manager. PennyKeel shows it once and does not email it. A replacement key or password change signs out other sessions and invalidates prior keys.

At **Sign in → Forgot your password?**, enter the account email, saved reset key and new password. A reset signs out all sessions, cancels outstanding sign-in challenges and retains two-step verification. Sign in again and generate a fresh key. The key expires after 365 days. A two-step recovery code cannot replace a password reset key. Accounts without a saved key have no self-service forgotten-password flow.

Reset keys use the existing server identity encryption key, bound to the member and the current password salt. Keep that configuration stable across deployments. No database migration is required.
