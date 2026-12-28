# CLICK payments for JURO

The [renewal decision](../adr/0051-separate-renewal-authorization-from-saved-cards.md) separates a saved payment method from permission to charge it. Deploying this code does not authorize payments. Verify JURO’s legal merchant name against the signed CLICK agreement. Confirm the fiscal seller, settlement beneficiary, receipt settings and public offer before enabling sales. A company named on the payment provider’s side does not establish the merchant’s identity. Lawyer checkout remains unavailable.

## Service setup

Use private server settings for the application and scheduled worker. Supply one complete set of `CLICK_SERVICE_ID`, `CLICK_MERCHANT_ID`, `CLICK_SHOP_SECRET` and `CLICK_MERCHANT_USER_ID`. The alternative names are `SERVICE_ID`, `MERCHANT_ID`, `SECRET_KEY` and `MERCHANT_USER_ID`. Do not combine the two sets. Keep staging credentials separate.

Register the production HTTPS callbacks at `https://app.juro.uz/api/webhooks/payment/click/prepare` and `https://app.juro.uz/api/webhooks/payment/click/complete`. Confirm activation and any static IP allowlisting with CLICK. Verify the [Shop API](https://docs.click.uz/shop-api/requests) signature, amount, identifiers and duplicate responses. Confirm that [Merchant API](https://docs.click.uz/merchant-api/requests) card payments also produce a signed Prepare tied to the original reference and document. If this is unavailable, keep token payments disabled. Status alone cannot verify the charged amount.

## Finance review

Sign in to JURO with two-factor authentication, then sign in to the Control Center as a Finance administrator. Open `/finance/click` and review the monthly plans, add-ons, commission and receipt settings within 15 minutes. The document reference is optional. Without one, the approval records JURO Finance as its basis, with the reviewer and timestamp on the approved versions. Publishing leaves public sales, card collection and renewal dispatch unchanged.

For website service `117904`, JURO absorbs 2.5% (250 basis points). VAT does not apply to JURO’s current profile (`NOT_VAT_PAYER`). Starter costs 49,900 UZS, the expected fee is 1,247.50 UZS and the expected payout is 48,652.50 UZS. The minimum charge is 1,000 UZS. A prorated upgrade below this limit requires the customer to choose the new plan at renewal.

Enter statement amounts in tiyin. Finance compares payouts with each order’s original fee and expected settlement. A discrepancy goes to review and produces no bank or fee posting. Re-importing a matched reference is idempotent. The monthly table uses Tashkent time, groups confirmed returns by return date and reports actual fees and deposits by matched statement date. Missing bank evidence leaves the actual amounts blank.

CLICK is configured to issue advance receipts at payment for `juro.uz`, SPIC `10305008002000000` and package code `1514296`. Keep item submission off. JURO skips the separate sale submission and automatic QR lookup for these advances. Verify the receipt on a real approved payment and review the final sale and returns with accounting in Soliq at month end. The monthly table is for reconciliation only. If the issuer, tax treatment or product codes change, review the service configuration and [item submission requirements](https://docs.click.uz/merchant-api/fiscalization) before taking payments under the new terms.

## One-time top-ups

With public CLICK checkout enabled, owners of writable Free, Starter, Advanced and Company workspaces can buy packs directly from the usage screen. The quote fixes the workspace, price and units and previews the expiry. Each pack expires one calendar month after successful payment, at the same local time in Tashkent. If the day is missing in the next month, use its last day. A January 31 payment expires on February 28 or February 29 in a leap year. The receipt and active pack list show the confirmed expiry.

The plan allowance and packs are spent in order of expiry, with the plan first on a tie. Each reservation records its allocation by payment. A released reservation returns units to the original pack with the same expiry. Only unused units carry over when allowances reset or plans change. An expired Company workspace stays read-only until renewed.

Use a hosted link or explicitly confirm one Saved Card charge. A pack grants units only after settlement and creates no subscription, Paid Month or renewal consent. A plan reset between a valid Prepare and successful Complete does not shorten the pack. Check the original order, payment and pack-specific usage before authorizing a return. Each confirmed full refund removes that pack alone.

## Restricted acceptance

Keep public sales off. With valid credentials, an empty form POST to each callback must return HTTP 200 with input error `-8`. Missing credentials produce HTTP 503 with error `-7`. Neither response establishes that CLICK signed an actual payment. A Merchant API error on a status lookup leaves the payment unresolved.

1. For a separately approved hosted test, set `CLICK_ACCEPTANCE_USER_ID` and `CLICK_ACCEPTANCE_WORKSPACE_ID` for one owner and their personal workspace. This permits one Starter month at 49,900 UZS. A refund does not restore the allowance.
2. For a separately approved card test, use the same owner and workspace restrictions and set `CLICK_RENEWAL_ACCEPTANCE=true` alongside the approved card controls below. This keeps public checkout closed. The first Starter purchase may use a card or the link. An owner with one unrefunded Starter purchase can authorize one scheduled renewal at the same price. Enable dispatch only for an approved scheduled test. The maximum is two payments totaling 99,800 UZS. For a card request, dispatch consumes the corresponding allowance even if the response is lost. A declined test renewal has no retry.
3. Verify the consent, opt-out, signed Prepare and Complete, duplicate result, paid period and receipts. After the scheduled test, renewal stops. Test consent cannot authorize public renewals. Turn off dispatch and enrollment, clear the acceptance flag and both identifiers, and reload the application and worker. Retain keys for outstanding settlements and card removal. Neither test grants reversal permission.

## Monthly renewal

The application schedules an authorized card at the paid-through time in Asia/Tashkent. Each month uses the original anniversary day, clamped to the last day of shorter months. For example, a January 31 subscription renews on February 28 in a common year and then March 31. Paying early extends the paid-through time. Turning off renewal or removing the card revokes authorization.

The worker polls once a minute. It can send reminders three days and one day before expiry. Both reservation and dispatch verify that the last settled month has ended, the charge matches the approved price and the authorization is still current. A delayed worker may collect within the 72-hour grace period. Remove any obsolete `CLICK_ADVANCE_ACCEPTANCE_UNTIL` value before activation. Its presence blocks checkout and there is no accelerated schedule.

## Activation and rollback

All boolean controls below require the literal value `true`. Leave them unset during deployment.

| Control | Prerequisite or effect |
| --- | --- |
| `CLICK_CHECKOUT_ENABLED` and `CLICK_PRODUCTION_APPROVED` | Public sales gate. Obtain separate launch approval after hosted checkout and recurring certification. |
| `CLICK_RENEWAL_ACCEPTANCE` | Restrict card payments to the designated acceptance pair. Remove this setting before releasing public checkout. |
| `CLICK_CARD_TOKEN_APPROVED` and `CLICK_CARD_KEY` | Use persistent tokens only after approval. Provision the same private base64-encoded random 32-byte key in the app and worker. Back it up separately. Replacing it requires a vault migration. |
| `CLICK_CARD_COLLECTION_APPROVED` | Requires explicit approval for card number, expiry and SMS code transit through JURO. Complete applicable PCI, privacy and offer review. Disable body capture, session replay and sensitive outbound URL logging. |
| `CLICK_MULTIPLE_CARDS` | Allow additional cards only when supported by the service. |
| `CLICK_RENEWAL_ENROLLMENT` | Allow new recurring agreements after separate consent. Test disable, re-enable and card removal. |
| `CLICK_RENEWAL_DISPATCH` | Run scheduled reminders and debits. Verify worker frequency, email delivery, unattended payment, cancellation and retry in an approved test environment first. |
| `CLICK_DECLINE_CODES` and `CLICK_RETRYABLE_CODES` | Use provider-confirmed Merchant API card debit failures and their retryable subset. Unknown responses stay unresolved. Shop cancellations and status codes cannot schedule a retry. |
| `CLICK_STATUS_RECOVERY_APPROVED`, `CLICK_STATUS_PAID`, `CLICK_STATUS_CANCELLED`, `CLICK_STATUS_REFUNDED` | Require verified, distinct numeric statuses before enabling recovery. In Finance, check a known JURO payment, order or attempt ID against the CLICK document. This lookup only displays the raw status. Recovery also requires the original merchant reference, and crediting a payment requires signed Prepare evidence. |

To pause, disable dispatch, enrollment and public checkout and clear any acceptance pair. Reload both processes. Retain the credentials, card key, callbacks and reconciliation worker for in-flight charges, cancellation and refunds. Check Finance exceptions before attempting any new payment for an unresolved order. Never resend a debit on a timeout. Preserve applied migrations when rolling back application code.
