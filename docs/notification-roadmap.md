# PennyKeel notification roadmap

## First release · Web and iPhone pilot

Start with an in-app alert center and optional Web Push. Keep external delivery limited to the enrolled member of the [private review](private-review.md). Sample households can exercise the alert center with fictional data. Keep existing bank and bill reminders in place while measuring reliability.

The lock screen says “You have an update. Sign in to review your alerts.” Open the alert center after sign-in. Keep balances, merchants, dates, account identifiers and payment decisions inside the authenticated app.

### Pilot checks

1. Simulate a pending paycheck becoming posted, a repeated bank update, a scheduled bill clearing, and an outage. Verify one alert per event, no payment prompt for a scheduled debit and no spending guidance from stale balances.
2. On an iPhone, add PennyKeel to the Home Screen and open it from its icon. Opt in on that device. Tap **Send test** to check delivery. Then verify the lock screen, tap destination and sign-in flow when a pilot event occurs with the app closed. Repeat on a supported desktop browser.
3. Check denied permission, quiet hours across midnight, a revoked subscription, a second login and review erasure. Confirm that paused or disconnected recipients receive no further alerts. Record missed, late and duplicate notices without logging financial details.

## Shared delivery design

Keep a single set of server-side rules for web, iOS and Android. Evaluate bank updates and calendar reminders independently. Store a stable event identifier per household and track deliveries separately by channel and destination. Recheck consent, quiet hours in the household time zone, data freshness and whether the event still matters before each attempt. Drop resolved alerts and expire old retries. Distinguish provider acceptance from confirmed receipt.

## Future channels · Off by default

Let each customer choose alert types, hours and destinations. Saving contact details never enables notifications. Obtain separate consent for each channel and record when and how it was granted. Changing a destination requires new verification and consent.

| Channel | Activation | Stop delivery |
| --- | --- | --- |
| SMS | Verify the phone number with a one-time code, then explicitly enable texts. | Honor STOP replies and an in-app switch. |
| Email | Verify the address with a time-limited link, then explicitly enable email. | Include an unsubscribe link and an in-app switch. Suppress hard bounces. |

Use simulated delivery until the owner approves provider terms, spending limits and a supervised test. Keep both channels independent of push permission.

## App Store and Google Play

Build native clients against the same authenticated alert API. Add Apple Push Notification service and Firebase Cloud Messaging adapters. Bind tokens to a member and installation, rotate them on change and revoke them on logout. Route verified deep links to the alert center with a web fallback. Never include credentials in a link.

Before public submission, test through TestFlight and Google Play internal testing. Cover accessibility, account deletion, device replacement, privacy disclosures, notification settings and cross-account isolation. Review results from the 60-day pilot before expanding enrollment.
