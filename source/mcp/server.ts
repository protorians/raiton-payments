import "reflect-metadata"
import {Hookable, McpArg, McpServer, McpTool} from "raiton/framework"
import {PaymentsRuntime} from "../kernel.ts"
import type {PaymentsOperationContext} from "../types.ts"

function payments() {
  return PaymentsRuntime.require()
}

function ctxOf(
  actorId?: string,
  tenantId?: string,
  correlationId?: string,
  organizationId?: string,
  userId?: string,
): PaymentsOperationContext {
  return {
    actorId: actorId ?? "agent",
    tenantId: tenantId ?? null,
    organizationId: organizationId ?? null,
    userId: userId ?? null,
    correlationId: correlationId ?? null,
  }
}

/**
 * MCP surface of @raiton/payments. Every tool delegates to the same kernel
 * service as REST, GraphQL and the CLI. Scopes and rate limiting are enforced
 * by Raiton before the method runs; card data is rejected fail-closed.
 */
@Hookable()
@McpServer({
  name: "payments",
  version: "0.1.0-beta.2",
  description: "Paiements et facturation : checkout, abonnements, entitlements, factures, taxes et dunning.",
  path: "/mcp/payments",
  rateLimitPerMinute: 60,
})
export class PaymentsMcpServer {
  @McpTool({
    name: "payments.checkout",
    description: "Créer une session de checkout bornée et idempotente.",
    scopes: ["payments:checkout"],
    annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: true},
  })
  checkout(
    @McpArg("idempotencyKey", "Clé d'idempotence") idempotencyKey: string,
    @McpArg("planKey", "Clé du plan") planKey: string,
    @McpArg("customerId", "Client existant") customerId?: string,
    @McpArg("email", "Email pour un nouveau client") email?: string,
    @McpArg("priceId", "Prix explicite") priceId?: string,
    @McpArg("actorId", "Acteur") actorId?: string,
    @McpArg("tenantId", "Tenant") tenantId?: string,
    @McpArg("correlationId", "Corrélation") correlationId?: string,
  ) {
    return payments().checkout.createSession({
      idempotencyKey,
      planKey,
      ...(customerId ? {customerId} : {}),
      ...(!customerId && email ? {customer: {email}} : {}),
      ...(priceId ? {priceId} : {}),
    }, ctxOf(actorId, tenantId, correlationId))
  }

  @McpTool({
    name: "payments.subscribe",
    description: "Créer, modifier ou annuler un abonnement.",
    scopes: ["payments:subscribe"],
    annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: false},
  })
  async subscribe(
    @McpArg("planKey", "Clé du plan cible") planKey: string,
    @McpArg("customerId", "Client existant") customerId?: string,
    @McpArg("email", "Email pour un nouveau client") email?: string,
    @McpArg("subscriptionId", "Abonnement à modifier ou annuler") subscriptionId?: string,
    @McpArg("action", "create, upgrade, downgrade ou cancel") action?: string,
    @McpArg("trialDays", "Jours d'essai") trialDays?: number,
    @McpArg("actorId", "Acteur") actorId?: string,
    @McpArg("tenantId", "Tenant") tenantId?: string,
    @McpArg("correlationId", "Corrélation") correlationId?: string,
  ): Promise<any> {
    const ctx = ctxOf(actorId, tenantId, correlationId)
    if (subscriptionId && action === "cancel") {
      return payments().subscriptions.cancel(subscriptionId, {immediate: true}, ctx)
    }
    if (subscriptionId && (action === "upgrade" || action === "downgrade" || action === "change")) {
      return payments().subscriptions.changePlan(subscriptionId, {planKey}, ctx)
    }
    return payments().subscriptions.create({
      planKey,
      ...(customerId ? {customerId} : {}),
      ...(!customerId && email ? {customer: {email}} : {}),
      ...(trialDays !== undefined ? {trialDays: Number(trialDays)} : {}),
    }, ctx)
  }

  @McpTool({
    name: "payments.entitlement",
    description: "Vérifier un droit ou une limite côté serveur.",
    scopes: ["payments:entitlement:read"],
    annotations: {readOnlyHint: true, destructiveHint: false, idempotentHint: true},
  })
  entitlement(
    @McpArg("feature", "Feature ou limite") feature: string,
    @McpArg("organizationId", "Organisation") organizationId?: string,
    @McpArg("userId", "Utilisateur") userId?: string,
    @McpArg("actorId", "Acteur") actorId?: string,
    @McpArg("tenantId", "Tenant") tenantId?: string,
    @McpArg("correlationId", "Corrélation") correlationId?: string,
  ) {
    return payments().entitlements.check({
      feature,
      ...(organizationId ? {organizationId} : {}),
      ...(userId ? {userId} : {}),
    }, ctxOf(actorId, tenantId, correlationId))
  }

  @McpTool({
    name: "payments.invoice",
    description: "Lire, générer, payer ou créditer une facture autorisée.",
    scopes: ["payments:invoice"],
    annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: false},
  })
  async invoice(
    @McpArg("action", "list, get, generate, pay, credit ou create") action?: string,
    @McpArg("invoiceId", "Facture") invoiceId?: string,
    @McpArg("customerId", "Client") customerId?: string,
    @McpArg("subscriptionId", "Abonnement") subscriptionId?: string,
    @McpArg("description", "Description de ligne") description?: string,
    @McpArg("amount", "Montant en unités mineures") amount?: number,
    @McpArg("currency", "Devise") currency?: string,
    @McpArg("reason", "Motif d'avoir") reason?: string,
    @McpArg("actorId", "Acteur") actorId?: string,
    @McpArg("tenantId", "Tenant") tenantId?: string,
    @McpArg("correlationId", "Corrélation") correlationId?: string,
  ): Promise<any> {
    const ctx = ctxOf(actorId, tenantId, correlationId)
    if (action === "pay" && invoiceId) return payments().invoices.payInvoice(invoiceId, ctx)
    if (action === "credit" && invoiceId && amount !== undefined) {
      return payments().invoices.creditInvoice(invoiceId, {amount: Number(amount), reason: reason ?? "agent"}, ctx)
    }
    if (action === "generate" && subscriptionId) {
      const subscription = await payments().subscriptions.get(subscriptionId, ctx)
      return payments().invoices.generateForSubscription(subscription, ctx)
    }
    if (action === "list") {
      return payments().invoices.list(ctx, {
        ...(customerId ? {customerId} : {}),
        ...(subscriptionId ? {subscriptionId} : {}),
      })
    }
    if (invoiceId) return payments().invoices.get(invoiceId, ctx)
    if (customerId && amount !== undefined) {
      return payments().invoices.create({
        customerId,
        lineItems: [{description: description ?? "Prestation", quantity: 1, unitAmount: Number(amount)}],
        ...(currency ? {currency} : {}),
      }, ctx)
    }
    return payments().invoices.list(ctx, {
      ...(customerId ? {customerId} : {}),
      ...(subscriptionId ? {subscriptionId} : {}),
    })
  }
}

export const PAYMENTS_MCP_TOOLS = [
  {name: "payments.checkout", scope: "payments:checkout"},
  {name: "payments.subscribe", scope: "payments:subscribe"},
  {name: "payments.entitlement", scope: "payments:entitlement:read"},
  {name: "payments.invoice", scope: "payments:invoice"},
] as const
