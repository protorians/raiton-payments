import {defineTool} from "raiton/framework"
import {PaymentsRuntime} from "../kernel.ts"
import type {PaymentsOperationContext} from "../types.ts"

function kernel() {
  return PaymentsRuntime.require()
}

function ctxOf(input: Record<string, unknown>): PaymentsOperationContext {
  return {
    actorId: typeof input.actorId === "string" ? input.actorId : "agent",
    tenantId: typeof input.tenantId === "string" ? input.tenantId : null,
    organizationId: typeof input.organizationId === "string" ? input.organizationId : null,
    userId: typeof input.userId === "string" ? input.userId : null,
    correlationId: typeof input.correlationId === "string" ? input.correlationId : null,
  }
}

/**
 * Agent tools exposed when @raiton/agents or @raiton/ai is active. They are
 * thin adapters over the same kernel services as REST/CLI/MCP and never accept
 * card data or expose secrets.
 */
export const paymentsCheckoutTool = defineTool({
  name: "payments.checkout",
  description: "Crée une session de checkout idempotente pour un client et un plan.",
  scopes: ["payments:checkout"],
  inputSchema: {
    type: "object",
    required: ["idempotencyKey", "planKey"],
    properties: {
      idempotencyKey: {type: "string"},
      planKey: {type: "string"},
      customerId: {type: "string"},
      email: {type: "string"},
      priceId: {type: "string"},
      actorId: {type: "string"},
      tenantId: {type: "string"},
      correlationId: {type: "string"},
    },
  },
  async execute(input) {
    const customerId = typeof input.customerId === "string" ? input.customerId : undefined
    const email = typeof input.email === "string" ? input.email : undefined
    return kernel().checkout.createSession({
      idempotencyKey: String(input.idempotencyKey),
      planKey: String(input.planKey),
      ...(customerId ? {customerId} : {}),
      ...(!customerId && email ? {customer: {email}} : {}),
      ...(typeof input.priceId === "string" ? {priceId: input.priceId} : {}),
    }, ctxOf(input))
  },
})

export const paymentsSubscribeTool = defineTool({
  name: "payments.subscribe",
  description: "Crée, change ou annule un abonnement.",
  scopes: ["payments:subscribe"],
  inputSchema: {
    type: "object",
    required: ["planKey"],
    properties: {
      planKey: {type: "string"},
      customerId: {type: "string"},
      email: {type: "string"},
      subscriptionId: {type: "string"},
      action: {type: "string", enum: ["create", "upgrade", "downgrade", "cancel"]},
      trialDays: {type: "number"},
      actorId: {type: "string"},
      tenantId: {type: "string"},
      correlationId: {type: "string"},
    },
  },
  async execute(input) {
    const ctx = ctxOf(input)
    const subscriptionId = typeof input.subscriptionId === "string" ? input.subscriptionId : undefined
    if (subscriptionId && input.action === "cancel") {
      return kernel().subscriptions.cancel(subscriptionId, {immediate: true}, ctx)
    }
    if (subscriptionId && (input.action === "upgrade" || input.action === "downgrade")) {
      return kernel().subscriptions.changePlan(subscriptionId, {planKey: String(input.planKey)}, ctx)
    }
    const customerId = typeof input.customerId === "string" ? input.customerId : undefined
    const email = typeof input.email === "string" ? input.email : undefined
    return kernel().subscriptions.create({
      planKey: String(input.planKey),
      ...(customerId ? {customerId} : {}),
      ...(!customerId && email ? {customer: {email}} : {}),
      ...(input.trialDays !== undefined ? {trialDays: Number(input.trialDays)} : {}),
    }, ctx)
  },
})

export const paymentsEntitlementTool = defineTool({
  name: "payments.entitlement",
  description: "Vérifie un droit ou une limite côté serveur pour une feature.",
  scopes: ["payments:entitlement:read"],
  inputSchema: {
    type: "object",
    required: ["feature"],
    properties: {
      feature: {type: "string"},
      organizationId: {type: "string"},
      userId: {type: "string"},
      actorId: {type: "string"},
      tenantId: {type: "string"},
      correlationId: {type: "string"},
    },
  },
  async execute(input) {
    return kernel().entitlements.check({
      feature: String(input.feature),
      ...(typeof input.organizationId === "string" ? {organizationId: input.organizationId} : {}),
      ...(typeof input.userId === "string" ? {userId: input.userId} : {}),
    }, ctxOf(input))
  },
})

export const paymentsInvoiceTool = defineTool({
  name: "payments.invoice",
  description: "Lit, génère, paie ou crédite une facture autorisée.",
  scopes: ["payments:invoice"],
  inputSchema: {
    type: "object",
    properties: {
      action: {type: "string", enum: ["list", "get", "generate", "pay", "credit", "create"]},
      invoiceId: {type: "string"},
      customerId: {type: "string"},
      subscriptionId: {type: "string"},
      description: {type: "string"},
      amount: {type: "number"},
      currency: {type: "string"},
      reason: {type: "string"},
      actorId: {type: "string"},
      tenantId: {type: "string"},
      correlationId: {type: "string"},
    },
  },
  async execute(input) {
    const ctx = ctxOf(input)
    const action = typeof input.action === "string" ? input.action : undefined
    const invoiceId = typeof input.invoiceId === "string" ? input.invoiceId : undefined
    const subscriptionId = typeof input.subscriptionId === "string" ? input.subscriptionId : undefined
    const customerId = typeof input.customerId === "string" ? input.customerId : undefined
    const amount = input.amount !== undefined ? Number(input.amount) : undefined
    if (action === "pay" && invoiceId) return kernel().invoices.payInvoice(invoiceId, ctx)
    if (action === "credit" && invoiceId && amount !== undefined) {
      return kernel().invoices.creditInvoice(invoiceId, {
        amount,
        reason: typeof input.reason === "string" ? input.reason : "agent",
      }, ctx)
    }
    if (action === "generate" && subscriptionId) {
      const subscription = await kernel().subscriptions.get(subscriptionId, ctx)
      return kernel().invoices.generateForSubscription(subscription, ctx)
    }
    if (invoiceId) return kernel().invoices.get(invoiceId, ctx)
    if (customerId && amount !== undefined) {
      return kernel().invoices.create({
        customerId,
        lineItems: [{
          description: typeof input.description === "string" ? input.description : "Prestation",
          quantity: 1,
          unitAmount: amount,
        }],
        ...(typeof input.currency === "string" ? {currency: input.currency} : {}),
      }, ctx)
    }
    return kernel().invoices.list(ctx, {
      ...(customerId ? {customerId} : {}),
      ...(subscriptionId ? {subscriptionId} : {}),
    })
  },
})

export const PAYMENTS_AGENT_TOOLS = [
  paymentsCheckoutTool,
  paymentsSubscribeTool,
  paymentsEntitlementTool,
  paymentsInvoiceTool,
] as const
