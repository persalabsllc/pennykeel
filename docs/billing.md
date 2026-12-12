# Testing subscriptions

PennyKeel runs as a free pilot with default settings. The optional Stripe adapter lets an operator rehearse selling access to one recurring plan, handling cancellations and stopping household work when paid access expires. Checkout, billing management and subscription records all use Stripe test mode.

## Configure a test plan

1. Create a recurring Price in a Stripe test environment. Choose its amount, currency and billing interval. These appear in hosted Checkout.
2. Enable the test customer portal in Stripe. Add an HTTPS webhook endpoint at `/api/billing/webhook`. Subscribe it to `checkout.session.completed` and `customer.subscription.created`, `updated`, `deleted`, `paused` and `resumed`.
3. Set `STRIPE_TEST_SECRET_KEY`, `STRIPE_TEST_PRICE_ID` and `STRIPE_TEST_WEBHOOK_SECRET` on the server. Use a test secret starting with `sk_test_`, the dedicated recurring Price ID and the webhook endpoint signing secret. An optional `BILLING_APP_ORIGIN` pins the public HTTPS return origin. The app's normal routing and worker deployment must allow Stripe to reach the webhook without an interactive sign-in. For local testing, forward Stripe CLI test events to that endpoint and use the CLI signing secret.
4. Leave `REQUIRE_TEST_SUBSCRIPTION` unset for a free pilot with optional test checkout. Set it to `1` to require an active test subscription for financial workflows and background runs. Missing test configuration with enforcement enabled makes financial access unavailable until configuration is repaired. Account registration, sign-in, sign-out, billing management and permission revocation remain available.
5. Sign up for a test household and open a test Checkout session through the authenticated billing API. Use Stripe's published test payment details. After returning to the app, refresh billing status if Stripe is still delivering the webhook. Cancel a test subscription through its customer portal and verify access following the effective cancellation.

## Entitlement and operations

The server assigns Stripe customers to authenticated household members. It keeps a temporary idempotency key for repeated checkout submissions. Hosted Checkout and the customer portal handle test payment details. A browser redirect does not grant access.

The webhook verifies the signature over the exact payload, checks its timestamp and rejects live events. It refreshes the mapped customer's subscription from the Stripe test API and confirms the configured Price. An active or trialing subscription grants access until the end of its current period. Paused, past-due, unpaid and canceled subscriptions do not grant access. Failed or concurrent updates return a retryable response. Duplicate events are ignored after successful reconciliation. A new paid period requires a corresponding provider update.

Live subscription sales require a separate production credentials path, product and tax configuration, tested recovery for failed webhooks and customer support. Customer subscription billing and authority to move a household's bank funds are separate integrations.

[Stripe hosted Checkout sessions](https://docs.stripe.com/api/checkout/sessions/create) · [Subscription lifecycle](https://docs.stripe.com/billing/subscriptions/webhooks) · [Webhook endpoint management](https://docs.stripe.com/events/manage-webhook-endpoints) · [Testing Stripe payments](https://docs.stripe.com/testing)
