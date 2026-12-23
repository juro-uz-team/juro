# CLICK payments for JURO

The [renewal decision](../adr/0051-separate-renewal-authorization-from-saved-cards.md) separates a saved payment method from permission to charge it. Deploying this code does not authorize payments. Verify JURO’s legal merchant name against the signed CLICK agreement. Confirm the fiscal seller, settlement beneficiary, receipt settings and public offer before enabling sales. A company named on the payment provider’s side does not establish the merchant’s identity. Lawyer checkout remains unavailable.

## Service setup

Use private server settings for the application and scheduled worker. Supply one complete set of `CLICK_SERVICE_ID`, `CLICK_MERCHANT_ID`, `CLICK_SHOP_SECRET` and `CLICK_MERCHANT_USER_ID`. The alternative names are `SERVICE_ID`, `MERCHANT_ID`, `SECRET_KEY` and `MERCHANT_USER_ID`. Do not combine the two sets. Keep staging credentials separate.

Register the production HTTPS callbacks at `https://app.juro.uz/api/webhooks/payment/click/prepare` and `https://app.juro.uz/api/webhooks/payment/click/complete`. Confirm activation and any static IP allowlisting with CLICK. Verify the [Shop API](https://docs.click.uz/shop-api/requests) signature, amount, identifiers and duplicate responses. Confirm that [Merchant API](https://docs.click.uz/merchant-api/requests) card payments also produce a signed Prepare tied to the original reference and document. If this is unavailable, keep token payments disabled. Status alone cannot verify the charged amount.

Finance must approve monthly catalogue versions, prices, commissions, tax policy, item codes and the receipt issuer. Exercise [fiscalization](https://docs.click.uz/merchant-api/fiscalization) for a sale and its reversal. Verify the refund receipt separately. Reconcile the ledger, bank deposit and fees. Limit an explicitly approved single Starter acceptance payment to the named owner and workspace with `CLICK_ACCEPTANCE_USER_ID` and `CLICK_ACCEPTANCE_WORKSPACE_ID`. Clear both after acceptance. This pilot cannot certify unattended charges.

## Activation and rollback

All boolean controls below require the literal value `true`. Leave them unset during deployment.

| Control | Prerequisite or effect |
| --- | --- |
| `CLICK_CHECKOUT_ENABLED` and `CLICK_PRODUCTION_APPROVED` | Public sales gate. Obtain separate launch approval after hosted checkout and recurring certification. |
| `CLICK_CARD_TOKEN_APPROVED` and `CLICK_CARD_KEY` | Use persistent tokens only after approval. Provision the same private base64-encoded random 32-byte key in the app and worker. Back it up separately. Replacing it requires a vault migration. |
| `CLICK_CARD_COLLECTION_APPROVED` | Requires explicit approval for card number, expiry and SMS code transit through JURO. Complete applicable PCI, privacy and offer review. Disable body capture, session replay and sensitive outbound URL logging. |
| `CLICK_MULTIPLE_CARDS` | Allow additional cards only when supported by the service. |
| `CLICK_RENEWAL_ENROLLMENT` | Allow new recurring agreements after separate consent. Test disable, re-enable and card removal. |
| `CLICK_RENEWAL_DISPATCH` | Run scheduled reminders and debits. Verify worker frequency, email delivery, unattended payment, cancellation and retry in an approved test environment first. |
| `CLICK_DECLINE_CODES` and `CLICK_RETRYABLE_CODES` | Comma-separated provider-confirmed definitive failures and retryable subset. Leave unknown responses unresolved for reconciliation. |
| `CLICK_STATUS_RECOVERY_APPROVED`, `CLICK_STATUS_PAID`, `CLICK_STATUS_CANCELLED` | Confirm distinct numeric statuses with CLICK before enabling status recovery. Validate lookup by merchant reference and document ID. |

To pause, disable dispatch, enrollment and public checkout and clear any acceptance pair. Reload both processes. Retain the credentials, card key, callbacks and reconciliation worker for in-flight charges, cancellation and refunds. Check Finance exceptions before attempting any new payment for an unresolved order. Never resend a debit on a timeout. Preserve applied migrations when rolling back application code.
