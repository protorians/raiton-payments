import {PAYMENTS_ERRORS, PaymentsError, isPaymentsError} from "../errors.ts"
import * as eventsModule from "../events.ts"
import {assertNoCardData} from "../providers/security.ts"
import type {
  CheckoutSession,
  Customer,
  Invoice,
  PaymentsOperationContext,
  Plan,
  Price,
  Subscription,
} from "../types.ts"
import type {PaymentsKernel} from "../kernel.ts"
import {
  addSeconds,
  advanceInterval,
  enforceQuota,
  ensureIdempotencyKey,
  requestHash,
  requirePositiveInt,
  requireString,
} from "./helpers.ts"
import {resolveCustomer, type CustomerInput} from "./customers.ts"
import {selectPriceAndPlan} from "./plans.ts"

export interface SubscriptionCreateInput {
  customerId?: string
  customer?: CustomerInput
  planId?: string
  planKey?: string
  priceId?: string
  currency?: string
  interval?: string
  trialDays?: number
  idempotencyKey?: string
  organizationId?: string | null
  metadata?: Record<string, unknown>
}

export interface SubscriptionChangeInput {
  planId?: string
  planKey?: string
  priceId?: string
  proration?: "prorata" | "none"
}

export interface ProrationResult {
  fromPlanKey: string
  toPlanKey: string
  fromAmount: number
  toAmount: number
  credit: number
  charge: number
  net: number
  remainingMs: number
  periodStart: string
  periodEnd: string
  mode: "prorata" | "none"
}

export interface SubscriptionChangeResult {
  subscription: Subscription
  proration: ProrationResult
  invoice: Invoice | null
}

export interface SubscriptionCancelInput {
  immediate?: boolean
  atPeriodEnd?: boolean
  reason?: string
}

export interface RenewResult {
  subscription: Subscription
  invoice: Invoice | null
  paymentFailed?: boolean
  failure?: {code: string; message: string}
}

function sameTenant(recordTenant: string | null | undefined, tenant: string | null): boolean {
  return (recordTenant ?? null) === tenant
}

/** Subscriptions: lifecycle, trials, deterministic proration and cancellation. */
export class SubscriptionsService {
  constructor(private readonly kernel: PaymentsKernel) {}

  private async grantEntitlements(subscription: Subscription, plan: Plan, ctx: PaymentsOperationContext): Promise<void> {
    if (!this.kernel.config.capabilities.includes("entitlements")) return
    await this.kernel.entitlements.grantForSubscription(subscription, plan, ctx)
  }

  private async revokeEntitlements(subscriptionId: string, ctx: PaymentsOperationContext, reason: string): Promise<void> {
    if (!this.kernel.config.capabilities.includes("entitlements")) return
    await this.kernel.entitlements.revokeForSubscription(subscriptionId, ctx, reason)
  }

  private async cancelDunning(subscriptionId: string, ctx: PaymentsOperationContext): Promise<void> {
    if (!this.kernel.config.capabilities.includes("dunning")) return
    await this.kernel.dunning.cancelForSubscription(subscriptionId, ctx, "subscription_resolved")
  }

  async create(input: SubscriptionCreateInput, ctx: PaymentsOperationContext = {}): Promise<Subscription> {
    this.kernel.assertCapability("subscriptions")
    assertNoCardData(input, "subscription.create")
    const adapter = this.kernel.adapter
    const tenant = this.kernel.tenantOf(ctx)
    const idempotencyKey = input.idempotencyKey ? ensureIdempotencyKey(input.idempotencyKey) : null
    const hash = requestHash({
      customerId: input.customerId ?? null,
      email: input.customer?.email ?? null,
      planId: input.planId ?? null,
      planKey: input.planKey ?? null,
      priceId: input.priceId ?? null,
      trialDays: input.trialDays ?? null,
    })
    if (idempotencyKey) {
      const existing = await adapter.idempotency.findOne({tenantId: tenant as any, key: idempotencyKey, operation: "subscription.create"})
      if (existing) {
        if (existing.requestHash !== hash) {
          throw new PaymentsError(PAYMENTS_ERRORS.IDEMPOTENCY_CONFLICT, {key: idempotencyKey, operation: "subscription.create"})
        }
        const stored = existing.result as {subscriptionId?: string} | undefined
        if (stored?.subscriptionId) {
          const subscription = await adapter.subscriptions.findById(stored.subscriptionId)
          if (subscription && sameTenant(subscription.tenantId, tenant)) return subscription
        }
      }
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
    const trialDays = input.trialDays === undefined ? price.trialDays ?? this.kernel.config.trials.defaultDays : Number(input.trialDays)
    if (!Number.isInteger(trialDays) || trialDays < 0 || trialDays > this.kernel.config.trials.maxDays) {
      throw new PaymentsError(PAYMENTS_ERRORS.TRIAL_INVALID, {
        trialDays,
        maxDays: this.kernel.config.trials.maxDays,
      })
    }
    return adapter.transaction(async adapter => {
      const customer = await resolveCustomer(this.kernel, tenant, {
        ...(input.customerId ? {customerId: input.customerId} : {}),
        ...(input.customer ? {customer: input.customer} : {}),
      }, price.currency, ctx, "subscription.create")
      const subscriptions = await adapter.subscriptions.findMany({})
      await enforceQuota(this.kernel, tenant, "active_subscriptions", subscriptions, record => {
        const status = (record as Subscription).status
        return status === "trialing" || status === "active" || status === "past_due"
      })
      const providerSubscription = await this.kernel.provider.createSubscription({
        customerId: customer.id,
        planKey: plan.key,
        priceId: price.id,
        amount: price.amount,
        currency: price.currency,
        interval: price.interval,
        trialDays,
        ...(input.metadata ? {metadata: input.metadata} : {}),
      })
      const nowIso = this.kernel.iso()
      const trialing = trialDays > 0
      const trialEnd = trialing ? addSeconds(nowIso, trialDays * 86_400) : null
      const subscription = await adapter.subscriptions.create({
        tenantId: tenant,
        customerId: customer.id,
        organizationId: customer.organizationId ?? null,
        planId: plan.id,
        planKey: plan.key,
        planVersion: plan.version,
        priceId: price.id,
        status: trialing ? "trialing" : "active",
        currency: price.currency,
        amount: price.amount,
        interval: price.interval,
        trialStart: trialing ? nowIso : null,
        trialEnd,
        currentPeriodStart: nowIso,
        currentPeriodEnd: trialEnd ?? advanceInterval(nowIso, price.interval),
        cancelAtPeriodEnd: false,
        canceledAt: null,
        endedAt: null,
        pastDueSince: null,
        provider: this.kernel.provider.name,
        providerSubscriptionId: providerSubscription.id,
        checkoutSessionId: null,
        ...(input.metadata ? {metadata: input.metadata} : {}),
      })
      await this.grantEntitlements(subscription, plan, ctx)
      await this.kernel.recordAudit("subscription", subscription.id, "subscription.created", "created", ctx, {
        planKey: plan.key, status: subscription.status, amount: subscription.amount, currency: subscription.currency,
      })
      await this.kernel.publish(eventsModule.SubscriptionCreated, {
        subscriptionId: subscription.id,
        customerId: subscription.customerId,
        planKey: subscription.planKey,
        status: subscription.status,
        amount: subscription.amount,
        currency: subscription.currency,
      }, ctx)
      if (idempotencyKey) {
        await adapter.idempotency.create({
          tenantId: tenant,
          key: idempotencyKey,
          operation: "subscription.create",
          status: "completed",
          requestHash: hash,
          result: {subscriptionId: subscription.id},
        })
      }
      return subscription
    })
  }

  /** Internal: complete a checkout session and create/grant its subscription atomically. */
  async completeFromCheckout(
    session: CheckoutSession,
    eventData: Record<string, unknown>,
    ctx: PaymentsOperationContext = {},
  ): Promise<Subscription | null> {
    this.kernel.assertCapability("subscriptions")
    const adapter = this.kernel.adapter
    const tenant = this.kernel.tenantOf(ctx)
    if (!sameTenant(session.tenantId, tenant)) {
      throw new PaymentsError(PAYMENTS_ERRORS.CHECKOUT_NOT_FOUND, {sessionId: session.id})
    }
    if (session.subscriptionId) {
      const existing = await adapter.subscriptions.findById(session.subscriptionId)
      if (existing && sameTenant(existing.tenantId, tenant)) return existing
    }
    const plan = await adapter.plans.findById(session.planId)
    if (!plan || !sameTenant(plan.tenantId, tenant)) {
      throw new PaymentsError(PAYMENTS_ERRORS.PLAN_NOT_FOUND, {planId: session.planId})
    }
    const price = await adapter.prices.findById(session.priceId)
    if (!price || !sameTenant(price.tenantId, tenant)) {
      throw new PaymentsError(PAYMENTS_ERRORS.PRICE_NOT_FOUND, {priceId: session.priceId})
    }
    const customer = await adapter.customers.findById(session.customerId)
    if (!customer || !sameTenant(customer.tenantId, tenant)) {
      throw new PaymentsError(PAYMENTS_ERRORS.CUSTOMER_NOT_FOUND, {customerId: session.customerId})
    }
    const trialDays = price.trialDays ?? 0
    const nowIso = this.kernel.iso()
    const trialing = trialDays > 0
    const trialEnd = trialing ? addSeconds(nowIso, trialDays * 86_400) : null
    const providerSubscriptionId = typeof eventData.providerSubscriptionId === "string"
      ? eventData.providerSubscriptionId
      : typeof eventData.subscriptionId === "string" ? eventData.subscriptionId : null
    const subscription = await adapter.subscriptions.create({
      tenantId: tenant,
      customerId: customer.id,
      organizationId: customer.organizationId ?? null,
      planId: plan.id,
      planKey: plan.key,
      planVersion: plan.version,
      priceId: price.id,
      status: trialing ? "trialing" : "active",
      currency: session.currency,
      amount: session.amount,
      interval: session.interval,
      trialStart: trialing ? nowIso : null,
      trialEnd,
      currentPeriodStart: nowIso,
      currentPeriodEnd: trialEnd ?? advanceInterval(nowIso, session.interval),
      cancelAtPeriodEnd: false,
      canceledAt: null,
      endedAt: null,
      pastDueSince: null,
      provider: this.kernel.provider.name,
      providerSubscriptionId,
      checkoutSessionId: session.id,
      ...(session.metadata ? {metadata: session.metadata} : {}),
    })
    await this.grantEntitlements(subscription, plan, ctx)
    const payment = await adapter.payments.create({
      tenantId: tenant,
      invoiceId: null,
      subscriptionId: subscription.id,
      customerId: customer.id,
      provider: this.kernel.provider.name,
      providerPaymentId: typeof eventData.paymentId === "string" ? eventData.paymentId : `checkout:${session.providerSessionId}`,
      amount: session.amount,
      currency: session.currency,
      status: "succeeded",
    })
    await this.kernel.recordAudit("subscription", subscription.id, "subscription.created", "checkout_completed", ctx, {
      planKey: plan.key, checkoutSessionId: session.id,
    })
    await this.kernel.publish(eventsModule.SubscriptionCreated, {
      subscriptionId: subscription.id,
      customerId: subscription.customerId,
      planKey: subscription.planKey,
      status: subscription.status,
      amount: subscription.amount,
      currency: subscription.currency,
    }, ctx)
    await this.kernel.publish(eventsModule.PaymentSucceeded, {
      paymentId: payment.id,
      customerId: payment.customerId,
      amount: payment.amount,
      currency: payment.currency,
    }, ctx)
    await adapter.checkoutSessions.update(session.id, {
      status: "completed",
      subscriptionId: subscription.id,
      completedAt: nowIso,
      failureReason: null,
    })
    return subscription
  }

  async get(id: string, ctx: PaymentsOperationContext = {}): Promise<Subscription> {
    this.kernel.assertCapability("subscriptions")
    const tenant = this.kernel.tenantOf(ctx)
    const subscription = await this.kernel.adapter.subscriptions.findById(id)
    if (!subscription || !sameTenant(subscription.tenantId, tenant)) {
      throw new PaymentsError(PAYMENTS_ERRORS.SUBSCRIPTION_NOT_FOUND, {subscriptionId: id})
    }
    return subscription
  }

  async list(
    ctx: PaymentsOperationContext = {},
    filter: {customerId?: string; status?: Subscription["status"]; organizationId?: string} = {},
  ): Promise<Subscription[]> {
    this.kernel.assertCapability("subscriptions")
    const tenant = this.kernel.tenantOf(ctx)
    const subscriptions = (await this.kernel.adapter.subscriptions.findMany({
      tenantId: tenant as any,
      ...(filter.customerId ? {customerId: filter.customerId} : {}),
      ...(filter.status ? {status: filter.status} : {}),
      ...(filter.organizationId ? {organizationId: filter.organizationId} : {}),
    })).filter(subscription => sameTenant(subscription.tenantId, tenant))
    return subscriptions.sort((left, right) => left.createdAt.localeCompare(right.createdAt))
  }

  computedProration(subscription: Subscription, targetPrice: Price, targetPlan: Plan, mode: "prorata" | "none"): ProrationResult {
    const nowMs = this.kernel.now()
    const periodStartMs = Date.parse(subscription.currentPeriodStart)
    const periodEndMs = Date.parse(subscription.currentPeriodEnd)
    const totalMs = Math.max(1, periodEndMs - periodStartMs)
    const remainingMs = Math.max(0, periodEndMs - Math.max(nowMs, periodStartMs))
    if (mode === "none" || remainingMs <= 0) {
      return {
        fromPlanKey: subscription.planKey,
        toPlanKey: targetPlan.key,
        fromAmount: subscription.amount,
        toAmount: targetPrice.amount,
        credit: 0,
        charge: 0,
        net: 0,
        remainingMs,
        periodStart: subscription.currentPeriodStart,
        periodEnd: subscription.currentPeriodEnd,
        mode,
      }
    }
    const credit = Math.round((subscription.amount * remainingMs) / totalMs)
    const charge = Math.round((targetPrice.amount * remainingMs) / totalMs)
    return {
      fromPlanKey: subscription.planKey,
      toPlanKey: targetPlan.key,
      fromAmount: subscription.amount,
      toAmount: targetPrice.amount,
      credit,
      charge,
      net: charge - credit,
      remainingMs,
      periodStart: subscription.currentPeriodStart,
      periodEnd: subscription.currentPeriodEnd,
      mode,
    }
  }

  async changePlan(
    id: string,
    input: SubscriptionChangeInput,
    ctx: PaymentsOperationContext = {},
  ): Promise<SubscriptionChangeResult> {
    this.kernel.assertCapability("subscriptions")
    assertNoCardData(input, "subscription.changePlan")
    const adapter = this.kernel.adapter
    const tenant = this.kernel.tenantOf(ctx)
    const subscription = await adapter.subscriptions.findById(id)
    if (!subscription || !sameTenant(subscription.tenantId, tenant)) {
      throw new PaymentsError(PAYMENTS_ERRORS.SUBSCRIPTION_NOT_FOUND, {subscriptionId: id})
    }
    if (subscription.status === "canceled") {
      throw new PaymentsError(PAYMENTS_ERRORS.SUBSCRIPTION_CANCELED, {subscriptionId: id})
    }
    if (subscription.status !== "active" && subscription.status !== "trialing" && subscription.status !== "past_due") {
      throw new PaymentsError(PAYMENTS_ERRORS.SUBSCRIPTION_NOT_ACTIVE, {subscriptionId: id, status: subscription.status})
    }
    if (!input.planId && !input.planKey && !input.priceId) {
      throw new PaymentsError(PAYMENTS_ERRORS.SUBSCRIPTION_CHANGE_INVALID, {
        field: "planKey",
        hint: "Indiquez planKey, planId ou priceId.",
      })
    }
    if (input.proration !== undefined && input.proration !== "prorata" && input.proration !== "none") {
      throw new PaymentsError(PAYMENTS_ERRORS.SUBSCRIPTION_CHANGE_INVALID, {field: "proration"})
    }
    let selection
    try {
      selection = await selectPriceAndPlan(adapter, tenant, {
        ...(input.planId ? {planId: input.planId} : {}),
        ...(input.planKey ? {planKey: input.planKey} : {}),
        ...(input.priceId ? {priceId: input.priceId} : {}),
        currency: subscription.currency,
        interval: subscription.interval,
      })
    } catch (error) {
      if (isPaymentsError(error) && error.code === PAYMENTS_ERRORS.PRICE_NOT_FOUND.code && !input.priceId) {
        selection = await selectPriceAndPlan(adapter, tenant, {
          ...(input.planId ? {planId: input.planId} : {}),
          ...(input.planKey ? {planKey: input.planKey} : {}),
        })
      } else {
        throw error
      }
    }
    const {plan: targetPlan, price: targetPrice} = selection
    if (targetPlan.status !== "active") {
      throw new PaymentsError(PAYMENTS_ERRORS.PLAN_INVALID, {field: "plan", reason: "plan_inactive", planKey: targetPlan.key})
    }
    if (targetPrice.status !== "active") {
      throw new PaymentsError(PAYMENTS_ERRORS.PRICE_NOT_FOUND, {priceId: targetPrice.id})
    }
    const mode = input.proration ?? targetPrice.proration ?? "prorata"
    const proration = this.computedProration(subscription, targetPrice, targetPlan, mode)
    const planChanged = targetPlan.id !== subscription.planId || targetPlan.version !== subscription.planVersion
    if (!planChanged && targetPrice.id === subscription.priceId && targetPrice.amount === subscription.amount) {
      return {subscription, proration, invoice: null}
    }
    return adapter.transaction(async adapter => {
      if (subscription.providerSubscriptionId) {
        await this.kernel.provider.updateSubscription(subscription.providerSubscriptionId, {
          planKey: targetPlan.key,
          priceId: targetPrice.id,
          amount: targetPrice.amount,
          currency: targetPrice.currency,
          interval: targetPrice.interval,
        })
      }
      const updated = (await adapter.subscriptions.update(subscription.id, {
        planId: targetPlan.id,
        planKey: targetPlan.key,
        planVersion: targetPlan.version,
        priceId: targetPrice.id,
        amount: targetPrice.amount,
        currency: targetPrice.currency,
        interval: targetPrice.interval,
        metadata: {...(subscription.metadata ?? {}), lastProration: proration},
      }))!
      if (planChanged) {
        await this.grantEntitlements(updated, targetPlan, ctx)
      }
      let invoice: Invoice | null = null
      if (proration.net > 0 && this.kernel.config.capabilities.includes("invoices")) {
        invoice = await this.kernel.invoices.createProrationInvoice(updated, proration, ctx)
      }
      const direction = targetPrice.amount >= subscription.amount ? "upgrade" : "downgrade"
      await this.kernel.recordAudit("subscription", updated.id, "subscription.plan_changed", direction, ctx, {
        fromPlanKey: proration.fromPlanKey,
        toPlanKey: proration.toPlanKey,
        credit: proration.credit,
        charge: proration.charge,
        net: proration.net,
      })
      await this.kernel.publish(eventsModule.SubscriptionUpdated, {
        subscriptionId: updated.id,
        status: updated.status,
        planKey: updated.planKey,
        cancelAtPeriodEnd: updated.cancelAtPeriodEnd,
      }, ctx)
      return {subscription: updated, proration, invoice}
    })
  }

  async cancel(id: string, input: SubscriptionCancelInput = {}, ctx: PaymentsOperationContext = {}): Promise<Subscription> {
    this.kernel.assertCapability("subscriptions")
    const adapter = this.kernel.adapter
    const tenant = this.kernel.tenantOf(ctx)
    const subscription = await adapter.subscriptions.findById(id)
    if (!subscription || !sameTenant(subscription.tenantId, tenant)) {
      throw new PaymentsError(PAYMENTS_ERRORS.SUBSCRIPTION_NOT_FOUND, {subscriptionId: id})
    }
    if (subscription.status === "canceled") {
      throw new PaymentsError(PAYMENTS_ERRORS.SUBSCRIPTION_CANCELED, {subscriptionId: id})
    }
    const immediate = input.immediate === true || input.atPeriodEnd === false
    return adapter.transaction(async adapter => {
      if (subscription.providerSubscriptionId) {
        await this.kernel.provider.cancelSubscription(subscription.providerSubscriptionId, {atPeriodEnd: !immediate})
      }
      if (immediate) {
        const nowIso = this.kernel.iso()
        const updated = (await adapter.subscriptions.update(subscription.id, {
          status: "canceled",
          cancelAtPeriodEnd: false,
          canceledAt: nowIso,
          endedAt: nowIso,
        }))!
        if (!this.kernel.config.entitlements.allowCanceled) {
          await this.revokeEntitlements(updated.id, ctx, "subscription_canceled")
        }
        await this.cancelDunning(updated.id, ctx)
        await this.kernel.recordAudit("subscription", updated.id, "subscription.canceled", "immediate", ctx, {
          ...(input.reason ? {reason: input.reason} : {}),
        })
        await this.kernel.publish(eventsModule.SubscriptionCanceled, {
          subscriptionId: updated.id,
          customerId: updated.customerId,
          immediate: true,
        }, ctx)
        return updated
      }
      const updated = (await adapter.subscriptions.update(subscription.id, {cancelAtPeriodEnd: true}))!
      await this.kernel.recordAudit("subscription", updated.id, "subscription.canceled", "at_period_end", ctx, {
        ...(input.reason ? {reason: input.reason} : {}),
      })
      await this.kernel.publish(eventsModule.SubscriptionUpdated, {
        subscriptionId: updated.id,
        status: updated.status,
        planKey: updated.planKey,
        cancelAtPeriodEnd: true,
      }, ctx)
      return updated
    })
  }

  async renew(id: string, options: {autoPay?: boolean} = {}, ctx: PaymentsOperationContext = {}): Promise<RenewResult> {
    this.kernel.assertCapability("subscriptions")
    const adapter = this.kernel.adapter
    const tenant = this.kernel.tenantOf(ctx)
    const subscription = await adapter.subscriptions.findById(id)
    if (!subscription || !sameTenant(subscription.tenantId, tenant)) {
      throw new PaymentsError(PAYMENTS_ERRORS.SUBSCRIPTION_NOT_FOUND, {subscriptionId: id})
    }
    if (subscription.status === "canceled") {
      throw new PaymentsError(PAYMENTS_ERRORS.SUBSCRIPTION_CANCELED, {subscriptionId: id})
    }
    if (subscription.status !== "active" && subscription.status !== "trialing" && subscription.status !== "past_due") {
      throw new PaymentsError(PAYMENTS_ERRORS.SUBSCRIPTION_NOT_ACTIVE, {subscriptionId: id, status: subscription.status})
    }
    if (subscription.cancelAtPeriodEnd) {
      const nowIso = this.kernel.iso()
      const updated = await adapter.transaction(async adapter => {
        if (subscription.providerSubscriptionId) {
          await this.kernel.provider.cancelSubscription(subscription.providerSubscriptionId, {atPeriodEnd: false})
        }
        const canceled = (await adapter.subscriptions.update(subscription.id, {
          status: "canceled",
          cancelAtPeriodEnd: false,
          canceledAt: nowIso,
          endedAt: nowIso,
        }))!
        if (!this.kernel.config.entitlements.allowCanceled) {
          await this.revokeEntitlements(canceled.id, ctx, "subscription_canceled")
        }
        await this.cancelDunning(canceled.id, ctx)
        await this.kernel.recordAudit("subscription", canceled.id, "subscription.canceled", "period_end", ctx, {})
        await this.kernel.publish(eventsModule.SubscriptionCanceled, {
          subscriptionId: canceled.id,
          customerId: canceled.customerId,
          immediate: false,
        }, ctx)
        return canceled
      })
      return {subscription: updated, invoice: null}
    }
    const newStart = subscription.currentPeriodEnd
    const newEnd = advanceInterval(newStart, subscription.interval)
    const updated = await adapter.transaction(async adapter => {
      const next = (await adapter.subscriptions.update(subscription.id, {
        status: "active",
        currentPeriodStart: newStart,
        currentPeriodEnd: newEnd,
        pastDueSince: null,
      }))!
      let invoice: Invoice | null = null
      if (this.kernel.config.capabilities.includes("invoices")) {
        invoice = await this.kernel.invoices.generateForSubscription(next, ctx)
      }
      await this.kernel.recordAudit("subscription", next.id, "subscription.renewed", "renewed", ctx, {
        periodStart: newStart, periodEnd: newEnd,
      })
      await this.kernel.publish(eventsModule.SubscriptionRenewed, {
        subscriptionId: next.id, periodStart: newStart, periodEnd: newEnd,
      }, ctx)
      await this.kernel.publish(eventsModule.SubscriptionUpdated, {
        subscriptionId: next.id,
        status: next.status,
        planKey: next.planKey,
        cancelAtPeriodEnd: next.cancelAtPeriodEnd,
      }, ctx)
      return {subscription: next, invoice}
    })
    let result: RenewResult = updated
    if (options.autoPay && updated.invoice) {
      try {
        await this.kernel.invoices.payInvoice(updated.invoice.id, ctx, {triggerDunning: true})
        const [freshSubscription, freshInvoice] = await Promise.all([
          adapter.subscriptions.findById(updated.subscription.id),
          adapter.invoices.findById(updated.invoice.id),
        ])
        result = {
          subscription: freshSubscription ?? updated.subscription,
          invoice: freshInvoice ?? updated.invoice,
        }
      } catch (error) {
        if (isPaymentsError(error) && error.code === PAYMENTS_ERRORS.PROVIDER_PAYMENT_FAILED.code) {
          const [freshSubscription, freshInvoice] = await Promise.all([
            adapter.subscriptions.findById(updated.subscription.id),
            adapter.invoices.findById(updated.invoice.id),
          ])
          result = {
            subscription: freshSubscription ?? updated.subscription,
            invoice: freshInvoice ?? updated.invoice,
            paymentFailed: true,
            failure: {code: error.code, message: error.message},
          }
        } else {
          throw error
        }
      }
    }
    return result
  }

  async renewDue(
    ctx: PaymentsOperationContext = {},
    options: {autoPay?: boolean} = {},
  ): Promise<{checked: number; renewed: RenewResult[]; errors: Array<{subscriptionId: string; code: string; message: string}>}> {
    this.kernel.assertCapability("subscriptions")
    const tenant = this.kernel.tenantOf(ctx)
    const now = this.kernel.now()
    const subscriptions = (await this.kernel.adapter.subscriptions.findMany({tenantId: tenant as any}))
      .filter(subscription => sameTenant(subscription.tenantId, tenant)
        && ["active", "trialing"].includes(subscription.status)
        && Date.parse(subscription.currentPeriodEnd) <= now)
    const renewed: RenewResult[] = []
    const errors: Array<{subscriptionId: string; code: string; message: string}> = []
    for (const subscription of subscriptions) {
      try {
        renewed.push(await this.renew(subscription.id, options, ctx))
      } catch (error) {
        errors.push({
          subscriptionId: subscription.id,
          code: isPaymentsError(error) ? error.code : "PAYMENTS_INTERNAL_ERROR",
          message: error instanceof Error ? error.message : String(error),
        })
      }
    }
    return {checked: subscriptions.length, renewed, errors}
  }

  /** Internal: ensure a customer exists for a checkout session before checkout creation. */
  async prepareCustomer(
    customerId: string | undefined,
    customer: CustomerInput | undefined,
    defaultCurrency: string,
    ctx: PaymentsOperationContext,
  ): Promise<Customer> {
    this.kernel.assertCapability("subscriptions")
    const tenant = this.kernel.tenantOf(ctx)
    return resolveCustomer(this.kernel, tenant, {
      ...(customerId ? {customerId} : {}),
      ...(customer ? {customer} : {}),
    }, defaultCurrency, ctx, "subscription.customer")
  }
}
