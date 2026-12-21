import {PAYMENTS_ERRORS, PaymentsError, isPaymentsError} from "../errors.ts"
import * as eventsModule from "../events.ts"
import {assertNoCardData, redactSensitive} from "../providers/security.ts"
import type {
  CheckoutSession,
  Invoice,
  PaymentsAdapter,
  PaymentsOperationContext,
  ProviderEventRecord,
  ProviderWebhookEvent,
  ReconciliationException,
  Subscription,
} from "../types.ts"
import type {PaymentsKernel} from "../kernel.ts"
import {requireString} from "./helpers.ts"

export interface ReconciliationWebhookInput {
  payload: string
  signature?: string | null
  timestamp?: string | number | null
}

export interface ReconciliationResult {
  duplicate: boolean
  status: "processed" | "ignored" | "mismatch" | "duplicate"
  eventId: string
  eventType?: string
  providerEventId?: string
  exceptionId?: string
  message?: string
  result?: Record<string, unknown>
}

export interface DriftReport {
  checkedSubscriptions: number
  checkedInvoices: number
  exceptions: ReconciliationException[]
}

interface DispatchOutcome {
  status: "processed" | "ignored" | "mismatch"
  message?: string
  relatedSubscriptionId?: string | null
  relatedInvoiceId?: string | null
  relatedCheckoutSessionId?: string | null
  exceptionId?: string
  result?: Record<string, unknown>
}

const SUBSCRIPTION_STATUSES = ["trialing", "active", "past_due", "canceled", "unpaid"] as const

function sameTenant(recordTenant: string | null | undefined, tenant: string | null): boolean {
  return (recordTenant ?? null) === tenant
}

/**
 * Reconciliation: verifies provider webhooks, applies them idempotently by
 * event id, detects mismatches and lists exceptions.
 */
export class ReconciliationService {
  constructor(private readonly kernel: PaymentsKernel) {}

  private requiredCapability(eventType: string) {
    if (eventType.startsWith("checkout.")) return "checkout" as const
    if (eventType.startsWith("subscription.")) return "subscriptions" as const
    if (eventType.startsWith("invoice.") || eventType.startsWith("refund.")) return "invoices" as const
    if (eventType.startsWith("payment.")) {
      return this.kernel.config.capabilities.includes("invoices") ? "invoices" as const : "checkout" as const
    }
    return null
  }

  private async createException(
    adapter: PaymentsAdapter,
    tenant: string | null,
    input: {
      provider: string
      kind: ReconciliationException["kind"]
      eventId?: string | null
      subscriptionId?: string | null
      invoiceId?: string | null
      checkoutSessionId?: string | null
      message: string
      details?: Record<string, unknown>
    },
    ctx: PaymentsOperationContext,
  ): Promise<ReconciliationException> {
    const exception = await adapter.reconciliation.create({
      tenantId: tenant,
      provider: input.provider,
      kind: input.kind,
      eventId: input.eventId ?? null,
      subscriptionId: input.subscriptionId ?? null,
      invoiceId: input.invoiceId ?? null,
      checkoutSessionId: input.checkoutSessionId ?? null,
      message: input.message,
      ...(input.details ? {details: redactSensitive(input.details)} : {}),
      status: "open",
      resolvedAt: null,
    })
    await this.kernel.publish(eventsModule.ReconciliationMismatch, {
      exceptionId: exception.id,
      provider: exception.provider,
      kind: exception.kind,
      ...(exception.eventId ? {eventId: exception.eventId} : {}),
      message: exception.message,
    }, ctx)
    await this.kernel.recordAudit("reconciliation-exception", exception.id, "reconciliation.mismatch", exception.kind, ctx, {
      provider: exception.provider,
      ...(exception.eventId ? {eventId: exception.eventId} : {}),
      ...(exception.subscriptionId ? {subscriptionId: exception.subscriptionId} : {}),
      ...(exception.invoiceId ? {invoiceId: exception.invoiceId} : {}),
    })
    return exception
  }

  private async findSession(adapter: PaymentsAdapter, tenant: string | null, data: Record<string, unknown>): Promise<CheckoutSession | null> {
    const reference = typeof data.sessionId === "string"
      ? data.sessionId
      : typeof data.checkoutSessionId === "string" ? data.checkoutSessionId : null
    if (!reference) return null
    const byProvider = await adapter.checkoutSessions.findOne({tenantId: tenant as any, providerSessionId: reference})
    if (byProvider && sameTenant(byProvider.tenantId, tenant)) return byProvider
    const byId = await adapter.checkoutSessions.findById(reference)
    if (byId && sameTenant(byId.tenantId, tenant)) return byId
    return null
  }

  private async findSubscription(adapter: PaymentsAdapter, tenant: string | null, data: Record<string, unknown>): Promise<Subscription | null> {
    const reference = typeof data.subscriptionId === "string"
      ? data.subscriptionId
      : typeof data.providerSubscriptionId === "string" ? data.providerSubscriptionId : null
    if (!reference) return null
    const byProvider = await adapter.subscriptions.findOne({tenantId: tenant as any, providerSubscriptionId: reference})
    if (byProvider && sameTenant(byProvider.tenantId, tenant)) return byProvider
    const byId = await adapter.subscriptions.findById(reference)
    if (byId && sameTenant(byId.tenantId, tenant)) return byId
    return null
  }

  private async findInvoice(adapter: PaymentsAdapter, tenant: string | null, data: Record<string, unknown>): Promise<Invoice | null> {
    const reference = typeof data.providerInvoiceId === "string"
      ? data.providerInvoiceId
      : typeof data.invoiceId === "string" ? data.invoiceId : null
    if (!reference) return null
    const byProvider = await adapter.invoices.findOne({tenantId: tenant as any, providerInvoiceId: reference})
    if (byProvider && sameTenant(byProvider.tenantId, tenant)) return byProvider
    const byId = await adapter.invoices.findById(reference)
    if (byId && sameTenant(byId.tenantId, tenant)) return byId
    return null
  }

  private async handleCheckoutCompleted(
    adapter: PaymentsAdapter,
    tenant: string | null,
    event: ProviderWebhookEvent,
    ctx: PaymentsOperationContext,
  ): Promise<DispatchOutcome> {
    const data = event.data
    const session = await this.findSession(adapter, tenant, data)
    if (!session) {
      const exception = await this.createException(adapter, tenant, {
        provider: this.kernel.provider.name,
        kind: "missing_locally",
        eventId: event.eventId,
        message: `Session de checkout introuvable pour l'événement ${event.eventId}.`,
        details: {sessionId: data.sessionId ?? null},
      }, ctx)
      return {status: "mismatch", exceptionId: exception.id, message: exception.message}
    }
    if (data.amount !== undefined && data.amount !== null && Number(data.amount) !== session.amount) {
      const exception = await this.createException(adapter, tenant, {
        provider: this.kernel.provider.name,
        kind: "amount_mismatch",
        eventId: event.eventId,
        checkoutSessionId: session.id,
        message: `Montant fournisseur ${Number(data.amount)} différent du montant local ${session.amount}.`,
        details: {expected: session.amount, received: Number(data.amount), sessionId: session.id},
      }, ctx)
      return {status: "mismatch", exceptionId: exception.id, message: exception.message, relatedCheckoutSessionId: session.id}
    }
    if (data.currency && String(data.currency).toUpperCase() !== session.currency) {
      const exception = await this.createException(adapter, tenant, {
        provider: this.kernel.provider.name,
        kind: "currency_mismatch",
        eventId: event.eventId,
        checkoutSessionId: session.id,
        message: `Devise fournisseur ${String(data.currency)} différente de la devise locale ${session.currency}.`,
        details: {expected: session.currency, received: String(data.currency).toUpperCase(), sessionId: session.id},
      }, ctx)
      return {status: "mismatch", exceptionId: exception.id, message: exception.message, relatedCheckoutSessionId: session.id}
    }
    if (session.status === "completed") {
      return {
        status: "processed",
        relatedCheckoutSessionId: session.id,
        relatedSubscriptionId: session.subscriptionId ?? null,
        result: {alreadyCompleted: true, sessionId: session.id, subscriptionId: session.subscriptionId ?? null},
      }
    }
    if (session.status !== "pending") {
      const exception = await this.createException(adapter, tenant, {
        provider: this.kernel.provider.name,
        kind: "status_mismatch",
        eventId: event.eventId,
        checkoutSessionId: session.id,
        message: `Webhook de succès reçu pour une session au statut local ${session.status}.`,
        details: {localStatus: session.status, providerStatus: "complete", sessionId: session.id},
      }, ctx)
      return {status: "mismatch", exceptionId: exception.id, message: exception.message, relatedCheckoutSessionId: session.id}
    }
    let subscriptionId: string | null = null
    if (this.kernel.config.capabilities.includes("subscriptions")) {
      const subscription = await this.kernel.subscriptions.completeFromCheckout(session, data, ctx)
      subscriptionId = subscription?.id ?? null
    } else {
      await adapter.checkoutSessions.update(session.id, {
        status: "completed",
        completedAt: this.kernel.iso(),
        failureReason: null,
      })
      const payment = await adapter.payments.create({
        tenantId: tenant,
        invoiceId: null,
        subscriptionId: null,
        customerId: session.customerId,
        provider: this.kernel.provider.name,
        providerPaymentId: typeof data.paymentId === "string" ? data.paymentId : `checkout:${session.providerSessionId}`,
        amount: session.amount,
        currency: session.currency,
        status: "succeeded",
      })
      await this.kernel.publish(eventsModule.PaymentSucceeded, {
        paymentId: payment.id,
        customerId: payment.customerId,
        amount: payment.amount,
        currency: payment.currency,
      }, ctx)
    }
    await this.kernel.publish(eventsModule.CheckoutCompleted, {
      sessionId: session.id,
      customerId: session.customerId,
      planKey: session.planKey,
      amount: session.amount,
      currency: session.currency,
      ...(subscriptionId ? {subscriptionId} : {}),
    }, ctx)
    await this.kernel.recordAudit("checkout", session.id, "checkout.completed", "completed", ctx, {
      eventId: event.eventId,
      ...(subscriptionId ? {subscriptionId} : {}),
    })
    return {
      status: "processed",
      relatedCheckoutSessionId: session.id,
      relatedSubscriptionId: subscriptionId,
      result: {sessionId: session.id, subscriptionId},
    }
  }

  private async handleCheckoutFailed(
    adapter: PaymentsAdapter,
    tenant: string | null,
    event: ProviderWebhookEvent,
    ctx: PaymentsOperationContext,
  ): Promise<DispatchOutcome> {
    const data = event.data
    const session = await this.findSession(adapter, tenant, data)
    if (!session) {
      const exception = await this.createException(adapter, tenant, {
        provider: this.kernel.provider.name,
        kind: "missing_locally",
        eventId: event.eventId,
        message: `Session de checkout introuvable pour l'événement ${event.eventId}.`,
        details: {sessionId: data.sessionId ?? null},
      }, ctx)
      return {status: "mismatch", exceptionId: exception.id, message: exception.message}
    }
    if (session.status === "failed" || session.status === "canceled" || session.status === "expired") {
      return {
        status: "processed",
        relatedCheckoutSessionId: session.id,
        result: {alreadyFailed: true, sessionId: session.id},
      }
    }
    if (session.status === "completed") {
      const exception = await this.createException(adapter, tenant, {
        provider: this.kernel.provider.name,
        kind: "status_mismatch",
        eventId: event.eventId,
        checkoutSessionId: session.id,
        message: `Webhook d'échec reçu pour une session déjà complétée.`,
        details: {localStatus: session.status, providerStatus: "failed", sessionId: session.id},
      }, ctx)
      return {status: "mismatch", exceptionId: exception.id, message: exception.message, relatedCheckoutSessionId: session.id}
    }
    const reason = typeof data.reason === "string" ? data.reason : "payment_failed"
    await adapter.checkoutSessions.update(session.id, {status: "failed", failureReason: reason})
    await this.kernel.publish(eventsModule.CheckoutFailed, {sessionId: session.id, reason}, ctx)
    await this.kernel.recordAudit("checkout", session.id, "checkout.failed", "failed", ctx, {
      eventId: event.eventId, reason,
    })
    return {status: "processed", relatedCheckoutSessionId: session.id, result: {sessionId: session.id, status: "failed"}}
  }

  private mapSubscriptionStatus(value: unknown): Subscription["status"] | null {
    return typeof value === "string" && (SUBSCRIPTION_STATUSES as readonly string[]).includes(value)
      ? value as Subscription["status"]
      : null
  }

  private async handleSubscriptionEvent(
    adapter: PaymentsAdapter,
    tenant: string | null,
    event: ProviderWebhookEvent,
    ctx: PaymentsOperationContext,
    canceled: boolean,
  ): Promise<DispatchOutcome> {
    const data = event.data
    const subscription = await this.findSubscription(adapter, tenant, data)
    if (!subscription) {
      const exception = await this.createException(adapter, tenant, {
        provider: this.kernel.provider.name,
        kind: "missing_locally",
        eventId: event.eventId,
        message: `Abonnement introuvable pour l'événement ${event.eventId}.`,
        details: {subscriptionId: data.subscriptionId ?? null},
      }, ctx)
      return {status: "mismatch", exceptionId: exception.id, message: exception.message}
    }
    if (data.amount !== undefined && data.amount !== null && Number(data.amount) !== subscription.amount) {
      const exception = await this.createException(adapter, tenant, {
        provider: this.kernel.provider.name,
        kind: "amount_mismatch",
        eventId: event.eventId,
        subscriptionId: subscription.id,
        message: `Montant fournisseur ${Number(data.amount)} différent du montant local ${subscription.amount}.`,
        details: {expected: subscription.amount, received: Number(data.amount), subscriptionId: subscription.id},
      }, ctx)
      return {status: "mismatch", exceptionId: exception.id, message: exception.message, relatedSubscriptionId: subscription.id}
    }
    if (data.currency && String(data.currency).toUpperCase() !== subscription.currency) {
      const exception = await this.createException(adapter, tenant, {
        provider: this.kernel.provider.name,
        kind: "currency_mismatch",
        eventId: event.eventId,
        subscriptionId: subscription.id,
        message: `Devise fournisseur ${String(data.currency)} différente de la devise locale ${subscription.currency}.`,
        details: {expected: subscription.currency, received: String(data.currency).toUpperCase(), subscriptionId: subscription.id},
      }, ctx)
      return {status: "mismatch", exceptionId: exception.id, message: exception.message, relatedSubscriptionId: subscription.id}
    }
    const mapped = canceled ? "canceled" : this.mapSubscriptionStatus(data.status) ?? subscription.status
    const nowIso = this.kernel.iso()
    const patch: Partial<Subscription> = {status: mapped}
    if (typeof data.cancelAtPeriodEnd === "boolean") patch.cancelAtPeriodEnd = data.cancelAtPeriodEnd
    if (mapped === "canceled") {
      patch.cancelAtPeriodEnd = false
      patch.canceledAt = subscription.canceledAt ?? nowIso
      patch.endedAt = subscription.endedAt ?? nowIso
    }
    const updated = (await adapter.subscriptions.update(subscription.id, patch))!
    if (mapped === "canceled") {
      if (this.kernel.config.capabilities.includes("dunning")) {
        await this.kernel.dunning.cancelForSubscription(updated.id, ctx, "provider_canceled")
      }
      if (!this.kernel.config.entitlements.allowCanceled && this.kernel.config.capabilities.includes("entitlements")) {
        await this.kernel.entitlements.revokeForSubscription(updated.id, ctx, "subscription_canceled")
      }
      await this.kernel.publish(eventsModule.SubscriptionCanceled, {
        subscriptionId: updated.id,
        customerId: updated.customerId,
        immediate: typeof data.immediate === "boolean" ? data.immediate : false,
      }, ctx)
    } else {
      await this.kernel.publish(eventsModule.SubscriptionUpdated, {
        subscriptionId: updated.id,
        status: updated.status,
        planKey: updated.planKey,
        cancelAtPeriodEnd: updated.cancelAtPeriodEnd,
      }, ctx)
    }
    await this.kernel.recordAudit("subscription", updated.id, canceled ? "subscription.canceled" : "subscription.updated", "synced", ctx, {
      eventId: event.eventId, status: updated.status,
    })
    return {status: "processed", relatedSubscriptionId: updated.id, result: {subscriptionId: updated.id, status: updated.status}}
  }

  private async handleInvoicePaid(
    adapter: PaymentsAdapter,
    tenant: string | null,
    event: ProviderWebhookEvent,
    ctx: PaymentsOperationContext,
  ): Promise<DispatchOutcome> {
    const data = event.data
    const invoice = await this.findInvoice(adapter, tenant, data)
    if (!invoice) {
      const exception = await this.createException(adapter, tenant, {
        provider: this.kernel.provider.name,
        kind: "missing_locally",
        eventId: event.eventId,
        message: `Facture introuvable pour l'événement ${event.eventId}.`,
        details: {invoiceId: data.invoiceId ?? null},
      }, ctx)
      return {status: "mismatch", exceptionId: exception.id, message: exception.message}
    }
    if (invoice.status === "paid") {
      return {status: "processed", relatedInvoiceId: invoice.id, result: {alreadyPaid: true, invoiceId: invoice.id}}
    }
    if (data.amount !== undefined && data.amount !== null && Number(data.amount) !== invoice.total) {
      const exception = await this.createException(adapter, tenant, {
        provider: this.kernel.provider.name,
        kind: "amount_mismatch",
        eventId: event.eventId,
        invoiceId: invoice.id,
        message: `Montant fournisseur ${Number(data.amount)} différent du total local ${invoice.total}.`,
        details: {expected: invoice.total, received: Number(data.amount), invoiceId: invoice.id},
      }, ctx)
      return {status: "mismatch", exceptionId: exception.id, message: exception.message, relatedInvoiceId: invoice.id}
    }
    if (data.currency && String(data.currency).toUpperCase() !== invoice.currency) {
      const exception = await this.createException(adapter, tenant, {
        provider: this.kernel.provider.name,
        kind: "currency_mismatch",
        eventId: event.eventId,
        invoiceId: invoice.id,
        message: `Devise fournisseur ${String(data.currency)} différente de la devise locale ${invoice.currency}.`,
        details: {expected: invoice.currency, received: String(data.currency).toUpperCase(), invoiceId: invoice.id},
      }, ctx)
      return {status: "mismatch", exceptionId: exception.id, message: exception.message, relatedInvoiceId: invoice.id}
    }
    if (invoice.status === "void" || invoice.status === "draft") {
      const exception = await this.createException(adapter, tenant, {
        provider: this.kernel.provider.name,
        kind: "status_mismatch",
        eventId: event.eventId,
        invoiceId: invoice.id,
        message: `Paiement fournisseur reçu pour une facture au statut local ${invoice.status}.`,
        details: {localStatus: invoice.status, providerStatus: "paid", invoiceId: invoice.id},
      }, ctx)
      return {status: "mismatch", exceptionId: exception.id, message: exception.message, relatedInvoiceId: invoice.id}
    }
    const settled = await this.kernel.invoices.markPaid(invoice.id, {
      ...(typeof data.paymentId === "string" ? {providerPaymentId: data.paymentId} : {}),
    }, ctx)
    await this.kernel.recordAudit("invoice", invoice.id, "reconciliation.invoice.paid", "reconciled", ctx, {
      eventId: event.eventId,
      ...(settled.payment ? {paymentId: settled.payment.id} : {}),
    })
    return {
      status: "processed",
      relatedInvoiceId: settled.invoice.id,
      relatedSubscriptionId: settled.invoice.subscriptionId ?? null,
      result: {invoiceId: settled.invoice.id, paymentId: settled.payment?.id ?? null},
    }
  }

  private async handleInvoicePaymentFailed(
    adapter: PaymentsAdapter,
    tenant: string | null,
    event: ProviderWebhookEvent,
    ctx: PaymentsOperationContext,
  ): Promise<DispatchOutcome> {
    const data = event.data
    const invoice = await this.findInvoice(adapter, tenant, data)
    if (!invoice) {
      const exception = await this.createException(adapter, tenant, {
        provider: this.kernel.provider.name,
        kind: "missing_locally",
        eventId: event.eventId,
        message: `Facture introuvable pour l'événement ${event.eventId}.`,
        details: {invoiceId: data.invoiceId ?? null},
      }, ctx)
      return {status: "mismatch", exceptionId: exception.id, message: exception.message}
    }
    if (invoice.status === "paid" || invoice.status === "void") {
      return {status: "ignored", relatedInvoiceId: invoice.id, message: `Facture déjà ${invoice.status}.`, result: {ignored: true, invoiceId: invoice.id}}
    }
    const reason = typeof data.reason === "string" ? data.reason : "payment_failed"
    const providerPaymentId = typeof data.paymentId === "string" ? data.paymentId : `failed:${event.eventId}`
    let payment = await adapter.payments.findOne({tenantId: tenant as any, providerPaymentId})
    if (payment && !sameTenant(payment.tenantId, tenant)) payment = null
    if (!payment) {
      payment = await adapter.payments.create({
        tenantId: tenant,
        invoiceId: invoice.id,
        subscriptionId: invoice.subscriptionId ?? null,
        customerId: invoice.customerId,
        provider: this.kernel.provider.name,
        providerPaymentId,
        amount: invoice.amountDue || invoice.total,
        currency: invoice.currency,
        status: "failed",
        failureReason: reason,
      })
      await this.kernel.publish(eventsModule.PaymentFailed, {
        paymentId: payment.id,
        invoiceId: invoice.id,
        customerId: invoice.customerId,
        amount: payment.amount,
        currency: payment.currency,
        reason,
      }, ctx)
    }
    let subscriptionId: string | null = null
    if (invoice.subscriptionId) {
      const subscription = await adapter.subscriptions.findById(invoice.subscriptionId)
      if (subscription && sameTenant(subscription.tenantId, tenant) && subscription.status !== "canceled") {
        subscriptionId = subscription.id
        if (subscription.status !== "past_due" || !subscription.pastDueSince) {
          const nowIso = this.kernel.iso()
          const updated = (await adapter.subscriptions.update(subscription.id, {
            status: "past_due",
            pastDueSince: subscription.pastDueSince ?? nowIso,
          }))!
          await this.kernel.publish(eventsModule.SubscriptionUpdated, {
            subscriptionId: updated.id,
            status: updated.status,
            planKey: updated.planKey,
            cancelAtPeriodEnd: updated.cancelAtPeriodEnd,
          }, ctx)
        }
        if (this.kernel.config.capabilities.includes("dunning")) {
          await this.kernel.dunning.onPaymentFailure({
            subscriptionId: subscription.id,
            invoiceId: invoice.id,
            reason,
            paymentId: payment.id,
          }, ctx)
        }
      }
    }
    await this.kernel.recordAudit("invoice", invoice.id, "invoice.payment.failed", "failed", ctx, {
      eventId: event.eventId, paymentId: payment.id, reason,
    })
    return {
      status: "processed",
      relatedInvoiceId: invoice.id,
      relatedSubscriptionId: subscriptionId,
      result: {invoiceId: invoice.id, paymentId: payment.id, subscriptionId},
    }
  }

  private async handleRefundEvent(
    adapter: PaymentsAdapter,
    tenant: string | null,
    event: ProviderWebhookEvent,
    ctx: PaymentsOperationContext,
    succeeded: boolean,
  ): Promise<DispatchOutcome> {
    const data = event.data
    const reference = typeof data.refundId === "string"
      ? data.refundId
      : typeof data.providerRefundId === "string" ? data.providerRefundId : typeof data.id === "string" ? data.id : null
    let refund = null
    if (reference) {
      const byProvider = await adapter.refunds.findOne({tenantId: tenant as any, providerRefundId: reference})
      if (byProvider && sameTenant(byProvider.tenantId, tenant)) refund = byProvider
      if (!refund) {
        const byId = await adapter.refunds.findById(reference)
        if (byId && sameTenant(byId.tenantId, tenant)) refund = byId
      }
    }
    if (!refund) {
      const exception = await this.createException(adapter, tenant, {
        provider: this.kernel.provider.name,
        kind: "missing_locally",
        eventId: event.eventId,
        message: `Remboursement introuvable pour l'événement ${event.eventId}.`,
        details: {refundId: reference},
      }, ctx)
      return {status: "mismatch", exceptionId: exception.id, message: exception.message}
    }
    if (data.amount !== undefined && data.amount !== null && Number(data.amount) !== refund.amount) {
      const exception = await this.createException(adapter, tenant, {
        provider: this.kernel.provider.name,
        kind: "amount_mismatch",
        eventId: event.eventId,
        invoiceId: refund.invoiceId ?? null,
        message: `Montant de remboursement fournisseur ${Number(data.amount)} différent du montant local ${refund.amount}.`,
        details: {expected: refund.amount, received: Number(data.amount), refundId: refund.id},
      }, ctx)
      return {status: "mismatch", exceptionId: exception.id, message: exception.message}
    }
    const status = succeeded ? "succeeded" : "failed"
    const updated = (await adapter.refunds.update(refund.id, {status}))!
    await this.kernel.recordAudit("refund", updated.id, "reconciliation.refund", status, ctx, {eventId: event.eventId})
    return {status: "processed", relatedInvoiceId: updated.invoiceId ?? null, result: {refundId: updated.id, status}}
  }

  private async dispatch(
    adapter: PaymentsAdapter,
    tenant: string | null,
    event: ProviderWebhookEvent,
    ctx: PaymentsOperationContext,
  ): Promise<DispatchOutcome> {
    switch (event.type) {
      case "checkout.completed":
        return this.handleCheckoutCompleted(adapter, tenant, event, ctx)
      case "checkout.failed":
        return this.handleCheckoutFailed(adapter, tenant, event, ctx)
      case "subscription.updated":
        return this.handleSubscriptionEvent(adapter, tenant, event, ctx, false)
      case "subscription.canceled":
        return this.handleSubscriptionEvent(adapter, tenant, event, ctx, true)
      case "invoice.paid":
        return this.handleInvoicePaid(adapter, tenant, event, ctx)
      case "invoice.payment_failed":
        return this.handleInvoicePaymentFailed(adapter, tenant, event, ctx)
      case "payment.succeeded":
        if (typeof event.data.invoiceId === "string" || typeof event.data.providerInvoiceId === "string") {
          return this.handleInvoicePaid(adapter, tenant, event, ctx)
        }
        return {status: "ignored", message: "Événement de paiement sans facture associée.", result: {ignored: true}}
      case "payment.failed":
        if (typeof event.data.invoiceId === "string" || typeof event.data.providerInvoiceId === "string") {
          return this.handleInvoicePaymentFailed(adapter, tenant, event, ctx)
        }
        return {status: "ignored", message: "Événement de paiement sans facture associée.", result: {ignored: true}}
      case "refund.succeeded":
        return this.handleRefundEvent(adapter, tenant, event, ctx, true)
      case "refund.failed":
        return this.handleRefundEvent(adapter, tenant, event, ctx, false)
      default:
        return {status: "ignored", message: `Type d'événement non géré: ${event.type}.`, result: {ignored: true}}
    }
  }

  async handleWebhook(
    input: ReconciliationWebhookInput,
    ctx: PaymentsOperationContext = {},
  ): Promise<ReconciliationResult> {
    const payload = requireString(input.payload, "payload", PAYMENTS_ERRORS.WEBHOOK_INVALID)
    const tenant = this.kernel.tenantOf(ctx)
    const secret = this.kernel.webhookSecret()
    let verification
    try {
      verification = await this.kernel.provider.verifyWebhook({
        payload,
        signature: input.signature ?? null,
        timestamp: input.timestamp ?? null,
        secret,
      })
    } catch {
      await this.kernel.recordAudit("webhook", "unknown", "webhook.received", "denied", ctx, {
        provider: this.kernel.provider.name, reason: "verification_failed",
      })
      throw new PaymentsError(PAYMENTS_ERRORS.WEBHOOK_INVALID, {
        provider: this.kernel.provider.name, reason: "verification_failed",
      })
    }
    if (!verification.valid || !verification.event) {
      const reason = verification.reason ?? "invalid_signature"
      await this.kernel.recordAudit("webhook", "unknown", "webhook.received", "denied", ctx, {
        provider: this.kernel.provider.name, reason,
      })
      throw new PaymentsError(PAYMENTS_ERRORS.WEBHOOK_INVALID, {
        provider: this.kernel.provider.name,
        reason,
      })
    }
    const event = verification.event
    const required = this.requiredCapability(event.type)
    if (required) {
      this.kernel.assertCapability(required)
    } else if (!["checkout", "subscriptions", "invoices", "dunning"].some(capability =>
      this.kernel.config.capabilities.includes(capability as any))) {
      this.kernel.assertCapability("checkout")
    }
    assertNoCardData(event.data, "reconciliation.handleWebhook")
    const adapter = this.kernel.adapter
    const sanitizedPayload = redactSensitive({
      eventId: event.eventId,
      type: event.type,
      data: event.data,
      ...(event.occurredAt ? {occurredAt: event.occurredAt} : {}),
    }) as Record<string, unknown>
    return adapter.transaction(async adapter => {
      const existing = await adapter.providerEvents.findOne({
        tenantId: tenant as any, provider: this.kernel.provider.name, eventId: event.eventId,
      })
      if (existing && sameTenant(existing.tenantId, tenant)) {
        const duplicate: ReconciliationResult = {
          duplicate: true,
          status: "duplicate",
          eventId: event.eventId,
          eventType: event.type,
          providerEventId: existing.id,
          message: "Événement déjà traité (déduplication par identifiant).",
        }
        await this.kernel.recordAudit("webhook", existing.id, "webhook.duplicate", "duplicate", ctx, {
          eventId: event.eventId, eventType: event.type,
        })
        return duplicate
      }
      const receivedAt = this.kernel.iso()
      const record = await adapter.providerEvents.create({
        tenantId: tenant,
        provider: this.kernel.provider.name,
        eventId: event.eventId,
        eventType: event.type,
        payload: sanitizedPayload,
        receivedAt,
        processedAt: null,
        status: "processing",
        relatedSubscriptionId: null,
        relatedInvoiceId: null,
        relatedCheckoutSessionId: null,
        message: null,
      })
      const outcome = await this.dispatch(adapter, tenant, event, ctx)
      const updatedEvent: ProviderEventRecord = (await adapter.providerEvents.update(record.id, {
        status: outcome.status,
        processedAt: this.kernel.iso(),
        relatedSubscriptionId: outcome.relatedSubscriptionId ?? null,
        relatedInvoiceId: outcome.relatedInvoiceId ?? null,
        relatedCheckoutSessionId: outcome.relatedCheckoutSessionId ?? null,
        message: outcome.message ?? null,
      }))!
      await this.kernel.recordAudit("webhook", updatedEvent.id, "webhook.processed", outcome.status, ctx, {
        eventId: event.eventId,
        eventType: event.type,
        status: outcome.status,
        ...(outcome.exceptionId ? {exceptionId: outcome.exceptionId} : {}),
      })
      await this.kernel.publish(eventsModule.ReconciliationProcessed, {
        eventId: event.eventId,
        eventType: event.type,
        status: outcome.status,
      }, ctx)
      return {
        duplicate: false,
        status: outcome.status,
        eventId: event.eventId,
        eventType: event.type,
        providerEventId: updatedEvent.id,
        ...(outcome.exceptionId ? {exceptionId: outcome.exceptionId} : {}),
        ...(outcome.message ? {message: outcome.message} : {}),
        ...(outcome.result ? {result: outcome.result} : {}),
      }
    })
  }

  async detectDrift(ctx: PaymentsOperationContext = {}): Promise<DriftReport> {
    if (!this.kernel.config.capabilities.includes("subscriptions") && !this.kernel.config.capabilities.includes("invoices")) {
      this.kernel.assertCapability("subscriptions")
    }
    const adapter = this.kernel.adapter
    const tenant = this.kernel.tenantOf(ctx)
    const provider = this.kernel.provider
    const exceptions: ReconciliationException[] = []
    const subscriptionCandidates = this.kernel.config.capabilities.includes("subscriptions")
      ? (await adapter.subscriptions.findMany({tenantId: tenant as any})).filter(subscription =>
          sameTenant(subscription.tenantId, tenant)
          && Boolean(subscription.providerSubscriptionId)
          && ["trialing", "active", "past_due"].includes(subscription.status))
      : []
    const invoiceCandidates = this.kernel.config.capabilities.includes("invoices")
      ? (await adapter.invoices.findMany({tenantId: tenant as any})).filter(invoice =>
          sameTenant(invoice.tenantId, tenant)
          && invoice.status === "open"
          && Boolean(invoice.providerInvoiceId))
      : []
    for (const subscription of subscriptionCandidates) {
      try {
        const remote = await provider.syncSubscription(subscription.providerSubscriptionId!)
        if (!remote) {
          const exception = await this.createException(adapter, tenant, {
            provider: provider.name,
            kind: "missing_provider",
            subscriptionId: subscription.id,
            message: `Abonnement ${subscription.id} absent chez le fournisseur.`,
          }, ctx)
          exceptions.push(exception)
          continue
        }
        if (remote.status !== subscription.status) {
          const existing = await adapter.reconciliation.findOne({
            tenantId: tenant as any, subscriptionId: subscription.id, kind: "status_mismatch", status: "open",
          })
          if (existing && sameTenant(existing.tenantId, tenant)) {
            exceptions.push(existing)
          } else {
            const exception = await this.createException(adapter, tenant, {
              provider: provider.name,
              kind: "status_mismatch",
              subscriptionId: subscription.id,
              message: `Statut fournisseur ${remote.status} différent du statut local ${subscription.status}.`,
              details: {localStatus: subscription.status, providerStatus: remote.status},
            }, ctx)
            exceptions.push(exception)
          }
        }
        if (remote.amount !== undefined && remote.amount !== subscription.amount) {
          const exception = await this.createException(adapter, tenant, {
            provider: provider.name,
            kind: "amount_mismatch",
            subscriptionId: subscription.id,
            message: `Montant fournisseur ${remote.amount} différent du montant local ${subscription.amount}.`,
            details: {expected: subscription.amount, received: remote.amount},
          }, ctx)
          exceptions.push(exception)
        }
        if (remote.currency && remote.currency.toUpperCase() !== subscription.currency) {
          const exception = await this.createException(adapter, tenant, {
            provider: provider.name,
            kind: "currency_mismatch",
            subscriptionId: subscription.id,
            message: `Devise fournisseur ${remote.currency} différente de la devise locale ${subscription.currency}.`,
            details: {expected: subscription.currency, received: remote.currency.toUpperCase()},
          }, ctx)
          exceptions.push(exception)
        }
      } catch (error) {
        const exception = await this.createException(adapter, tenant, {
          provider: provider.name,
          kind: "provider_error",
          subscriptionId: subscription.id,
          message: `Synchronisation fournisseur impossible: ${isPaymentsError(error) ? error.code : "erreur inconnue"}.`,
        }, ctx)
        exceptions.push(exception)
      }
    }
    for (const invoice of invoiceCandidates) {
      try {
        const remote = await provider.retrieveInvoice(invoice.providerInvoiceId!)
        if (!remote) {
          const exception = await this.createException(adapter, tenant, {
            provider: provider.name,
            kind: "missing_provider",
            invoiceId: invoice.id,
            message: `Facture ${invoice.number} absente chez le fournisseur.`,
          }, ctx)
          exceptions.push(exception)
          continue
        }
        if (remote.status !== invoice.status) {
          const existing = await adapter.reconciliation.findOne({
            tenantId: tenant as any, invoiceId: invoice.id, kind: "status_mismatch", status: "open",
          })
          if (existing && sameTenant(existing.tenantId, tenant)) {
            exceptions.push(existing)
          } else {
            const exception = await this.createException(adapter, tenant, {
              provider: provider.name,
              kind: "status_mismatch",
              invoiceId: invoice.id,
              message: `Statut fournisseur ${remote.status} différent du statut local ${invoice.status}.`,
              details: {localStatus: invoice.status, providerStatus: remote.status},
            }, ctx)
            exceptions.push(exception)
          }
        }
        if (remote.amount !== invoice.total) {
          const exception = await this.createException(adapter, tenant, {
            provider: provider.name,
            kind: "amount_mismatch",
            invoiceId: invoice.id,
            message: `Montant fournisseur ${remote.amount} différent du total local ${invoice.total}.`,
            details: {expected: invoice.total, received: remote.amount},
          }, ctx)
          exceptions.push(exception)
        }
      } catch (error) {
        const exception = await this.createException(adapter, tenant, {
          provider: provider.name,
          kind: "provider_error",
          invoiceId: invoice.id,
          message: `Vérification fournisseur impossible: ${isPaymentsError(error) ? error.code : "erreur inconnue"}.`,
        }, ctx)
        exceptions.push(exception)
      }
    }
    return {
      checkedSubscriptions: subscriptionCandidates.length,
      checkedInvoices: invoiceCandidates.length,
      exceptions,
    }
  }

  async listExceptions(
    ctx: PaymentsOperationContext = {},
    filter: {status?: ReconciliationException["status"]; subscriptionId?: string; invoiceId?: string} = {},
  ): Promise<ReconciliationException[]> {
    const tenant = this.kernel.tenantOf(ctx)
    const exceptions = (await this.kernel.adapter.reconciliation.findMany({
      tenantId: tenant as any,
      ...(filter.status ? {status: filter.status} : {}),
      ...(filter.subscriptionId ? {subscriptionId: filter.subscriptionId} : {}),
      ...(filter.invoiceId ? {invoiceId: filter.invoiceId} : {}),
    })).filter(exception => sameTenant(exception.tenantId, tenant))
    return exceptions.sort((left, right) => left.createdAt.localeCompare(right.createdAt))
  }

  async resolveException(id: string, ctx: PaymentsOperationContext = {}): Promise<ReconciliationException> {
    const adapter = this.kernel.adapter
    const tenant = this.kernel.tenantOf(ctx)
    const exception = await adapter.reconciliation.findById(id)
    if (!exception || !sameTenant(exception.tenantId, tenant)) {
      throw new PaymentsError(PAYMENTS_ERRORS.RECONCILIATION_NOT_FOUND, {exceptionId: id})
    }
    if (exception.status === "resolved") return exception
    const updated = (await adapter.reconciliation.update(id, {
      status: "resolved",
      resolvedAt: this.kernel.iso(),
    }))!
    await this.kernel.recordAudit("reconciliation-exception", id, "reconciliation.resolved", "resolved", ctx, {
      kind: exception.kind,
    })
    return updated
  }

  async listEvents(
    ctx: PaymentsOperationContext = {},
    filter: {status?: ProviderEventRecord["status"]; eventType?: string; limit?: number} = {},
  ): Promise<ProviderEventRecord[]> {
    const tenant = this.kernel.tenantOf(ctx)
    const events = (await this.kernel.adapter.providerEvents.findMany({
      tenantId: tenant as any,
      ...(filter.status ? {status: filter.status} : {}),
      ...(filter.eventType ? {eventType: filter.eventType} : {}),
    })).filter(event => sameTenant(event.tenantId, tenant))
      .sort((left, right) => left.receivedAt.localeCompare(right.receivedAt))
    if (filter.limit !== undefined) return events.slice(-Math.max(0, filter.limit))
    return events
  }
}
