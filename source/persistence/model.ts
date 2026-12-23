import type {CapabilityId} from "../types.ts"

export const MODEL_VERSION = 1
export const GENERATOR_VERSION = "0.1.0-beta.2"

export type EntityArtifact = "schema" | "model" | "repository" | "migration" | "adapter"
export const DEFAULT_ARTIFACTS: EntityArtifact[] = ["schema", "model", "migration", "adapter"]

export type FieldType = "uuid" | "string" | "text" | "number" | "boolean" | "timestamp" | "json" | "enum"

export interface CanonicalField {
  name: string
  type: FieldType
  nullable?: boolean
  unique?: boolean
  index?: boolean
  reference?: string
  sensitivity?: "public" | "personal" | "encrypted"
}

export interface CanonicalEntity {
  name: string
  table: string
  capability: CapabilityId
  fields: CanonicalField[]
  constraints: string[]
  indexes: string[][]
  dependencies: string[]
}

const base: CanonicalField[] = [
  {name: "id", type: "uuid", unique: true},
  {name: "created_at", type: "timestamp"},
  {name: "updated_at", type: "timestamp"},
  {name: "tenant_id", type: "uuid", nullable: true, index: true},
]

function entity(
  name: string,
  table: string,
  capability: CapabilityId,
  fields: CanonicalField[],
  options: Partial<Pick<CanonicalEntity, "constraints" | "indexes" | "dependencies">> = {},
): CanonicalEntity {
  return {
    name,
    table,
    capability,
    fields: [...base, ...fields],
    constraints: options.constraints ?? [],
    indexes: options.indexes ?? [],
    dependencies: options.dependencies ?? [],
  }
}

/**
 * Canonical persistence model. No card data column exists by design: only
 * provider session, subscription, invoice and payment references are stored.
 */
export const CANONICAL_ENTITIES: CanonicalEntity[] = [
  entity("Customer", "customer", "checkout", [
    {name: "email", type: "string", index: true, sensitivity: "personal"},
    {name: "name", type: "string", sensitivity: "personal"},
    {name: "organization_id", type: "string", nullable: true, index: true},
    {name: "user_id", type: "string", nullable: true, index: true},
    {name: "currency", type: "string"},
    {name: "jurisdiction", type: "string", nullable: true},
    {name: "tax_id", type: "string", nullable: true, sensitivity: "personal"},
    {name: "provider_customer_id", type: "string", nullable: true},
    {name: "metadata", type: "json", nullable: true},
  ], {constraints: ["uq(tenant_id, email)"]}),
  entity("Plan", "plan", "plans", [
    {name: "key", type: "string", index: true},
    {name: "name", type: "string"},
    {name: "description", type: "text", nullable: true},
    {name: "version", type: "number"},
    {name: "status", type: "enum", index: true},
    {name: "entitlements", type: "json"},
    {name: "metadata", type: "json", nullable: true},
  ], {constraints: ["uq(tenant_id, key, version)"]}),
  entity("Price", "price", "plans", [
    {name: "plan_id", type: "uuid", reference: "Plan", index: true},
    {name: "plan_key", type: "string", index: true},
    {name: "currency", type: "string"},
    {name: "amount", type: "number"},
    {name: "interval", type: "enum"},
    {name: "trial_days", type: "number"},
    {name: "proration", type: "enum"},
    {name: "billing_mode", type: "enum"},
    {name: "status", type: "enum", index: true},
    {name: "provider_price_id", type: "string", nullable: true},
  ], {dependencies: ["Plan"]}),
  entity("CheckoutSession", "checkout_session", "checkout", [
    {name: "customer_id", type: "uuid", reference: "Customer", index: true},
    {name: "plan_id", type: "uuid", reference: "Plan"},
    {name: "plan_key", type: "string"},
    {name: "plan_version", type: "number"},
    {name: "price_id", type: "uuid", reference: "Price"},
    {name: "amount", type: "number"},
    {name: "currency", type: "string"},
    {name: "interval", type: "enum"},
    {name: "status", type: "enum", index: true},
    {name: "idempotency_key", type: "string", unique: true},
    {name: "provider", type: "string"},
    {name: "provider_session_id", type: "string", unique: true},
    {name: "redirect_url", type: "text"},
    {name: "expires_at", type: "timestamp", index: true},
    {name: "success_url", type: "text", nullable: true},
    {name: "cancel_url", type: "text", nullable: true},
    {name: "subscription_id", type: "uuid", nullable: true},
    {name: "failure_reason", type: "string", nullable: true},
    {name: "completed_at", type: "timestamp", nullable: true},
    {name: "metadata", type: "json", nullable: true},
  ], {dependencies: ["Customer", "Plan", "Price"]}),
  entity("Subscription", "subscription", "subscriptions", [
    {name: "customer_id", type: "uuid", reference: "Customer", index: true},
    {name: "organization_id", type: "string", nullable: true, index: true},
    {name: "plan_id", type: "uuid", reference: "Plan"},
    {name: "plan_key", type: "string"},
    {name: "plan_version", type: "number"},
    {name: "price_id", type: "uuid", reference: "Price"},
    {name: "status", type: "enum", index: true},
    {name: "currency", type: "string"},
    {name: "amount", type: "number"},
    {name: "interval", type: "enum"},
    {name: "trial_start", type: "timestamp", nullable: true},
    {name: "trial_end", type: "timestamp", nullable: true},
    {name: "current_period_start", type: "timestamp"},
    {name: "current_period_end", type: "timestamp", index: true},
    {name: "cancel_at_period_end", type: "boolean"},
    {name: "canceled_at", type: "timestamp", nullable: true},
    {name: "ended_at", type: "timestamp", nullable: true},
    {name: "past_due_since", type: "timestamp", nullable: true},
    {name: "provider", type: "string"},
    {name: "provider_subscription_id", type: "string", nullable: true, index: true},
    {name: "checkout_session_id", type: "uuid", nullable: true},
    {name: "metadata", type: "json", nullable: true},
  ], {dependencies: ["Customer", "Plan", "Price"]}),
  entity("Entitlement", "entitlement", "entitlements", [
    {name: "subscription_id", type: "uuid", nullable: true, index: true},
    {name: "customer_id", type: "uuid", nullable: true, index: true},
    {name: "organization_id", type: "string", nullable: true, index: true},
    {name: "user_id", type: "string", nullable: true, index: true},
    {name: "plan_key", type: "string", nullable: true},
    {name: "feature", type: "string", index: true},
    {name: "kind", type: "enum"},
    {name: "enabled", type: "boolean"},
    {name: "limit_value", type: "number", nullable: true},
    {name: "used", type: "number"},
    {name: "status", type: "enum", index: true},
    {name: "source", type: "enum"},
    {name: "reason", type: "string", nullable: true},
    {name: "valid_until", type: "timestamp", nullable: true},
  ], {indexes: [["tenant_id", "feature", "status"]], dependencies: ["Subscription"]}),
  entity("Invoice", "invoice", "invoices", [
    {name: "number", type: "string", unique: true},
    {name: "customer_id", type: "uuid", reference: "Customer", index: true},
    {name: "subscription_id", type: "uuid", nullable: true, index: true},
    {name: "organization_id", type: "string", nullable: true},
    {name: "status", type: "enum", index: true},
    {name: "currency", type: "string"},
    {name: "subtotal", type: "number"},
    {name: "discount_amount", type: "number"},
    {name: "tax_amount", type: "number"},
    {name: "total", type: "number"},
    {name: "amount_paid", type: "number"},
    {name: "amount_due", type: "number"},
    {name: "line_items", type: "json"},
    {name: "discounts", type: "json"},
    {name: "taxes", type: "json"},
    {name: "jurisdiction", type: "string", nullable: true},
    {name: "credit_notes", type: "json"},
    {name: "issued_at", type: "timestamp", nullable: true},
    {name: "due_at", type: "timestamp", nullable: true, index: true},
    {name: "paid_at", type: "timestamp", nullable: true},
    {name: "voided_at", type: "timestamp", nullable: true},
    {name: "disputed", type: "boolean"},
    {name: "dispute_reason", type: "string", nullable: true},
    {name: "pdf", type: "text", nullable: true},
    {name: "provider", type: "string"},
    {name: "provider_invoice_id", type: "string", nullable: true, index: true},
    {name: "checkout_session_id", type: "uuid", nullable: true},
    {name: "period_start", type: "timestamp", nullable: true},
    {name: "period_end", type: "timestamp", nullable: true},
    {name: "metadata", type: "json", nullable: true},
  ], {constraints: ["uq(tenant_id, number)"], dependencies: ["Customer", "Subscription"]}),
  entity("Payment", "payment", "invoices", [
    {name: "invoice_id", type: "uuid", nullable: true, reference: "Invoice", index: true},
    {name: "subscription_id", type: "uuid", nullable: true, index: true},
    {name: "customer_id", type: "uuid", reference: "Customer", index: true},
    {name: "provider", type: "string"},
    {name: "provider_payment_id", type: "string", unique: true},
    {name: "amount", type: "number"},
    {name: "currency", type: "string"},
    {name: "status", type: "enum", index: true},
    {name: "failure_reason", type: "string", nullable: true},
    {name: "metadata", type: "json", nullable: true},
  ], {dependencies: ["Invoice", "Customer"]}),
  entity("Refund", "refund", "invoices", [
    {name: "payment_id", type: "uuid", reference: "Payment", index: true},
    {name: "invoice_id", type: "uuid", nullable: true, index: true},
    {name: "customer_id", type: "uuid", reference: "Customer"},
    {name: "amount", type: "number"},
    {name: "currency", type: "string"},
    {name: "reason", type: "string"},
    {name: "status", type: "enum", index: true},
    {name: "provider", type: "string"},
    {name: "provider_refund_id", type: "string", nullable: true, index: true},
    {name: "credit_note_id", type: "string", nullable: true},
  ], {dependencies: ["Payment", "Invoice"]}),
  entity("DunningAttempt", "dunning_attempt", "dunning", [
    {name: "subscription_id", type: "uuid", reference: "Subscription", index: true},
    {name: "invoice_id", type: "uuid", nullable: true, index: true},
    {name: "customer_id", type: "uuid", reference: "Customer"},
    {name: "attempt_number", type: "number"},
    {name: "due_at", type: "timestamp", index: true},
    {name: "channel", type: "enum"},
    {name: "status", type: "enum", index: true},
    {name: "result", type: "string", nullable: true},
    {name: "next_action", type: "enum", nullable: true},
    {name: "attempted_at", type: "timestamp", nullable: true},
  ], {constraints: ["uq(subscription_id, attempt_number)"], dependencies: ["Subscription", "Invoice"]}),
  entity("Audit", "audit", "foundation", [
    {name: "actor_id", type: "string", nullable: true, index: true},
    {name: "resource_type", type: "string", index: true},
    {name: "resource_id", type: "string", index: true},
    {name: "action", type: "string"},
    {name: "decision", type: "string"},
    {name: "correlation_id", type: "string", nullable: true},
    {name: "at", type: "timestamp"},
    {name: "metadata", type: "json", nullable: true},
  ]),
  entity("IdempotencyRecord", "idempotency", "foundation", [
    {name: "key", type: "string", index: true},
    {name: "operation", type: "string"},
    {name: "status", type: "enum"},
    {name: "request_hash", type: "string"},
    {name: "result", type: "json", nullable: true},
  ], {constraints: ["uq(tenant_id, key, operation)"]}),
  entity("ProviderEventRecord", "provider_event", "checkout", [
    {name: "provider", type: "string"},
    {name: "event_id", type: "string", index: true},
    {name: "event_type", type: "string"},
    {name: "payload", type: "json"},
    {name: "received_at", type: "timestamp"},
    {name: "processed_at", type: "timestamp", nullable: true},
    {name: "status", type: "enum", index: true},
    {name: "related_subscription_id", type: "uuid", nullable: true},
    {name: "related_invoice_id", type: "uuid", nullable: true},
    {name: "related_checkout_session_id", type: "uuid", nullable: true},
    {name: "message", type: "text", nullable: true},
  ], {constraints: ["uq(provider, event_id)"]}),
  entity("ReconciliationException", "reconciliation_exception", "subscriptions", [
    {name: "provider", type: "string"},
    {name: "kind", type: "enum", index: true},
    {name: "event_id", type: "string", nullable: true},
    {name: "subscription_id", type: "uuid", nullable: true, index: true},
    {name: "invoice_id", type: "uuid", nullable: true, index: true},
    {name: "checkout_session_id", type: "uuid", nullable: true},
    {name: "message", type: "text"},
    {name: "details", type: "json", nullable: true},
    {name: "status", type: "enum", index: true},
    {name: "resolved_at", type: "timestamp", nullable: true},
  ]),
  entity("TaxExemption", "tax_exemption", "taxes", [
    {name: "customer_id", type: "uuid", nullable: true, index: true},
    {name: "jurisdiction", type: "string", nullable: true},
    {name: "reason", type: "enum"},
    {name: "certificate_id", type: "string", nullable: true},
    {name: "valid_until", type: "timestamp", nullable: true},
    {name: "status", type: "enum", index: true},
  ], {dependencies: ["Customer"]}),
]

export function entityForCapabilities(capabilities: string[]): CanonicalEntity[] {
  const set = new Set(capabilities)
  return CANONICAL_ENTITIES.filter(entity => set.has(entity.capability))
}
