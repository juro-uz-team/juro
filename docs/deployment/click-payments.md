# CLICK payments for JURO

The [renewal decision](../adr/0051-separate-renewal-authorization-from-saved-cards.md) separates a saved payment method from permission to charge it. Deploying this code does not authorize payments. Verify JURO’s legal merchant name against the signed CLICK agreement. Confirm the fiscal seller, settlement beneficiary, receipt settings and public offer before enabling sales. A company named on the payment provider’s side does not establish the merchant’s identity. Lawyer checkout remains unavailable.

## Service setup

Use private server settings for the application and scheduled worker. Supply one complete set of `CLICK_SERVICE_ID`, `CLICK_MERCHANT_ID`, `CLICK_SHOP_SECRET` and `CLICK_MERCHANT_USER_ID`. The alternative names are `SERVICE_ID`, `MERCHANT_ID`, `SECRET_KEY` and `MERCHANT_USER_ID`. Do not combine the two sets. Keep staging credentials separate.

Register the production HTTPS callbacks at `https://app.juro.uz/api/webhooks/payment/click/prepare` and `https://app.juro.uz/api/webhooks/payment/click/complete`. Confirm activation and any static IP allowlisting with CLICK. Verify the [Shop API](https://docs.click.uz/shop-api/requests) signature, amount, identifiers and duplicate responses. Confirm that [Merchant API](https://docs.click.uz/merchant-api/requests) card payments also produce a signed Prepare tied to the original reference and document. If this is unavailable, keep token payments disabled. Status alone cannot verify the charged amount.

Finance must approve monthly catalogue versions, prices, commissions, tax policy, item codes and the receipt issuer. Use the Control Center’s `/finance/click` form with a fresh second factor and the approval reference. Rates are entered in basis points. Verify that each price matches the website. The current website service has a minimum charge of 1,000 UZS. A prorated upgrade below this limit requires the customer to choose the new plan at renewal.

For a single product code, verify the service’s receipt setup with the correct unit and VAT treatment. Keep item submission off if CLICK already issues the receipt. For multiple codes, verify the [item submission](https://docs.click.uz/merchant-api/fiscalization) and tender allocation before enabling submission. Finance can retrieve the original subscription sale receipt without enabling reversals. Verify the refund receipt separately. Reconcile the ledger, bank deposit and fees.

## Restricted acceptance

Keep public sales off. With valid credentials, an empty form POST to each callback must return HTTP 200 with input error `-8`. Missing credentials produce HTTP 503 with error `-7`. Neither response establishes that CLICK signed an actual payment. A Merchant API error on a status lookup leaves the payment unresolved.

1. For a separately approved hosted test, set `CLICK_ACCEPTANCE_USER_ID` and `CLICK_ACCEPTANCE_WORKSPACE_ID` for one owner and their personal workspace. This permits one Starter month at 49,900 UZS. A refund does not restore the allowance.
2. For a separately approved card test, use the same owner and workspace restrictions and set `CLICK_RENEWAL_ACCEPTANCE=true` alongside the approved card controls below. This keeps public checkout closed. The first Starter purchase may use a card or the link. An owner with one unrefunded Starter purchase can authorize one scheduled renewal at the same price. Enable dispatch only for an approved scheduled test. The maximum is two payments totaling 99,800 UZS. For a card request, dispatch consumes the corresponding allowance even if the response is lost. A declined test renewal has no retry.
3. Verify the consent, opt-out, signed Prepare and Complete, duplicate result, paid period and receipts. After the scheduled test, renewal stops. Test consent cannot authorize public renewals. Turn off dispatch and enrollment, clear the acceptance flag and both identifiers, and reload the application and worker. Retain keys for outstanding settlements and card removal. Neither test grants reversal permission.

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
| `CLICK_DECLINE_CODES` and `CLICK_RETRYABLE_CODES` | Comma-separated provider-confirmed definitive failures and retryable subset. Leave unknown responses unresolved for reconciliation. |
| `CLICK_STATUS_RECOVERY_APPROVED`, `CLICK_STATUS_PAID`, `CLICK_STATUS_CANCELLED` | Confirm distinct numeric statuses with CLICK before enabling status recovery. Validate lookup by merchant reference and document ID. |

To pause, disable dispatch, enrollment and public checkout and clear any acceptance pair. Reload both processes. Retain the credentials, card key, callbacks and reconciliation worker for in-flight charges, cancellation and refunds. Check Finance exceptions before attempting any new payment for an unresolved order. Never resend a debit on a timeout. Preserve applied migrations when rolling back application code.
