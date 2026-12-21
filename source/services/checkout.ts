import {PAYMENTS_ERRORS, PaymentsError} from "../errors.ts"
import * as eventsModule from "../events.ts"
import {assertNoCardData} from "../providers/security.ts"
import type {
  CheckoutSession,
  Entitlement,
  PaymentsOperationContext,
  Subscription,
} from "../types.ts"
import type {PaymentsKernel} from "../kernel.ts"
import {addSeconds, enforceQuota, ensureIdempotencyKey, requestHash} from "./helpers.ts"
import {resolveCustomer, type CustomerInput} from "./customers.ts"
import {selectPriceAndPlan} from "./plans.ts"

export interface CheckoutCreateInput {
  customerId?: string
  customer?: CustomerInput
  planId?: string
  planKey?: string
  priceId?: string
  currency?: string
  interval?: string
  idempotencyKey?: string
  successUrl?: string
  cancelUrl?: string
  metadata?: Record<string, unknown>
}

export interface CheckoutStatusResult {
  session: CheckoutSession
  subscription: Subscription | null
  entitlements: Entitlement[]
}

export interface CheckoutWebhookInput {
  payload: string
  signature?: string | null
  timestamp?: string | number | null
}

function sameTenant(recordTenant: string | null | undefined, tenant: string | null): boolean {
  return (recordTenant ?? null) === tenant
}

/** Checkout sessions: idempotency, provider redirect, status and signed webhooks. */
export class CheckoutService {
  constructor(private readonly kernel: PaymentsKernel) {}

  async createSession(input: CheckoutCreateInput, ctx: PaymentsOperationContext = {}): Promise<CheckoutSession> {
    this.kernel.assertCapability("checkout")
    assertNoCardData(input, "checkout.createSession")
    const adapter = this.kernel.adapter
    const tenant = this.kernel.tenantOf(ctx)
    const idempotencyKey = ensureIdempotencyKey(input.idempotencyKey)
    const hash = requestHash({
      customerId: input.customerId ?? null,
      email: input.customer?.email ?? null,
      name: input.customer?.name ?? null,
      organizationId: input.customer?.organizationId ?? null,
      userId: input.customer?.userId ?? null,
      planId: input.planId ?? null,
      planKey: input.planKey ?? null,
      priceId: input.priceId ?? null,
      currency: input.currency ?? null,
      interval: input.interval ?? null,
    })
    return adapter.transaction(async adapter => {
      const existing = await adapter.idempotency.findOne({
        tenantId: tenant as any, key: idempotencyKey, operation: "checkout.create",
      })
      if (existing) {
        if (existing.requestHash !== hash) {
          throw new PaymentsError(PAYMENTS_ERRORS.IDEMPOTENCY_CONFLICT, {
            key: idempotencyKey,
            operation: "checkout.create",
            hint: "Réutilisez la même clé avec le même contenu ou choisissez une nouvelle clé.",
          })
        }
        const stored = existing.result as {sessionId?: string} | undefined
        if (stored?.sessionId) {
          const session = await adapter.checkoutSessions.findById(stored.sessionId)
          if (session && sameTenant(session.tenantId, tenant)) return session
        }
        throw new PaymentsError(PAYMENTS_ERRORS.IDEMPOTENCY_CONFLICT, {
          key: idempotencyKey, operation: "checkout.create", reason: "result_unavailable",
        })
      }
      const {plan, price} = await selectPriceAndPlan(adapter, tenant, {
        ...(input.planId ? {planId: input.planId} : {}),
        ...(input.planKey ? {planKey: input.planKey} : {}),
        ...(input.priceId ? {priceId: input.priceId} : {}),
        ...(input.currency ? {currency: input.currency} : {}),
        ...(input.interval ? {interval: input.interval} : {}),
      })
      if (plan.status !== "active") {
        throw new PaymentsError(PAYMENTS_ERRORS.PLAN_INVALID, {field: "plan", reason: "plan_inactive", planKey: plan.key})
      }
      if (price.status !== "active") {
        throw new PaymentsError(PAYMENTS_ERRORS.PRICE_NOT_FOUND, {priceId: price.id})
      }
      const customer = await resolveCustomer(this.kernel, tenant, {
        ...(input.customerId ? {customerId: input.customerId} : {}),
        ...(input.customer ? {customer: input.customer} : {}),
      }, price.currency, ctx, "checkout.createSession")
      const pendingSessions = await adapter.checkoutSessions.findMany({})
      await enforceQuota(this.kernel, tenant, "checkout_sessions", pendingSessions, record => {
        return (record as CheckoutSession).status === "pending"
      })
      const providerSession = await this.kernel.provider.createCheckoutSession({
        customerId: customer.id,
        email: customer.email,
        planKey: plan.key,
        priceId: price.id,
        amount: price.amount,
        currency: price.currency,
        interval: price.interval,
        mode: "subscription",
        ...(input.successUrl ? {successUrl: input.successUrl} : this.kernel.config.checkout.successUrl
          ? {successUrl: this.kernel.config.checkout.successUrl}
          : {}),
        ...(input.cancelUrl ? {cancelUrl: input.cancelUrl} : this.kernel.config.checkout.cancelUrl
          ? {cancelUrl: this.kernel.config.checkout.cancelUrl}
          : {}),
        idempotencyKey,
        ...(input.metadata ? {metadata: input.metadata} : {}),
      })
      const nowIso = this.kernel.iso()
      const expiresAt = providerSession.expiresAt
        ?? addSeconds(nowIso, this.kernel.config.checkout.sessionTtlSeconds)
      const session = await adapter.checkoutSessions.create({
        tenantId: tenant,
        customerId: customer.id,
        planId: plan.id,
        planKey: plan.key,
        planVersion: plan.version,
        priceId: price.id,
        amount: price.amount,
        currency: price.currency,
        interval: price.interval,
        status: "pending",
        idempotencyKey,
        provider: this.kernel.provider.name,
        providerSessionId: providerSession.id,
        redirectUrl: providerSession.url,
        expiresAt,
        successUrl: input.successUrl ?? this.kernel.config.checkout.successUrl ?? null,
        cancelUrl: input.cancelUrl ?? this.kernel.config.checkout.cancelUrl ?? null,
        subscriptionId: null,
        failureReason: null,
        completedAt: null,
        ...(input.metadata ? {metadata: input.metadata} : {}),
      })
      await adapter.idempotency.create({
        tenantId: tenant,
        key: idempotencyKey,
        operation: "checkout.create",
        status: "completed",
        requestHash: hash,
        result: {sessionId: session.id},
      })
      await this.kernel.recordAudit("checkout", session.id, "checkout.created", "created", ctx, {
        planKey: plan.key, amount: session.amount, currency: session.currency,
      })
      await this.kernel.publish(eventsModule.CheckoutCreated, {
        sessionId: session.id,
        customerId: session.customerId,
        planKey: session.planKey,
        amount: session.amount,
        currency: session.currency,
      }, ctx)
      return session
    })
  }

  async getSession(sessionId: string, ctx: PaymentsOperationContext = {}): Promise<CheckoutSession> {
    this.kernel.assertCapability("checkout")
    const tenant = this.kernel.tenantOf(ctx)
    const session = await this.kernel.adapter.checkoutSessions.findById(sessionId)
    if (!session || !sameTenant(session.tenantId, tenant)) {
      throw new PaymentsError(PAYMENTS_ERRORS.CHECKOUT_NOT_FOUND, {sessionId})
    }
    if (session.status === "pending" && Date.parse(session.expiresAt) <= this.kernel.now()) {
      const expired = await this.kernel.adapter.transaction(async adapter => {
        const updated = (await adapter.checkoutSessions.update(session.id, {
          status: "expired",
          failureReason: "session_expired",
        }))!
        await this.kernel.recordAudit("checkout", updated.id, "checkout.expired", "expired", ctx, {})
        await this.kernel.publish(eventsModule.CheckoutFailed, {sessionId: updated.id, reason: "session_expired"}, ctx)
        return updated
      })
      return expired
    }
    return session
  }

  async status(sessionId: string, ctx: PaymentsOperationContext = {}): Promise<CheckoutStatusResult> {
    this.kernel.assertCapability("checkout")
    const session = await this.getSession(sessionId, ctx)
    const tenant = this.kernel.tenantOf(ctx)
    let subscription: Subscription | null = null
    if (session.subscriptionId) {
      const found = await this.kernel.adapter.subscriptions.findById(session.subscriptionId)
      if (found && sameTenant(found.tenantId, tenant)) subscription = found
    }
    let entitlements: Entitlement[] = []
    if (subscription && this.kernel.config.capabilities.includes("entitlements")) {
      entitlements = (await this.kernel.adapter.entitlements.findMany({
        tenantId: tenant as any, subscriptionId: subscription.id,
      })).filter(entitlement => sameTenant(entitlement.tenantId, tenant))
    }
    return {session, subscription, entitlements}
  }

  /** Verify and process a signed provider webhook (HMAC, timestamp, replay). */
  async handleWebhook(input: CheckoutWebhookInput, ctx: PaymentsOperationContext = {}) {
    return this.kernel.reconciliation.handleWebhook(input, ctx)
  }
}
