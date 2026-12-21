/**
 * Public domain types of @raiton/payments.
 *
 * The package is ORM-agnostic: these types are the canonical model consumed by
 * the kernel, the memory adapter and every generated adapter. Card data (PAN,
 * CVV, expiry) is never represented here: payments are delegated to providers
 * that return opaque session/token references only.
 */

// ---------------------------------------------------------------------------
// Capabilities
// ---------------------------------------------------------------------------

export const CAPABILITIES = [
  "foundation",
  "checkout",
  "subscriptions",
  "plans",
  "entitlements",
  "invoices",
  "taxes",
  "dunning",
] as const

export type CapabilityId = (typeof CAPABILITIES)[number]

export const CAPABILITY_CODES = {
  foundation: "001",
  checkout: "002",
  subscriptions: "003",
  plans: "004",
  entitlements: "005",
  invoices: "006",
  taxes: "007",
  dunning: "008",
} as const

export type CapabilityCode = (typeof CAPABILITY_CODES)[CapabilityId]
export type CapabilityInput = CapabilityId | CapabilityCode | string

export interface CapabilityDefinition {
  id: CapabilityId
  code: CapabilityCode
  label: string
  summary: string
  requires: readonly CapabilityId[]
  aliases: readonly string[]
  routes: readonly string[]
  commands: readonly string[]
  mcpTools: readonly string[]
  events: readonly string[]
}

export const CAPABILITY_DEFINITIONS: readonly CapabilityDefinition[] = [
  {
    id: "foundation",
    code: "001",
    label: "Socle et configuration",
    summary: "Noyau, configuration validée, adaptateur, plugin Raiton, diagnostic, audit et CLI.",
    requires: [],
    aliases: ["core", "socle", "base"],
    routes: ["/payments/health"],
    commands: ["raiton payments init", "raiton payments doctor", "raiton payments capabilities", "raiton payments generate"],
    mcpTools: [],
    events: ["payments.installation.completed", "payments.started", "payments.audit.recorded"],
  },
  {
    id: "checkout",
    code: "002",
    label: "Checkout",
    summary: "Sessions de paiement idempotentes, redirection fournisseur, retour de statut et webhooks signés.",
    requires: ["foundation"],
    aliases: ["checkout-sessions", "sessions", "payment-links", "paiement", "caisse"],
    routes: ["/payments/checkout", "/payments/checkout/:id/status", "/payments/webhooks/provider"],
    commands: ["raiton payments checkout"],
    mcpTools: ["payments.checkout"],
    events: ["payments.checkout.created", "payments.checkout.completed", "payments.checkout.failed"],
  },
  {
    id: "subscriptions",
    code: "003",
    label: "Abonnements",
    summary: "Abonnements, cycles, essais, upgrades, downgrades avec prorata et annulation.",
    requires: ["checkout"],
    aliases: ["subscription", "abonnements", "abonnement", "recurring", "billing-cycles"],
    routes: ["/payments/subscriptions", "/payments/subscriptions/:id"],
    commands: ["raiton payments subscribe"],
    mcpTools: ["payments.subscribe"],
    events: [
      "payments.subscription.created",
      "payments.subscription.updated",
      "payments.subscription.canceled",
      "payments.subscription.renewed",
    ],
  },
  {
    id: "plans",
    code: "004",
    label: "Plans et prix",
    summary: "Plans versionnés immuables, prix par devise, intervalle et règles de facturation.",
    requires: ["foundation"],
    aliases: ["plan", "pricing", "prices", "tarifs", "catalog"],
    routes: ["/payments/plans", "/payments/prices"],
    commands: ["raiton payments plan"],
    mcpTools: [],
    events: ["payments.plan.created", "payments.plan.updated", "payments.price.created"],
  },
  {
    id: "entitlements",
    code: "005",
    label: "Entitlements",
    summary: "Droits et limites vérifiés côté serveur par organisation, utilisateur et feature.",
    requires: ["subscriptions"],
    aliases: ["entitlement", "droits", "features", "limits", "limites"],
    routes: ["/payments/entitlements", "/payments/entitlements/check"],
    commands: [],
    mcpTools: ["payments.entitlement"],
    events: [
      "payments.entitlement.granted",
      "payments.entitlement.revoked",
      "payments.entitlement.usage.recorded",
    ],
  },
  {
    id: "invoices",
    code: "006",
    label: "Factures",
    summary: "Factures, avoirs, PDF déterministe, statuts, paiement, remboursements et export comptable.",
    requires: ["subscriptions"],
    aliases: ["invoice", "factures", "facturation", "credit-notes", "billing"],
    routes: ["/payments/invoices", "/payments/invoices/:id"],
    commands: ["raiton payments invoice"],
    mcpTools: ["payments.invoice"],
    events: [
      "payments.invoice.issued",
      "payments.invoice.paid",
      "payments.invoice.voided",
      "payments.invoice.disputed",
      "payments.credit-note.created",
      "payments.payment.succeeded",
      "payments.payment.failed",
      "payments.refund.created",
    ],
  },
  {
    id: "taxes",
    code: "007",
    label: "Taxes",
    summary: "TVA et taxes locales par juridiction via règles configurées ou adaptateur injecté, exonérations validées.",
    requires: ["invoices"],
    aliases: ["tax", "tva", "vat", "fiscalite", "juridiction"],
    routes: ["/payments/taxes/quote"],
    commands: [],
    mcpTools: [],
    events: ["payments.tax.quoted"],
  },
  {
    id: "dunning",
    code: "008",
    label: "Dunning",
    summary: "Échecs de paiement, tentatives planifiées, période de grâce, suspension et résiliation.",
    requires: ["subscriptions"],
    aliases: ["retries", "relances", "recovery", "collection", "recouvrement"],
    routes: ["/payments/dunning", "/payments/dunning/process"],
    commands: [],
    mcpTools: [],
    events: ["payments.dunning.scheduled", "payments.dunning.attempted", "payments.dunning.exhausted"],
  },
] as const

export const CAPABILITY_BY_ID: Readonly<Record<CapabilityId, CapabilityDefinition>> = Object.fromEntries(
  CAPABILITY_DEFINITIONS.map(definition => [definition.id, definition]),
) as Record<CapabilityId, CapabilityDefinition>

export const CAPABILITY_BY_CODE: Readonly<Record<string, CapabilityDefinition>> = Object.fromEntries(
  CAPABILITY_DEFINITIONS.map(definition => [definition.code, definition]),
) as Record<string, CapabilityDefinition>

export const IMPLEMENTED_CAPABILITIES: readonly CapabilityId[] = [...CAPABILITIES]

// ---------------------------------------------------------------------------
// Persistence contract (ORM-agnostic)
// ---------------------------------------------------------------------------

export interface BaseRecord {
  id: string
  createdAt: string
  updatedAt: string
  tenantId?: string | null
}

export interface RepositoryQuery {
  limit?: number
  offset?: number
  orderBy?: string
  order?: "asc" | "desc"
}

export interface Repository<T extends BaseRecord> {
  findById(id: string): Promise<T | null>
  findOne(where: Partial<T>): Promise<T | null>
  findMany(where?: Partial<T>, query?: RepositoryQuery): Promise<T[]>
  count(where?: Partial<T>): Promise<number>
  create(data: Omit<T, "id" | "createdAt" | "updatedAt"> & Partial<Pick<T, "id" | "createdAt" | "updatedAt">>): Promise<T>
  update(id: string, patch: Partial<T>): Promise<T | null>
  delete(id: string): Promise<boolean>
  clear(): Promise<void>
}

// ---------------------------------------------------------------------------
// Billing entities
// ---------------------------------------------------------------------------

export type BillingInterval = "day" | "week" | "month" | "year"
export type PlanStatus = "draft" | "active" | "archived"
export type CheckoutSessionStatus = "pending" | "completed" | "failed" | "expired" | "canceled"
export type SubscriptionStatus = "trialing" | "active" | "past_due" | "canceled" | "unpaid"
export type InvoiceStatus = "draft" | "open" | "paid" | "void"
export type PaymentStatus = "pending" | "succeeded" | "failed" | "refunded" | "partially_refunded"
export type RefundStatus = "pending" | "succeeded" | "failed"
export type DunningAttemptStatus = "scheduled" | "attempted" | "succeeded" | "failed" | "canceled"
export type EntitlementKind = "boolean" | "limit"

export interface Customer extends BaseRecord {
  email: string
  name: string
  organizationId?: string | null
  userId?: string | null
  currency: string
  jurisdiction?: string | null
  taxId?: string | null
  providerCustomerId?: string | null
  metadata?: Record<string, unknown>
}

export interface PlanEntitlement {
  feature: string
  kind: EntitlementKind
  limit?: number | null
}

export interface Plan extends BaseRecord {
  key: string
  name: string
  description?: string | null
  version: number
  status: PlanStatus
  entitlements: PlanEntitlement[]
  metadata?: Record<string, unknown>
}

export interface Price extends BaseRecord {
  planId: string
  planKey: string
  currency: string
  /** Amount in minor units (cents). Always strictly positive. */
  amount: number
  interval: BillingInterval
  trialDays: number
  proration: "prorata" | "none"
  billingMode: "advance" | "arrears"
  status: "active" | "archived"
  providerPriceId?: string | null
}

export interface CheckoutSession extends BaseRecord {
  customerId: string
  planId: string
  planKey: string
  planVersion: number
  priceId: string
  amount: number
  currency: string
  interval: BillingInterval
  status: CheckoutSessionStatus
  idempotencyKey: string
  provider: string
  providerSessionId: string
  redirectUrl: string
  expiresAt: string
  successUrl?: string | null
  cancelUrl?: string | null
  subscriptionId?: string | null
  failureReason?: string | null
  completedAt?: string | null
  metadata?: Record<string, unknown>
}

export interface Subscription extends BaseRecord {
  customerId: string
  organizationId?: string | null
  planId: string
  planKey: string
  planVersion: number
  priceId: string
  status: SubscriptionStatus
  currency: string
  amount: number
  interval: BillingInterval
  trialStart?: string | null
  trialEnd?: string | null
  currentPeriodStart: string
  currentPeriodEnd: string
  cancelAtPeriodEnd: boolean
  canceledAt?: string | null
  endedAt?: string | null
  pastDueSince?: string | null
  provider: string
  providerSubscriptionId?: string | null
  checkoutSessionId?: string | null
  metadata?: Record<string, unknown>
}

export interface Entitlement extends BaseRecord {
  subscriptionId?: string | null
  customerId?: string | null
  organizationId?: string | null
  userId?: string | null
  planKey?: string | null
  feature: string
  kind: EntitlementKind
  enabled: boolean
  limit?: number | null
  used: number
  status: "active" | "revoked" | "expired"
  source: "plan" | "grant" | "override"
  reason?: string | null
  validUntil?: string | null
}

export interface InvoiceLine {
  description: string
  quantity: number
  unitAmount: number
  amount: number
  feature?: string
  planKey?: string
}

export interface InvoiceDiscount {
  code?: string
  description: string
  amount: number
}

export interface TaxBreakdown {
  jurisdiction: string
  name: string
  rate: number
  taxableAmount: number
  taxAmount: number
  inclusive: boolean
  exempt?: boolean
  exemptionReason?: string
}

export interface CreditNote {
  id: string
  invoiceId: string
  amount: number
  reason: string
  createdBy?: string | null
  createdAt: string
  refundId?: string | null
}

export interface Invoice extends BaseRecord {
  number: string
  customerId: string
  subscriptionId?: string | null
  organizationId?: string | null
  status: InvoiceStatus
  currency: string
  subtotal: number
  discountAmount: number
  taxAmount: number
  total: number
  amountPaid: number
  amountDue: number
  lineItems: InvoiceLine[]
  discounts: InvoiceDiscount[]
  taxes: TaxBreakdown[]
  jurisdiction?: string | null
  creditNotes: CreditNote[]
  issuedAt?: string | null
  dueAt?: string | null
  paidAt?: string | null
  voidedAt?: string | null
  disputed: boolean
  disputeReason?: string | null
  pdf?: string | null
  provider: string
  providerInvoiceId?: string | null
  checkoutSessionId?: string | null
  periodStart?: string | null
  periodEnd?: string | null
  metadata?: Record<string, unknown>
}

export interface Payment extends BaseRecord {
  invoiceId?: string | null
  subscriptionId?: string | null
  customerId: string
  provider: string
  providerPaymentId: string
  amount: number
  currency: string
  status: PaymentStatus
  failureReason?: string | null
  metadata?: Record<string, unknown>
}

export interface Refund extends BaseRecord {
  paymentId: string
  invoiceId?: string | null
  customerId: string
  amount: number
  currency: string
  reason: string
  status: RefundStatus
  provider: string
  providerRefundId?: string | null
  creditNoteId?: string | null
}

export interface DunningAttempt extends BaseRecord {
  subscriptionId: string
  invoiceId?: string | null
  customerId: string
  attemptNumber: number
  dueAt: string
  channel: "email" | "in_app" | "webhook"
  status: DunningAttemptStatus
  result?: string | null
  nextAction?: "retry" | "grace" | "suspend" | "terminate" | "none"
  attemptedAt?: string | null
}

export interface Audit extends BaseRecord {
  actorId?: string | null
  resourceType: string
  resourceId: string
  action: string
  decision: string
  correlationId?: string | null
  at: string
  metadata?: Record<string, unknown>
}

export interface IdempotencyRecord extends BaseRecord {
  key: string
  operation: string
  status: "completed"
  requestHash: string
  result?: unknown
}

export interface ProviderEventRecord extends BaseRecord {
  provider: string
  eventId: string
  eventType: string
  payload: Record<string, unknown>
  receivedAt: string
  processedAt?: string | null
  status: "processing" | "processed" | "ignored" | "mismatch"
  relatedSubscriptionId?: string | null
  relatedInvoiceId?: string | null
  relatedCheckoutSessionId?: string | null
  message?: string | null
}

export type ReconciliationKind =
  | "missing_locally"
  | "missing_provider"
  | "amount_mismatch"
  | "currency_mismatch"
  | "status_mismatch"
  | "duplicate_event"
  | "provider_error"

export interface ReconciliationException extends BaseRecord {
  provider: string
  kind: ReconciliationKind
  eventId?: string | null
  subscriptionId?: string | null
  invoiceId?: string | null
  checkoutSessionId?: string | null
  message: string
  details?: Record<string, unknown>
  status: "open" | "resolved"
  resolvedAt?: string | null
}

export type TaxExemptionReason = "reverse_charge" | "exempt_organization" | "export" | "certificate"

export interface TaxExemption extends BaseRecord {
  customerId?: string | null
  jurisdiction?: string | null
  reason: TaxExemptionReason
  certificateId?: string | null
  validUntil?: string | null
  status: "active" | "revoked"
}

// ---------------------------------------------------------------------------
// Adapter contract
// ---------------------------------------------------------------------------

export interface PaymentsAdapter {
  readonly name: string
  readonly version: string
  readonly capabilities: CapabilityId[]
  customers: Repository<Customer>
  plans: Repository<Plan>
  prices: Repository<Price>
  checkoutSessions: Repository<CheckoutSession>
  subscriptions: Repository<Subscription>
  entitlements: Repository<Entitlement>
  invoices: Repository<Invoice>
  payments: Repository<Payment>
  refunds: Repository<Refund>
  dunningAttempts: Repository<DunningAttempt>
  audits: Repository<Audit>
  idempotency: Repository<IdempotencyRecord>
  providerEvents: Repository<ProviderEventRecord>
  reconciliation: Repository<ReconciliationException>
  taxExemptions: Repository<TaxExemption>
  transaction<T>(fn: (adapter: PaymentsAdapter) => Promise<T>): Promise<T>
}

export type AdapterCollection = Exclude<keyof PaymentsAdapter, "name" | "version" | "capabilities" | "transaction">

// ---------------------------------------------------------------------------
// Payment provider contract
// ---------------------------------------------------------------------------

export type ProviderName = "fake" | "stripe" | "paddle" | "custom"

export interface ProviderCheckoutInput {
  customerId: string
  email?: string
  planKey: string
  priceId: string
  amount: number
  currency: string
  interval: BillingInterval
  mode?: "subscription" | "payment"
  successUrl?: string
  cancelUrl?: string
  idempotencyKey?: string
  metadata?: Record<string, unknown>
}

export interface ProviderCheckoutSession {
  id: string
  url: string
  status: "open" | "complete" | "expired" | "failed"
  amount: number
  currency: string
  expiresAt?: string
}

export interface ProviderSubscriptionInput {
  customerId: string
  planKey: string
  priceId?: string
  amount: number
  currency: string
  interval: BillingInterval
  trialDays?: number
  metadata?: Record<string, unknown>
}

export interface ProviderSubscription {
  id: string
  customerId: string
  planKey: string
  status: SubscriptionStatus
  amount?: number
  currency?: string
  currentPeriodStart?: string
  currentPeriodEnd?: string
  trialEnd?: string
  cancelAtPeriodEnd?: boolean
  canceledAt?: string
}

export interface ProviderSubscriptionPatch {
  planKey?: string
  priceId?: string
  amount?: number
  currency?: string
  interval?: BillingInterval
  cancelAtPeriodEnd?: boolean
  status?: SubscriptionStatus
}

export interface ProviderInvoiceInput {
  invoiceId: string
  customerId: string
  amount: number
  currency: string
  description?: string
  metadata?: Record<string, unknown>
}

export interface ProviderInvoice {
  id: string
  customerId: string
  amount: number
  currency: string
  status: "draft" | "open" | "paid" | "void"
  hostedUrl?: string
  paidAt?: string
}

export interface ProviderPaymentInput {
  amount: number
  currency: string
  invoiceId?: string
  customerId?: string
  providerCustomerId?: string
  /** Opaque provider payment-method token; never a card number or CVV. */
  paymentMethodToken?: string
  metadata?: Record<string, unknown>
}

export interface ProviderPaymentResult {
  id: string
  status: "succeeded" | "failed" | "pending"
  amount: number
  currency: string
  failureReason?: string
}

export interface ProviderRefundInput {
  paymentId: string
  amount: number
  currency: string
  reason: string
  invoiceId?: string
  metadata?: Record<string, unknown>
}

export interface ProviderRefund {
  id: string
  paymentId: string
  amount: number
  currency: string
  status: RefundStatus
}

export type ProviderWebhookEventType =
  | "checkout.completed"
  | "checkout.failed"
  | "subscription.updated"
  | "subscription.canceled"
  | "invoice.paid"
  | "invoice.payment_failed"
  | "payment.succeeded"
  | "payment.failed"
  | "refund.succeeded"
  | "refund.failed"
  | (string & {})

export interface ProviderWebhookEvent {
  eventId: string
  type: ProviderWebhookEventType
  data: Record<string, unknown>
  occurredAt?: string
}

export interface ProviderWebhookInput {
  payload: string
  signature?: string | null
  timestamp?: string | number | null
  secret?: string
}

export interface ProviderWebhookVerification {
  valid: boolean
  event?: ProviderWebhookEvent
  reason?: string
}

export interface PaymentProvider {
  readonly name: string
  readonly version: string
  createCheckoutSession(input: ProviderCheckoutInput): Promise<ProviderCheckoutSession>
  retrieveCheckoutSession(sessionId: string): Promise<ProviderCheckoutSession | null>
  createSubscription(input: ProviderSubscriptionInput): Promise<ProviderSubscription>
  updateSubscription(id: string, patch: ProviderSubscriptionPatch): Promise<ProviderSubscription>
  cancelSubscription(id: string, input?: {atPeriodEnd?: boolean}): Promise<ProviderSubscription>
  syncSubscription(id: string): Promise<ProviderSubscription | null>
  createInvoice(input: ProviderInvoiceInput): Promise<ProviderInvoice>
  retrieveInvoice(invoiceId: string): Promise<ProviderInvoice | null>
  payInvoice(invoiceId: string, input: ProviderPaymentInput): Promise<ProviderPaymentResult>
  refund(input: ProviderRefundInput): Promise<ProviderRefund>
  verifyWebhook(input: ProviderWebhookInput): Promise<ProviderWebhookVerification> | ProviderWebhookVerification
  health?(): Promise<{status: "pass" | "warn" | "fail"; message?: string}> | {status: "pass" | "warn" | "fail"; message?: string}
}

// ---------------------------------------------------------------------------
// Tax provider contract
// ---------------------------------------------------------------------------

export interface TaxExemptionInput {
  reason: TaxExemptionReason
  certificateId?: string
  validUntil?: string
}

export interface TaxQuoteRequest {
  jurisdiction: string
  amount: number
  currency: string
  customerId?: string | null
  exemption?: TaxExemptionInput
}

export interface TaxProviderQuote {
  rate: number
  name?: string
  inclusive?: boolean
  exempt?: boolean
}

export interface TaxProvider {
  readonly name: string
  quote(input: TaxQuoteRequest): Promise<TaxProviderQuote | null> | TaxProviderQuote | null
}

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

export interface TaxRule {
  jurisdiction: string
  name: string
  /** Decimal rate between 0 and 1 (for example 0.2 for 20% VAT). */
  rate: number
  inclusive?: boolean
}

export interface PaymentsDunningConfig {
  maxAttempts: number
  retryDelaysSeconds: number[]
  graceDays: number
  finalAction: "cancel" | "suspend" | "terminate" | "unpaid"
  channel: "email" | "in_app" | "webhook"
}

export interface PaymentsTrialsConfig {
  maxDays: number
  defaultDays: number
}

export interface PaymentsTaxesConfig {
  rules: TaxRule[]
  requireJurisdiction: boolean
}

export interface PaymentsCheckoutConfig {
  sessionTtlSeconds: number
  webhookToleranceSeconds: number
  successUrl?: string | null
  cancelUrl?: string | null
}

export interface PaymentsProviderConfig {
  name: ProviderName
  mode: "test" | "live"
  apiBaseUrl?: string | null
  webhookToleranceSeconds: number
}

export interface PaymentsPersistenceConfig {
  orm?: "prisma" | "drizzle" | "typeorm" | "kysely" | "sequelize" | "generic"
  dialect: "postgres" | "mysql" | "sqlite"
  directory: string
  tablePrefix: string
  strategy: "row" | "schema" | "database"
  manifest: string
}

export interface PaymentsSecretsConfig {
  apiKeyEnv: string
  webhookSecretEnv: string
}

export interface PaymentsObservabilityConfig {
  logLevel: "debug" | "info" | "warn" | "error" | "silent"
  metrics: boolean
  traces: boolean
}

export interface PaymentsQuotasConfig {
  maxActiveSubscriptions: number
  maxActiveSubscriptionsPerTenant: number | null
  maxCheckoutSessions: number
  maxCheckoutSessionsPerTenant: number | null
}

export interface PaymentsEntitlementsConfig {
  allowPastDue: boolean
  allowCanceled: boolean
  enforceLimits: boolean
}

export interface PaymentsInvoicesConfig {
  dueDays: number
}

export interface PaymentsModuleConfig {
  capabilities: CapabilityId[]
  multiTenant: boolean
  currencies: string[]
  defaultCurrency: string
  intervals: BillingInterval[]
  trials: PaymentsTrialsConfig
  dunning: PaymentsDunningConfig
  entitlements: PaymentsEntitlementsConfig
  invoices: PaymentsInvoicesConfig
  taxes: PaymentsTaxesConfig
  checkout: PaymentsCheckoutConfig
  provider: PaymentsProviderConfig
  secrets: PaymentsSecretsConfig
  persistence: PaymentsPersistenceConfig
  observability: PaymentsObservabilityConfig
  quotas: PaymentsQuotasConfig
}

export interface PaymentsModuleConfigInput {
  capabilities?: CapabilityInput[] | string
  multiTenant?: boolean
  currencies?: string[]
  defaultCurrency?: string
  intervals?: string[]
  trials?: Partial<PaymentsTrialsConfig>
  dunning?: Partial<PaymentsDunningConfig>
  entitlements?: Partial<PaymentsEntitlementsConfig>
  invoices?: Partial<PaymentsInvoicesConfig>
  taxes?: Partial<PaymentsTaxesConfig>
  checkout?: Partial<PaymentsCheckoutConfig>
  provider?: Partial<PaymentsProviderConfig>
  secrets?: Partial<PaymentsSecretsConfig>
  persistence?: Partial<PaymentsPersistenceConfig>
  observability?: Partial<PaymentsObservabilityConfig>
  quotas?: Partial<PaymentsQuotasConfig>
  adapter?: unknown
  hooks?: PaymentsHooks
  now?: () => number
  [key: string]: unknown
}

// ---------------------------------------------------------------------------
// Operation context, hooks and health
// ---------------------------------------------------------------------------

export interface PaymentsOperationContext {
  actorId?: string | null
  tenantId?: string | null
  organizationId?: string | null
  userId?: string | null
  correlationId?: string | null
  requestId?: string | null
  ip?: string | null
  metadata?: Record<string, unknown>
}

export interface PaymentsHooks {
  vault?: {
    encrypt?(value: unknown, input: {tenantId?: string | null; purpose: string}): Promise<unknown> | unknown
    decrypt?(value: unknown, input: {tenantId?: string | null; purpose: string}): Promise<unknown> | unknown
    sign?(value: unknown): Promise<string> | string
  }
  compliance?: {
    evidence?(entry: {
      resourceType: string
      resourceId: string
      action: string
      decision: string
      actorId?: string | null
      tenantId?: string | null
      correlationId?: string | null
      metadata?: Record<string, unknown>
    }): Promise<void> | void
    dsr?(input: {tenantId?: string | null; customerId: string; action: "export" | "delete"}): Promise<unknown> | unknown
  }
  notify?: {
    send?(input: {
      channel: string
      template: string
      recipient?: string
      tenantId?: string | null
      data?: Record<string, unknown>
    }): Promise<void> | void
  }
  workflow?: {
    start?(input: {
      workflowName: string
      input: Record<string, unknown>
      tenantId?: string | null
      correlationId?: string | null
    }): Promise<void> | void
  }
  agents?: {
    resources?(): unknown[]
  }
}

export interface PaymentsHealthCheck {
  name: string
  status: "pass" | "warn" | "fail"
  message?: string
  remediation?: string
}

export interface PaymentsHealthReport {
  status: "healthy" | "degraded" | "unhealthy"
  adapter: string
  adapterVersion: string
  provider: string
  providerVersion: string
  capabilities: CapabilityId[]
  pendingMigrations: string[]
  checks: PaymentsHealthCheck[]
}
