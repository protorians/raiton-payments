import {CommandHandler, QueryHandler} from "raiton/cqrs"
import {Hookable} from "raiton/framework"
import {PaymentsRuntime, type PaymentsKernel} from "../kernel.ts"
import type {PaymentsOperationContext} from "../types.ts"
import * as C from "./contracts.ts"

function kernel(): PaymentsKernel {
  return PaymentsRuntime.require()
}

function ctxOf(payload: Record<string, any>): PaymentsOperationContext {
  return {
    actorId: payload.actorId ?? null,
    tenantId: payload.tenantId ?? null,
    organizationId: payload.organizationId ?? null,
    userId: payload.userId ?? null,
    correlationId: payload.correlationId ?? null,
  }
}

@Hookable()
@CommandHandler(C.CreatePlanCommand)
export class CreatePlanHandler {
  async handle(message: any) {
    return kernel().plans.createPlan(message.payload, ctxOf(message.payload))
  }
}

@Hookable()
@CommandHandler(C.UpdatePlanCommand)
export class UpdatePlanHandler {
  async handle(message: any) {
    return kernel().plans.updatePlan(message.payload.planId, message.payload, ctxOf(message.payload))
  }
}

@Hookable()
@CommandHandler(C.CreatePriceCommand)
export class CreatePriceHandler {
  async handle(message: any) {
    return kernel().plans.createPrice(message.payload, ctxOf(message.payload))
  }
}

@Hookable()
@QueryHandler(C.ListPlansQuery)
export class ListPlansHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().plans.listPlans(ctxOf(p), {
      ...(p.key ? {key: p.key} : {}),
      ...(p.status ? {status: p.status} : {}),
    })
  }
}

@Hookable()
@CommandHandler(C.CreateCheckoutCommand)
export class CreateCheckoutHandler {
  async handle(message: any) {
    return kernel().checkout.createSession(message.payload, ctxOf(message.payload))
  }
}

@Hookable()
@QueryHandler(C.GetCheckoutSessionQuery)
export class GetCheckoutSessionHandler {
  async handle(message: any) {
    return kernel().checkout.status(message.payload.sessionId, ctxOf(message.payload))
  }
}

@Hookable()
@CommandHandler(C.CompleteCheckoutWebhookCommand)
export class CompleteCheckoutWebhookHandler {
  async handle(message: any) {
    return kernel().checkout.handleWebhook(message.payload, ctxOf(message.payload))
  }
}

@Hookable()
@CommandHandler(C.SubscribeCommand)
export class SubscribeHandler {
  async handle(message: any) {
    return kernel().subscriptions.create(message.payload, ctxOf(message.payload))
  }
}

@Hookable()
@CommandHandler(C.UpgradeSubscriptionCommand)
export class UpgradeSubscriptionHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().subscriptions.changePlan(p.subscriptionId, p, ctxOf(p))
  }
}

@Hookable()
@CommandHandler(C.DowngradeSubscriptionCommand)
export class DowngradeSubscriptionHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().subscriptions.changePlan(p.subscriptionId, p, ctxOf(p))
  }
}

@Hookable()
@CommandHandler(C.CancelSubscriptionCommand)
export class CancelSubscriptionHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().subscriptions.cancel(p.subscriptionId, p, ctxOf(p))
  }
}

@Hookable()
@CommandHandler(C.RenewSubscriptionCommand)
export class RenewSubscriptionHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().subscriptions.renew(p.subscriptionId, {autoPay: p.autoPay}, ctxOf(p))
  }
}

@Hookable()
@QueryHandler(C.GetSubscriptionQuery)
export class GetSubscriptionHandler {
  async handle(message: any) {
    return kernel().subscriptions.get(message.payload.subscriptionId, ctxOf(message.payload))
  }
}

@Hookable()
@QueryHandler(C.ListSubscriptionsQuery)
export class ListSubscriptionsHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().subscriptions.list(ctxOf(p), {
      ...(p.customerId ? {customerId: p.customerId} : {}),
      ...(p.status ? {status: p.status} : {}),
      ...(p.organizationId ? {organizationId: p.organizationId} : {}),
    })
  }
}

@Hookable()
@QueryHandler(C.CheckEntitlementQuery)
export class CheckEntitlementHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().entitlements.check({
      feature: p.feature,
      ...(p.organizationId ? {organizationId: p.organizationId} : {}),
      ...(p.userId ? {userId: p.userId} : {}),
      ...(p.planKey ? {planKey: p.planKey} : {}),
      ...(p.quantity !== undefined ? {quantity: p.quantity} : {}),
    }, ctxOf(p))
  }
}

@Hookable()
@QueryHandler(C.ListEntitlementsQuery)
export class ListEntitlementsHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().entitlements.list(ctxOf(p), {
      ...(p.feature ? {feature: p.feature} : {}),
      ...(p.organizationId ? {organizationId: p.organizationId} : {}),
      ...(p.userId ? {userId: p.userId} : {}),
      ...(p.subscriptionId ? {subscriptionId: p.subscriptionId} : {}),
      ...(p.customerId ? {customerId: p.customerId} : {}),
      ...(p.planKey ? {planKey: p.planKey} : {}),
      ...(p.status ? {status: p.status} : {}),
    })
  }
}

@Hookable()
@CommandHandler(C.GrantEntitlementCommand)
export class GrantEntitlementHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().entitlements.grant({
      feature: p.feature,
      ...(p.kind ? {kind: p.kind} : {}),
      ...(p.limit !== undefined ? {limit: p.limit} : {}),
      ...(p.customerId ? {customerId: p.customerId} : {}),
      ...(p.subscriptionId ? {subscriptionId: p.subscriptionId} : {}),
      ...(p.organizationId ? {organizationId: p.organizationId} : {}),
      ...(p.userId ? {userId: p.userId} : {}),
      ...(p.planKey ? {planKey: p.planKey} : {}),
      ...(p.validUntil ? {validUntil: p.validUntil} : {}),
      ...(p.reason ? {reason: p.reason} : {}),
    }, ctxOf(p))
  }
}

@Hookable()
@CommandHandler(C.ConsumeEntitlementCommand)
export class ConsumeEntitlementHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().entitlements.consume({
      feature: p.feature,
      ...(p.quantity !== undefined ? {quantity: p.quantity} : {}),
      ...(p.organizationId ? {organizationId: p.organizationId} : {}),
      ...(p.userId ? {userId: p.userId} : {}),
      ...(p.planKey ? {planKey: p.planKey} : {}),
    }, ctxOf(p))
  }
}

@Hookable()
@CommandHandler(C.CreateInvoiceCommand)
export class CreateInvoiceHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().invoices.create({
      customerId: p.customerId,
      lineItems: p.lineItems,
      ...(p.subscriptionId ? {subscriptionId: p.subscriptionId} : {}),
      ...(p.currency ? {currency: p.currency} : {}),
      ...(p.discounts ? {discounts: p.discounts} : {}),
      ...(p.jurisdiction ? {jurisdiction: p.jurisdiction} : {}),
      ...(p.dueDays !== undefined ? {dueDays: p.dueDays} : {}),
      ...(p.status ? {status: p.status} : {}),
      ...(p.idempotencyKey ? {idempotencyKey: p.idempotencyKey} : {}),
      ...(p.periodStart ? {periodStart: p.periodStart} : {}),
      ...(p.periodEnd ? {periodEnd: p.periodEnd} : {}),
      ...(p.metadata ? {metadata: p.metadata} : {}),
    }, ctxOf(p))
  }
}

@Hookable()
@CommandHandler(C.PayInvoiceCommand)
export class PayInvoiceHandler {
  async handle(message: any) {
    return kernel().invoices.payInvoice(message.payload.invoiceId, ctxOf(message.payload))
  }
}

@Hookable()
@QueryHandler(C.GetInvoiceQuery)
export class GetInvoiceHandler {
  async handle(message: any) {
    return kernel().invoices.get(message.payload.invoiceId, ctxOf(message.payload))
  }
}

@Hookable()
@QueryHandler(C.ListInvoicesQuery)
export class ListInvoicesHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().invoices.list(ctxOf(p), {
      ...(p.customerId ? {customerId: p.customerId} : {}),
      ...(p.subscriptionId ? {subscriptionId: p.subscriptionId} : {}),
      ...(p.status ? {status: p.status} : {}),
      ...(p.overdue !== undefined ? {overdue: p.overdue} : {}),
    })
  }
}

@Hookable()
@CommandHandler(C.CreditInvoiceCommand)
export class CreditInvoiceHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().invoices.creditInvoice(p.invoiceId, {amount: p.amount, reason: p.reason}, ctxOf(p))
  }
}

@Hookable()
@CommandHandler(C.VoidInvoiceCommand)
export class VoidInvoiceHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().invoices.voidInvoice(p.invoiceId, p.reason, ctxOf(p))
  }
}

@Hookable()
@QueryHandler(C.ExportAccountingQuery)
export class ExportAccountingHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().invoices.exportAccounting(p.format ?? "json", {
      ...(p.from ? {from: p.from} : {}),
      ...(p.to ? {to: p.to} : {}),
      ...(p.status ? {status: p.status} : {}),
    }, ctxOf(p))
  }
}

@Hookable()
@QueryHandler(C.TaxQuoteQuery)
export class TaxQuoteHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().taxes.quote({
      amount: p.amount,
      jurisdiction: p.jurisdiction,
      ...(p.currency ? {currency: p.currency} : {}),
      ...(p.customerId ? {customerId: p.customerId} : {}),
      ...(p.exemption ? {exemption: p.exemption} : {}),
    }, ctxOf(p))
  }
}

@Hookable()
@CommandHandler(C.ProcessDunningCommand)
export class ProcessDunningHandler {
  async handle(message: any) {
    return kernel().dunning.processDue(ctxOf(message.payload))
  }
}

@Hookable()
@QueryHandler(C.ListDunningQuery)
export class ListDunningHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().dunning.list(ctxOf(p), {
      ...(p.subscriptionId ? {subscriptionId: p.subscriptionId} : {}),
      ...(p.invoiceId ? {invoiceId: p.invoiceId} : {}),
      ...(p.status ? {status: p.status} : {}),
      ...(p.customerId ? {customerId: p.customerId} : {}),
    })
  }
}

@Hookable()
@CommandHandler(C.ReconcileWebhookCommand)
export class ReconcileWebhookHandler {
  async handle(message: any) {
    return kernel().reconciliation.handleWebhook(message.payload, ctxOf(message.payload))
  }
}

@Hookable()
@QueryHandler(C.ReconcileStatusQuery)
export class ReconcileStatusHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().reconciliation.listExceptions(ctxOf(p), {
      ...(p.status ? {status: p.status} : {}),
      ...(p.subscriptionId ? {subscriptionId: p.subscriptionId} : {}),
      ...(p.invoiceId ? {invoiceId: p.invoiceId} : {}),
    })
  }
}

@Hookable()
@CommandHandler(C.DetectDriftCommand)
export class DetectDriftHandler {
  async handle(message: any) {
    return kernel().reconciliation.detectDrift(ctxOf(message.payload))
  }
}

@Hookable()
@QueryHandler(C.PaymentsHealthQuery)
export class PaymentsHealthHandler {
  async handle() {
    return kernel().health()
  }
}
