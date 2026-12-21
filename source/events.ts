import {defineEvent, t} from "raiton/contracts"
import {redactSensitive} from "./providers/security.ts"

const envelope = {
  eventId: t.string(),
  occurredAt: t.string(),
  tenantId: t.optional(t.string()),
  actorId: t.optional(t.string()),
  correlationId: t.optional(t.string()),
}

export const PaymentsInstallationCompleted = defineEvent({
  name: "payments.installation.completed",
  version: 1,
  payload: t.object({
    ...envelope,
    capabilities: t.array(t.string()),
    adapter: t.string(),
    provider: t.string(),
  }),
})

export const PaymentsStarted = defineEvent({
  name: "payments.started",
  version: 1,
  payload: t.object({
    ...envelope,
    capabilities: t.array(t.string()),
    adapter: t.string(),
    provider: t.string(),
  }),
})

export const PlanCreated = defineEvent({
  name: "payments.plan.created",
  version: 1,
  payload: t.object({...envelope, planId: t.string(), key: t.string(), version: t.number(), status: t.string()}),
})

export const PlanUpdated = defineEvent({
  name: "payments.plan.updated",
  version: 1,
  payload: t.object({...envelope, planId: t.string(), key: t.string(), version: t.number(), status: t.string()}),
})

export const PriceCreated = defineEvent({
  name: "payments.price.created",
  version: 1,
  payload: t.object({
    ...envelope,
    priceId: t.string(),
    planKey: t.string(),
    currency: t.string(),
    amount: t.number(),
    interval: t.string(),
  }),
})

export const CheckoutCreated = defineEvent({
  name: "payments.checkout.created",
  version: 1,
  payload: t.object({
    ...envelope,
    sessionId: t.string(),
    customerId: t.string(),
    planKey: t.string(),
    amount: t.number(),
    currency: t.string(),
  }),
})

export const CheckoutCompleted = defineEvent({
  name: "payments.checkout.completed",
  version: 1,
  payload: t.object({
    ...envelope,
    sessionId: t.string(),
    customerId: t.string(),
    planKey: t.string(),
    amount: t.number(),
    currency: t.string(),
    subscriptionId: t.optional(t.string()),
  }),
})

export const CheckoutFailed = defineEvent({
  name: "payments.checkout.failed",
  version: 1,
  payload: t.object({...envelope, sessionId: t.string(), reason: t.optional(t.string())}),
})

export const SubscriptionCreated = defineEvent({
  name: "payments.subscription.created",
  version: 1,
  payload: t.object({
    ...envelope,
    subscriptionId: t.string(),
    customerId: t.string(),
    planKey: t.string(),
    status: t.string(),
    amount: t.number(),
    currency: t.string(),
  }),
})

export const SubscriptionUpdated = defineEvent({
  name: "payments.subscription.updated",
  version: 1,
  payload: t.object({
    ...envelope,
    subscriptionId: t.string(),
    status: t.string(),
    planKey: t.optional(t.string()),
    cancelAtPeriodEnd: t.optional(t.boolean()),
  }),
})

export const SubscriptionCanceled = defineEvent({
  name: "payments.subscription.canceled",
  version: 1,
  payload: t.object({
    ...envelope,
    subscriptionId: t.string(),
    customerId: t.string(),
    immediate: t.optional(t.boolean()),
  }),
})

export const SubscriptionRenewed = defineEvent({
  name: "payments.subscription.renewed",
  version: 1,
  payload: t.object({...envelope, subscriptionId: t.string(), periodStart: t.string(), periodEnd: t.string()}),
})

export const EntitlementGranted = defineEvent({
  name: "payments.entitlement.granted",
  version: 1,
  payload: t.object({
    ...envelope,
    entitlementId: t.string(),
    feature: t.string(),
    kind: t.string(),
    limit: t.optional(t.number()),
    subscriptionId: t.optional(t.string()),
    organizationId: t.optional(t.string()),
    userId: t.optional(t.string()),
  }),
})

export const EntitlementRevoked = defineEvent({
  name: "payments.entitlement.revoked",
  version: 1,
  payload: t.object({
    ...envelope,
    entitlementId: t.string(),
    feature: t.string(),
    reason: t.optional(t.string()),
  }),
})

export const UsageRecorded = defineEvent({
  name: "payments.entitlement.usage.recorded",
  version: 1,
  payload: t.object({
    ...envelope,
    entitlementId: t.string(),
    feature: t.string(),
    used: t.number(),
    limit: t.optional(t.number()),
  }),
})

export const InvoiceIssued = defineEvent({
  name: "payments.invoice.issued",
  version: 1,
  payload: t.object({
    ...envelope,
    invoiceId: t.string(),
    number: t.string(),
    customerId: t.string(),
    total: t.number(),
    currency: t.string(),
    subscriptionId: t.optional(t.string()),
  }),
})

export const InvoicePaid = defineEvent({
  name: "payments.invoice.paid",
  version: 1,
  payload: t.object({
    ...envelope,
    invoiceId: t.string(),
    number: t.string(),
    customerId: t.string(),
    total: t.number(),
    currency: t.string(),
  }),
})

export const InvoiceVoided = defineEvent({
  name: "payments.invoice.voided",
  version: 1,
  payload: t.object({...envelope, invoiceId: t.string(), number: t.string(), reason: t.optional(t.string())}),
})

export const InvoiceDisputed = defineEvent({
  name: "payments.invoice.disputed",
  version: 1,
  payload: t.object({...envelope, invoiceId: t.string(), number: t.string(), reason: t.string()}),
})

export const CreditNoteCreated = defineEvent({
  name: "payments.credit-note.created",
  version: 1,
  payload: t.object({
    ...envelope,
    creditNoteId: t.string(),
    invoiceId: t.string(),
    amount: t.number(),
    reason: t.string(),
  }),
})

export const PaymentSucceeded = defineEvent({
  name: "payments.payment.succeeded",
  version: 1,
  payload: t.object({
    ...envelope,
    paymentId: t.string(),
    invoiceId: t.optional(t.string()),
    customerId: t.string(),
    amount: t.number(),
    currency: t.string(),
  }),
})

export const PaymentFailed = defineEvent({
  name: "payments.payment.failed",
  version: 1,
  payload: t.object({
    ...envelope,
    paymentId: t.string(),
    invoiceId: t.optional(t.string()),
    customerId: t.string(),
    amount: t.number(),
    currency: t.string(),
    reason: t.optional(t.string()),
  }),
})

export const RefundCreated = defineEvent({
  name: "payments.refund.created",
  version: 1,
  payload: t.object({
    ...envelope,
    refundId: t.string(),
    paymentId: t.string(),
    invoiceId: t.optional(t.string()),
    amount: t.number(),
    currency: t.string(),
    status: t.string(),
  }),
})

export const DunningScheduled = defineEvent({
  name: "payments.dunning.scheduled",
  version: 1,
  payload: t.object({
    ...envelope,
    subscriptionId: t.string(),
    invoiceId: t.optional(t.string()),
    attempts: t.number(),
  }),
})

export const DunningAttempted = defineEvent({
  name: "payments.dunning.attempted",
  version: 1,
  payload: t.object({
    ...envelope,
    attemptId: t.string(),
    subscriptionId: t.string(),
    invoiceId: t.optional(t.string()),
    attemptNumber: t.number(),
    result: t.string(),
    nextAction: t.optional(t.string()),
    nextAttemptAt: t.optional(t.string()),
  }),
})

export const DunningExhausted = defineEvent({
  name: "payments.dunning.exhausted",
  version: 1,
  payload: t.object({
    ...envelope,
    subscriptionId: t.string(),
    invoiceId: t.optional(t.string()),
    finalAction: t.string(),
    attempts: t.number(),
  }),
})

export const ReconciliationMismatch = defineEvent({
  name: "payments.reconciliation.mismatch",
  version: 1,
  payload: t.object({
    ...envelope,
    exceptionId: t.string(),
    provider: t.string(),
    kind: t.string(),
    eventId: t.optional(t.string()),
    message: t.string(),
  }),
})

export const ReconciliationProcessed = defineEvent({
  name: "payments.reconciliation.processed",
  version: 1,
  payload: t.object({
    ...envelope,
    eventId: t.string(),
    eventType: t.string(),
    status: t.string(),
  }),
})

export const TaxQuoted = defineEvent({
  name: "payments.tax.quoted",
  version: 1,
  payload: t.object({
    ...envelope,
    jurisdiction: t.string(),
    rate: t.number(),
    taxAmount: t.number(),
    total: t.number(),
    currency: t.string(),
    exempt: t.optional(t.boolean()),
  }),
})

export const AuditRecorded = defineEvent({
  name: "payments.audit.recorded",
  version: 1,
  payload: t.object({
    ...envelope,
    auditId: t.string(),
    resourceType: t.string(),
    resourceId: t.string(),
    action: t.string(),
    decision: t.string(),
  }),
})

export const PAYMENTS_EVENTS = {
  InstallationCompleted: PaymentsInstallationCompleted,
  Started: PaymentsStarted,
  PlanCreated,
  PlanUpdated,
  PriceCreated,
  CheckoutCreated,
  CheckoutCompleted,
  CheckoutFailed,
  SubscriptionCreated,
  SubscriptionUpdated,
  SubscriptionCanceled,
  SubscriptionRenewed,
  EntitlementGranted,
  EntitlementRevoked,
  UsageRecorded,
  InvoiceIssued,
  InvoicePaid,
  InvoiceVoided,
  InvoiceDisputed,
  CreditNoteCreated,
  PaymentSucceeded,
  PaymentFailed,
  RefundCreated,
  DunningScheduled,
  DunningAttempted,
  DunningExhausted,
  ReconciliationMismatch,
  ReconciliationProcessed,
  TaxQuoted,
  AuditRecorded,
} as const

export interface PublishedPaymentsEvent {
  name: string
  version: number
  occurredAt: string
  payload: Record<string, unknown>
  metadata: {
    actorId?: string | null
    tenantId?: string | null
    correlationId?: string | null
  }
}

export type PaymentsEventListener = (event: PublishedPaymentsEvent) => void | Promise<void>

export function sanitizeSecrets<T>(value: T): T {
  return redactSensitive(value)
}

/**
 * Lifecycle event publisher. It publishes typed, timestamped envelopes to
 * local subscribers and never fails when no listener is registered. An
 * optional host publisher (for example Raiton's EventBus) receives the same
 * contract definition and sanitized payload.
 */
export class PaymentsEventPublisher {
  private readonly listeners = new Set<PaymentsEventListener>()
  private readonly history: PublishedPaymentsEvent[] = []
  private host?: (definition: any, payload: any, metadata: any) => Promise<unknown>

  constructor(private readonly now: () => number = () => Date.now()) {}

  setHost(host: ((definition: any, payload: any, metadata: any) => Promise<unknown>) | undefined): this {
    this.host = host
    return this
  }

  on(listener: PaymentsEventListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  published(): PublishedPaymentsEvent[] {
    return this.history.map(event => structuredClone(event))
  }

  async publish(
    definition: {name: string; version?: number},
    payload: Record<string, unknown>,
    metadata: {actorId?: string | null; tenantId?: string | null; correlationId?: string | null} = {},
  ): Promise<PublishedPaymentsEvent> {
    const occurredAt = new Date(this.now()).toISOString()
    const event: PublishedPaymentsEvent = {
      name: definition.name,
      version: definition.version ?? 1,
      occurredAt,
      payload: redactSensitive({...payload, occurredAt}),
      metadata: {...metadata},
    }
    this.history.push(event)
    for (const listener of this.listeners) {
      try {
        await listener(event)
      } catch {
        // A failing consumer never breaks the payment transition.
      }
    }
    if (this.host) {
      try {
        await this.host(definition, event.payload, metadata)
      } catch {
        // The host bus outage is retried by the host; local consistency remains.
      }
    }
    return event
  }
}
