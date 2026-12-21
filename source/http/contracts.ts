import {t} from "raiton/contracts"

const customer = t.object({
  email: t.optional(t.string()),
  name: t.optional(t.string()),
  organizationId: t.optional(t.string()),
  userId: t.optional(t.string()),
  jurisdiction: t.optional(t.string()),
  taxId: t.optional(t.string()),
})

const entitlementInput = t.object({
  feature: t.string().min(1),
  kind: t.optional(t.string()),
  limit: t.optional(t.any()),
})

const lineInput = t.object({
  description: t.string().min(1),
  quantity: t.optional(t.number()),
  unitAmount: t.number(),
  feature: t.optional(t.string()),
  planKey: t.optional(t.string()),
})

const discountInput = t.object({
  code: t.optional(t.string()),
  description: t.optional(t.string()),
  amount: t.optional(t.number()),
  percent: t.optional(t.number()),
})

export const CreatePlanBody = t.object({
  key: t.string().min(1),
  name: t.string().min(1),
  description: t.optional(t.string()),
  version: t.optional(t.number()),
  status: t.optional(t.string()),
  entitlements: t.optional(t.array(entitlementInput)),
  metadata: t.optional(t.any()),
})

export const UpdatePlanBody = t.object({
  name: t.optional(t.string()),
  description: t.optional(t.string()),
  version: t.optional(t.number()),
  status: t.optional(t.string()),
  entitlements: t.optional(t.array(entitlementInput)),
  metadata: t.optional(t.any()),
})

export const CreatePriceBody = t.object({
  planId: t.optional(t.string()),
  planKey: t.optional(t.string()),
  planVersion: t.optional(t.number()),
  currency: t.optional(t.string()),
  amount: t.number(),
  interval: t.string().min(1),
  trialDays: t.optional(t.number()),
  proration: t.optional(t.string()),
  billingMode: t.optional(t.string()),
})

export const ListPlansHttpQuery = t.object({
  key: t.optional(t.string()),
  status: t.optional(t.string()),
})

export const CheckoutBody = t.object({
  customerId: t.optional(t.string()),
  customer: t.optional(customer),
  planId: t.optional(t.string()),
  planKey: t.optional(t.string()),
  priceId: t.optional(t.string()),
  currency: t.optional(t.string()),
  interval: t.optional(t.string()),
  idempotencyKey: t.string().min(1),
  successUrl: t.optional(t.string()),
  cancelUrl: t.optional(t.string()),
  metadata: t.optional(t.any()),
})

export const WebhookBody = t.object({
  payload: t.optional(t.any()),
  signature: t.optional(t.string()),
  timestamp: t.optional(t.any()),
})

export const SubscribeBody = t.object({
  customerId: t.optional(t.string()),
  customer: t.optional(customer),
  planId: t.optional(t.string()),
  planKey: t.optional(t.string()),
  priceId: t.optional(t.string()),
  currency: t.optional(t.string()),
  interval: t.optional(t.string()),
  trialDays: t.optional(t.number()),
  idempotencyKey: t.optional(t.string()),
  metadata: t.optional(t.any()),
})

export const ChangePlanBody = t.object({
  planId: t.optional(t.string()),
  planKey: t.optional(t.string()),
  priceId: t.optional(t.string()),
  proration: t.optional(t.string()),
})

export const CancelSubscriptionBody = t.object({
  immediate: t.optional(t.boolean()),
  atPeriodEnd: t.optional(t.boolean()),
  reason: t.optional(t.string()),
})

export const RenewSubscriptionBody = t.object({
  autoPay: t.optional(t.boolean()),
})

export const ListSubscriptionsHttpQuery = t.object({
  customerId: t.optional(t.string()),
  status: t.optional(t.string()),
  organizationId: t.optional(t.string()),
})

export const EntitlementCheckBody = t.object({
  feature: t.string().min(1),
  organizationId: t.optional(t.string()),
  userId: t.optional(t.string()),
  planKey: t.optional(t.string()),
  quantity: t.optional(t.number()),
})

export const ListEntitlementsHttpQuery = t.object({
  feature: t.optional(t.string()),
  organizationId: t.optional(t.string()),
  userId: t.optional(t.string()),
  subscriptionId: t.optional(t.string()),
  customerId: t.optional(t.string()),
  planKey: t.optional(t.string()),
  status: t.optional(t.string()),
})

export const GrantEntitlementBody = t.object({
  feature: t.string().min(1),
  kind: t.optional(t.string()),
  limit: t.optional(t.any()),
  customerId: t.optional(t.string()),
  subscriptionId: t.optional(t.string()),
  organizationId: t.optional(t.string()),
  userId: t.optional(t.string()),
  planKey: t.optional(t.string()),
  validUntil: t.optional(t.string()),
  reason: t.optional(t.string()),
})

export const ConsumeEntitlementBody = t.object({
  feature: t.string().min(1),
  quantity: t.optional(t.number()),
  organizationId: t.optional(t.string()),
  userId: t.optional(t.string()),
  planKey: t.optional(t.string()),
})

export const CreateInvoiceBody = t.object({
  customerId: t.string().min(1),
  subscriptionId: t.optional(t.string()),
  currency: t.optional(t.string()),
  lineItems: t.array(lineInput),
  discounts: t.optional(t.array(discountInput)),
  jurisdiction: t.optional(t.string()),
  dueDays: t.optional(t.number()),
  status: t.optional(t.string()),
  idempotencyKey: t.optional(t.string()),
  periodStart: t.optional(t.string()),
  periodEnd: t.optional(t.string()),
  metadata: t.optional(t.any()),
})

export const CreditInvoiceBody = t.object({
  amount: t.number(),
  reason: t.string().min(1),
})

export const VoidInvoiceBody = t.object({
  reason: t.string().min(1),
})

export const ListInvoicesHttpQuery = t.object({
  customerId: t.optional(t.string()),
  subscriptionId: t.optional(t.string()),
  status: t.optional(t.string()),
  overdue: t.optional(t.boolean()),
  from: t.optional(t.string()),
  to: t.optional(t.string()),
})

export const ExportAccountingHttpQuery = t.object({
  format: t.optional(t.string()),
  from: t.optional(t.string()),
  to: t.optional(t.string()),
  status: t.optional(t.string()),
})

export const TaxQuoteBody = t.object({
  amount: t.number(),
  currency: t.optional(t.string()),
  jurisdiction: t.string().min(1),
  customerId: t.optional(t.string()),
  exemption: t.optional(t.any()),
})

export const ListDunningHttpQuery = t.object({
  subscriptionId: t.optional(t.string()),
  invoiceId: t.optional(t.string()),
  status: t.optional(t.string()),
  customerId: t.optional(t.string()),
})

export const ReconcileStatusHttpQuery = t.object({
  status: t.optional(t.string()),
  subscriptionId: t.optional(t.string()),
  invoiceId: t.optional(t.string()),
})

export const View = t.any()

export const HealthOutput = t.object({
  status: t.string(),
  adapter: t.string(),
  adapterVersion: t.string(),
  provider: t.string(),
  providerVersion: t.string(),
  capabilities: t.array(t.string()),
  pendingMigrations: t.array(t.string()),
  checks: t.array(t.any()),
})

export const PlanOutput = t.object({
  id: t.string(),
  key: t.string(),
  name: t.string(),
  version: t.number(),
  status: t.string(),
  entitlements: t.array(t.any()),
  createdAt: t.string(),
  updatedAt: t.string(),
})

export const PriceOutput = t.object({
  id: t.string(),
  planId: t.string(),
  planKey: t.string(),
  currency: t.string(),
  amount: t.number(),
  interval: t.string(),
  trialDays: t.number(),
  status: t.string(),
  createdAt: t.string(),
  updatedAt: t.string(),
})

export const CheckoutSessionOutput = t.object({
  id: t.string(),
  customerId: t.string(),
  planId: t.string(),
  planKey: t.string(),
  priceId: t.string(),
  amount: t.number(),
  currency: t.string(),
  interval: t.string(),
  status: t.string(),
  idempotencyKey: t.string(),
  provider: t.string(),
  providerSessionId: t.string(),
  redirectUrl: t.string(),
  expiresAt: t.string(),
  createdAt: t.string(),
  updatedAt: t.string(),
})

export const CheckoutStatusOutput = t.object({
  session: t.any(),
  subscription: t.optional(t.any()),
  entitlements: t.array(t.any()),
})

export const SubscriptionOutput = t.object({
  id: t.string(),
  customerId: t.string(),
  planId: t.string(),
  planKey: t.string(),
  status: t.string(),
  currency: t.string(),
  amount: t.number(),
  interval: t.string(),
  currentPeriodStart: t.string(),
  currentPeriodEnd: t.string(),
  cancelAtPeriodEnd: t.boolean(),
  createdAt: t.string(),
  updatedAt: t.string(),
})

export const EntitlementCheckOutput = t.object({
  allowed: t.boolean(),
  feature: t.string(),
  reason: t.string(),
  kind: t.optional(t.string()),
  limit: t.optional(t.any()),
  used: t.optional(t.number()),
  remaining: t.optional(t.any()),
})

export const EntitlementOutput = t.object({
  id: t.string(),
  feature: t.string(),
  kind: t.string(),
  enabled: t.boolean(),
  status: t.string(),
  source: t.string(),
  used: t.number(),
  createdAt: t.string(),
  updatedAt: t.string(),
})

export const InvoiceOutput = t.object({
  id: t.string(),
  number: t.string(),
  customerId: t.string(),
  status: t.string(),
  currency: t.string(),
  subtotal: t.number(),
  discountAmount: t.number(),
  taxAmount: t.number(),
  total: t.number(),
  amountPaid: t.number(),
  amountDue: t.number(),
  lineItems: t.array(t.any()),
  taxes: t.array(t.any()),
  creditNotes: t.array(t.any()),
  createdAt: t.string(),
  updatedAt: t.string(),
})

export const PaymentOutput = t.object({
  id: t.string(),
  invoiceId: t.optional(t.any()),
  subscriptionId: t.optional(t.any()),
  customerId: t.string(),
  provider: t.string(),
  providerPaymentId: t.string(),
  amount: t.number(),
  currency: t.string(),
  status: t.string(),
})

export const TaxQuoteOutput = t.object({
  jurisdiction: t.string(),
  ruleName: t.string(),
  rate: t.number(),
  taxableAmount: t.number(),
  subtotal: t.number(),
  taxAmount: t.number(),
  total: t.number(),
  currency: t.string(),
  inclusive: t.boolean(),
  exempt: t.boolean(),
})

export const DunningAttemptOutput = t.object({
  id: t.string(),
  subscriptionId: t.string(),
  attemptNumber: t.number(),
  dueAt: t.string(),
  channel: t.string(),
  status: t.string(),
  createdAt: t.string(),
  updatedAt: t.string(),
})

export const ReconciliationResultOutput = t.object({
  duplicate: t.boolean(),
  status: t.string(),
  eventId: t.string(),
  eventType: t.optional(t.string()),
  providerEventId: t.optional(t.string()),
  exceptionId: t.optional(t.string()),
})

export const ReconciliationExceptionOutput = t.object({
  id: t.string(),
  provider: t.string(),
  kind: t.string(),
  message: t.string(),
  status: t.string(),
  createdAt: t.string(),
})

export const AccountingExportOutput = t.object({
  format: t.string(),
  count: t.number(),
  contentType: t.string(),
  content: t.string(),
})

export interface PaymentsHttpContract {
  method: "GET" | "POST" | "PATCH" | "DELETE"
  path: string
  scopes: readonly string[]
  capability?: string
  body?: unknown
  output?: unknown
  public?: boolean
}

export const PAYMENTS_HTTP_CONTRACTS = {
  health: {method: "GET", path: "/payments/health", scopes: [], output: HealthOutput, public: true, capability: "foundation"},
  listPlans: {method: "GET", path: "/payments/plans", scopes: ["payments:plan:read"], output: t.array(PlanOutput), public: false, capability: "plans"},
  createPlan: {method: "POST", path: "/payments/plans", scopes: ["payments:plan:write"], body: CreatePlanBody, output: PlanOutput, public: false, capability: "plans"},
  updatePlan: {method: "PATCH", path: "/payments/plans/:id", scopes: ["payments:plan:write"], body: UpdatePlanBody, output: PlanOutput, public: false, capability: "plans"},
  createPrice: {method: "POST", path: "/payments/prices", scopes: ["payments:plan:write"], body: CreatePriceBody, output: PriceOutput, public: false, capability: "plans"},
  createCheckout: {method: "POST", path: "/payments/checkout", scopes: ["payments:checkout"], body: CheckoutBody, output: CheckoutSessionOutput, public: false, capability: "checkout"},
  checkoutStatus: {method: "GET", path: "/payments/checkout/:id/status", scopes: ["payments:checkout:read"], output: CheckoutStatusOutput, public: false, capability: "checkout"},
  providerWebhook: {method: "POST", path: "/payments/webhooks/provider", scopes: [], body: WebhookBody, output: ReconciliationResultOutput, public: true, capability: "checkout"},
  subscribe: {method: "POST", path: "/payments/subscriptions", scopes: ["payments:subscribe"], body: SubscribeBody, output: SubscriptionOutput, public: false, capability: "subscriptions"},
  upgradeSubscription: {method: "POST", path: "/payments/subscriptions/:id/upgrade", scopes: ["payments:subscribe"], body: ChangePlanBody, output: View, public: false, capability: "subscriptions"},
  downgradeSubscription: {method: "POST", path: "/payments/subscriptions/:id/downgrade", scopes: ["payments:subscribe"], body: ChangePlanBody, output: View, public: false, capability: "subscriptions"},
  cancelSubscription: {method: "POST", path: "/payments/subscriptions/:id/cancel", scopes: ["payments:subscribe"], body: CancelSubscriptionBody, output: SubscriptionOutput, public: false, capability: "subscriptions"},
  renewSubscription: {method: "POST", path: "/payments/subscriptions/:id/renew", scopes: ["payments:subscribe"], body: RenewSubscriptionBody, output: View, public: false, capability: "subscriptions"},
  getSubscription: {method: "GET", path: "/payments/subscriptions/:id", scopes: ["payments:subscribe:read"], output: SubscriptionOutput, public: false, capability: "subscriptions"},
  listSubscriptions: {method: "GET", path: "/payments/subscriptions", scopes: ["payments:subscribe:read"], output: t.array(SubscriptionOutput), public: false, capability: "subscriptions"},
  checkEntitlement: {method: "POST", path: "/payments/entitlements/check", scopes: ["payments:entitlement:read"], body: EntitlementCheckBody, output: EntitlementCheckOutput, public: false, capability: "entitlements"},
  listEntitlements: {method: "GET", path: "/payments/entitlements", scopes: ["payments:entitlement:read"], output: t.array(EntitlementOutput), public: false, capability: "entitlements"},
  grantEntitlement: {method: "POST", path: "/payments/entitlements/grant", scopes: ["payments:entitlement:write"], body: GrantEntitlementBody, output: EntitlementOutput, public: false, capability: "entitlements"},
  consumeEntitlement: {method: "POST", path: "/payments/entitlements/consume", scopes: ["payments:entitlement:write"], body: ConsumeEntitlementBody, output: View, public: false, capability: "entitlements"},
  createInvoice: {method: "POST", path: "/payments/invoices", scopes: ["payments:invoice"], body: CreateInvoiceBody, output: InvoiceOutput, public: false, capability: "invoices"},
  listInvoices: {method: "GET", path: "/payments/invoices", scopes: ["payments:invoice:read"], output: t.array(InvoiceOutput), public: false, capability: "invoices"},
  getInvoice: {method: "GET", path: "/payments/invoices/:id", scopes: ["payments:invoice:read"], output: InvoiceOutput, public: false, capability: "invoices"},
  payInvoice: {method: "POST", path: "/payments/invoices/:id/pay", scopes: ["payments:invoice"], output: View, public: false, capability: "invoices"},
  creditInvoice: {method: "POST", path: "/payments/invoices/:id/credit", scopes: ["payments:invoice"], body: CreditInvoiceBody, output: View, public: false, capability: "invoices"},
  voidInvoice: {method: "POST", path: "/payments/invoices/:id/void", scopes: ["payments:invoice:write"], body: VoidInvoiceBody, output: InvoiceOutput, public: false, capability: "invoices"},
  exportAccounting: {method: "GET", path: "/payments/invoices/export", scopes: ["payments:invoice:read"], output: AccountingExportOutput, public: false, capability: "invoices"},
  taxQuote: {method: "POST", path: "/payments/taxes/quote", scopes: ["payments:tax:read"], body: TaxQuoteBody, output: TaxQuoteOutput, public: false, capability: "taxes"},
  processDunning: {method: "POST", path: "/payments/dunning/process", scopes: ["payments:dunning:write"], output: t.array(DunningAttemptOutput), public: false, capability: "dunning"},
  listDunning: {method: "GET", path: "/payments/dunning", scopes: ["payments:dunning:read"], output: t.array(DunningAttemptOutput), public: false, capability: "dunning"},
  reconcileExceptions: {method: "GET", path: "/payments/reconciliation/exceptions", scopes: ["payments:reconcile:read"], output: t.array(ReconciliationExceptionOutput), public: false, capability: "foundation"},
  detectDrift: {method: "POST", path: "/payments/reconciliation/detect-drift", scopes: ["payments:reconcile:write"], output: View, public: false, capability: "foundation"},
  reconcileEvents: {method: "GET", path: "/payments/reconciliation/events", scopes: ["payments:reconcile:read"], output: t.array(t.any()), public: false, capability: "foundation"},
} as const satisfies Record<string, PaymentsHttpContract>
