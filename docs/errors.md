**English** | [Français](./errors.fr.md)

# Error catalogue — @raiton/payments

Every public error exposes a stable `PAYMENTS_*` code, a French default message, an HTTP status,
optional details and a documentation anchor. Codes never leak secrets, card data or whether a
foreign tenant record exists.

| Code | Status | Meaning | Remediation |
|---|---|---|---|
| `PAYMENTS_CONFIG_INVALID` | 500 | Configuration is invalid. | Fix the reported fields and run `raiton payments doctor`. |
| `PAYMENTS_CAPABILITY_UNKNOWN` | 500 | Unknown capability. | Use an id, 3-digit code or alias from `CAPABILITIES`. |
| `PAYMENTS_CAPABILITY_DEPENDENCY` | 500 | A capability dependency is missing. | Enable the required capability (dependencies are fail-closed). |
| `PAYMENTS_CAPABILITY_DISABLED` | 403 | Capability is disabled. | Enable it in configuration or via `raiton payments init`. |
| `PAYMENTS_SECRET_MISSING` | 500 | A required secret is absent. | Define `PAYMENTS_API_KEY` and `PAYMENTS_WEBHOOK_SECRET`. |
| `PAYMENTS_ADAPTER_MISSING` | 500 | No persistence adapter or kernel is configured. | Provide `MemoryPaymentsAdapter`, a generated adapter, or mount the plugin. |
| `PAYMENTS_ADAPTER_INCOMPLETE` | 500 | Adapter lacks required operations or capabilities. | Implement the missing operations named in details; regenerate the adapter. |
| `PAYMENTS_PROVIDER_INVALID` | 500 | Payment provider configuration is invalid. | Use `fake`, `stripe`, `paddle` or an injected custom provider. |
| `PAYMENTS_PROVIDER_ERROR` | 502 | Provider returned an error. | Inspect provider status/code and retry according to policy. |
| `PAYMENTS_PROVIDER_UNAVAILABLE` | 503 | Provider is unreachable. | Check connectivity and retry according to policy. |
| `PAYMENTS_PROVIDER_PAYMENT_FAILED` | 402 | Provider declined the payment. | Retry, retry via dunning, or ask the customer to update payment. |
| `PAYMENTS_CARD_DATA_FORBIDDEN` | 422 | Card data was supplied. | Use provider-hosted checkout sessions or tokens; never send PAN/CVV. |
| `PAYMENTS_VALIDATION_FAILED` | 422 | Request is invalid. | Fix the reported field. |
| `PAYMENTS_IDEMPOTENCY_REQUIRED` | 422 | An idempotency key is required. | Provide a non-empty `idempotencyKey`. |
| `PAYMENTS_IDEMPOTENCY_CONFLICT` | 409 | Operation was already processed with different content. | Reuse the original key/result or use a new key. |
| `PAYMENTS_TENANT_FORBIDDEN` | 403 | Tenant is missing or access is refused. | Resolve the tenant server-side in multi-tenant mode. |
| `PAYMENTS_PERMISSION_DENIED` | 403 | Actor lacks permission. | Authenticate and use an authorized scope or role. |
| `PAYMENTS_CUSTOMER_NOT_FOUND` | 404 | Customer not found in scope. | Check the customer id and effective tenant. |
| `PAYMENTS_PLAN_NOT_FOUND` | 404 | Plan not found in scope. | Check the plan key/id/version and tenant. |
| `PAYMENTS_PLAN_CONFLICT` | 409 | Plan version already exists. | Change the version or update the existing plan. |
| `PAYMENTS_PLAN_INVALID` | 422 | Plan is invalid. | Fix entitlements, duplicates or status. |
| `PAYMENTS_PRICE_NOT_FOUND` | 404 | Price not found in scope. | Check the price id, currency and interval. |
| `PAYMENTS_PRICE_INVALID` | 422 | Price is invalid. | Provide a positive amount and valid interval. |
| `PAYMENTS_CURRENCY_UNSUPPORTED` | 422 | Currency is not configured. | Add the currency to `currencies` or use a supported one. |
| `PAYMENTS_INTERVAL_UNSUPPORTED` | 422 | Billing interval is not configured. | Use day, week, month or year as configured. |
| `PAYMENTS_TRIAL_INVALID` | 422 | Trial duration is out of bounds. | Use an integer between 0 and `trials.maxDays`. |
| `PAYMENTS_CHECKOUT_NOT_FOUND` | 404 | Checkout session not found in scope. | Check the session id and tenant. |
| `PAYMENTS_CHECKOUT_NOT_PAYABLE` | 409 | Checkout session can no longer be paid. | Create a new checkout session. |
| `PAYMENTS_CHECKOUT_INVALID` | 422 | Checkout request is invalid. | Fix plan/price/currency/customer fields. |
| `PAYMENTS_WEBHOOK_INVALID` | 401 | Webhook signature or timestamp is invalid. | Verify the signing secret and timestamp tolerance. |
| `PAYMENTS_WEBHOOK_STALE` | 401 | Webhook is outside the tolerance window. | Reject replay; ensure clocks are synchronized. |
| `PAYMENTS_SUBSCRIPTION_NOT_FOUND` | 404 | Subscription not found in scope. | Check the subscription id and tenant. |
| `PAYMENTS_SUBSCRIPTION_NOT_ACTIVE` | 409 | Subscription is not active for this action. | Check subscription status before changing plan. |
| `PAYMENTS_SUBSCRIPTION_CHANGE_INVALID` | 422 | Subscription change is invalid. | Provide a valid target plan/price and proration mode. |
| `PAYMENTS_SUBSCRIPTION_CANCELED` | 409 | Subscription is already canceled. | Read the subscription instead of mutating it. |
| `PAYMENTS_ENTITLEMENT_DENIED` | 403 | Entitlement is not granted. | Subscribe to a plan granting the feature or grant it explicitly. |
| `PAYMENTS_ENTITLEMENT_NOT_FOUND` | 404 | Entitlement not found in scope. | Check the feature and scope. |
| `PAYMENTS_INVOICE_NOT_FOUND` | 404 | Invoice not found in scope. | Check the invoice id and tenant. |
| `PAYMENTS_INVOICE_INVALID` | 422 | Invoice is invalid. | Fix line items, customer, currency or status. |
| `PAYMENTS_INVOICE_NOT_PAYABLE` | 409 | Invoice cannot be paid in its current state. | Check paid/void/draft status. |
| `PAYMENTS_INVOICE_NOT_EDITABLE` | 409 | Invoice can no longer be modified. | Create a credit note instead. |
| `PAYMENTS_CREDIT_NOTE_EXCEEDED` | 422 | Credit note exceeds the invoiced amount. | Reduce the credit amount. |
| `PAYMENTS_REFUND_EXCEEDED` | 422 | Refund exceeds the paid amount. | Reduce the refund amount. |
| `PAYMENTS_REFUND_NOT_FOUND` | 404 | Refund not found in scope. | Check the refund id and tenant. |
| `PAYMENTS_PAYMENT_NOT_FOUND` | 404 | Payment not found in scope. | Check the payment id and tenant. |
| `PAYMENTS_TAX_JURISDICTION_UNKNOWN` | 422 | No tax rule matches the jurisdiction. | Add a rule in `taxes.rules` or inject a tax provider; no rate is invented. |
| `PAYMENTS_TAX_EXEMPTION_INVALID` | 422 | Tax exemption is invalid. | Fix the reason, certificate id or validity date. |
| `PAYMENTS_TAX_PROVIDER_ERROR` | 502 | Tax provider failed. | Check tax provider availability and retry. |
| `PAYMENTS_DUNNING_NOT_FOUND` | 404 | Dunning attempt not found in scope. | Check the attempt id and tenant. |
| `PAYMENTS_DUNNING_CAPACITY` | 409 | No dunning attempt can be scheduled. | Check `dunning.maxAttempts` and `retryDelaysSeconds`. |
| `PAYMENTS_RECONCILIATION_NOT_FOUND` | 404 | Reconciliation exception not found. | Check the exception id and scope. |
| `PAYMENTS_QUOTA_EXCEEDED` | 429 | Configured quota is reached. | Inspect the dimension/limit and raise quotas if intended. |
| `PAYMENTS_NOT_IMPLEMENTED` | 501 | Operation is not implemented. | Use a supported action or upgrade the package. |
