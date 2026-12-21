import {PAYMENTS_ERRORS, PaymentsError, isPaymentsError} from "../errors.ts"
import * as eventsModule from "../events.ts"
import {assertNoCardData} from "../providers/security.ts"
import type {
  DunningAttempt,
  PaymentsOperationContext,
  Subscription,
} from "../types.ts"
import type {PaymentsKernel} from "../kernel.ts"

export interface PaymentFailureInput {
  subscriptionId: string
  invoiceId?: string | null
  reason?: string
  paymentId?: string
}

export interface DunningFilter {
  subscriptionId?: string
  invoiceId?: string
  status?: DunningAttempt["status"]
  customerId?: string
}

function sameTenant(recordTenant: string | null | undefined, tenant: string | null): boolean {
  return (recordTenant ?? null) === tenant
}

function finalNextAction(finalAction: PaymentsKernel["config"]["dunning"]["finalAction"]): DunningAttempt["nextAction"] {
  switch (finalAction) {
    case "suspend": return "suspend"
    case "cancel":
    case "terminate":
    case "unpaid": return "terminate"
  }
}

/**
 * Dunning: schedules retries on payment failure, processes due attempts with
 * an injectable clock and applies grace period, suspension or termination.
 */
export class DunningService {
  constructor(private readonly kernel: PaymentsKernel) {}

  async onPaymentFailure(input: PaymentFailureInput, ctx: PaymentsOperationContext = {}): Promise<DunningAttempt[]> {
    this.kernel.assertCapability("dunning")
    assertNoCardData(input, "dunning.onPaymentFailure")
    const adapter = this.kernel.adapter
    const tenant = this.kernel.tenantOf(ctx)
    const subscription = await adapter.subscriptions.findById(input.subscriptionId)
    if (!subscription || !sameTenant(subscription.tenantId, tenant)) {
      throw new PaymentsError(PAYMENTS_ERRORS.SUBSCRIPTION_NOT_FOUND, {subscriptionId: input.subscriptionId})
    }
    if (subscription.status === "canceled") return []
    const existing = (await adapter.dunningAttempts.findMany({
      tenantId: tenant as any, subscriptionId: subscription.id, status: "scheduled",
    })).filter(attempt => sameTenant(attempt.tenantId, tenant))
    if (existing.length) {
      return existing.sort((left, right) => left.attemptNumber - right.attemptNumber)
    }
    const policy = this.kernel.config.dunning
    const delays = policy.retryDelaysSeconds
    if (!delays.length || policy.maxAttempts < 1) {
      throw new PaymentsError(PAYMENTS_ERRORS.DUNNING_CAPACITY, {subscriptionId: subscription.id})
    }
    const nowMs = this.kernel.now()
    return adapter.transaction(async adapter => {
      if (subscription.status !== "past_due" || !subscription.pastDueSince) {
        const updated = (await adapter.subscriptions.update(subscription.id, {
          status: "past_due",
          pastDueSince: subscription.pastDueSince ?? new Date(nowMs).toISOString(),
        }))!
        await this.kernel.publish(eventsModule.SubscriptionUpdated, {
          subscriptionId: updated.id,
          status: updated.status,
          planKey: updated.planKey,
          cancelAtPeriodEnd: updated.cancelAtPeriodEnd,
        }, ctx)
      }
      const attempts: DunningAttempt[] = []
      for (let index = 0; index < policy.maxAttempts; index += 1) {
        const delay = delays[Math.min(index, delays.length - 1)]
        const dueAt = new Date(nowMs + delay * 1000).toISOString()
        const attempt = await adapter.dunningAttempts.create({
          tenantId: tenant,
          subscriptionId: subscription.id,
          invoiceId: input.invoiceId ?? null,
          customerId: subscription.customerId,
          attemptNumber: index + 1,
          dueAt,
          channel: policy.channel,
          status: "scheduled",
          result: null,
          nextAction: "retry",
          attemptedAt: null,
        })
        attempts.push(attempt)
      }
      await this.kernel.recordAudit("dunning", subscription.id, "dunning.scheduled", "scheduled", ctx, {
        subscriptionId: subscription.id,
        ...(input.invoiceId ? {invoiceId: input.invoiceId} : {}),
        attempts: attempts.length,
        ...(input.reason ? {reason: input.reason} : {}),
      })
      await this.kernel.publish(eventsModule.DunningScheduled, {
        subscriptionId: subscription.id,
        ...(input.invoiceId ? {invoiceId: input.invoiceId} : {}),
        attempts: attempts.length,
      }, ctx)
      return attempts
    })
  }

  private async attemptPayment(subscription: Subscription, invoiceId: string | null | undefined, ctx: PaymentsOperationContext): Promise<{succeeded: boolean; reason?: string}> {
    const adapter = this.kernel.adapter
    const tenant = this.kernel.tenantOf(ctx)
    if (invoiceId) {
      const invoice = await adapter.invoices.findById(invoiceId)
      if (!invoice || !sameTenant(invoice.tenantId, tenant)) {
        return {succeeded: false, reason: "invoice_missing"}
      }
      if (invoice.status === "paid") return {succeeded: true}
      if (invoice.status !== "open") return {succeeded: false, reason: "invoice_not_payable"}
      try {
        await this.kernel.invoices.payInvoice(invoice.id, ctx, {triggerDunning: false})
        return {succeeded: true}
      } catch (error) {
        if (isPaymentsError(error) && error.code === PAYMENTS_ERRORS.PROVIDER_PAYMENT_FAILED.code) {
          return {succeeded: false, reason: String(error.details?.reason ?? "payment_failed")}
        }
        throw error
      }
    }
    const result = await this.kernel.provider.payInvoice(`local:${subscription.id}`, {
      amount: subscription.amount,
      currency: subscription.currency,
      customerId: subscription.customerId,
      metadata: {subscriptionId: subscription.id},
    })
    if (result.status === "succeeded") return {succeeded: true}
    return {succeeded: false, reason: result.failureReason ?? "payment_failed"}
  }

  private async finalize(
    subscription: Subscription | null,
    attempt: DunningAttempt,
    ctx: PaymentsOperationContext,
    nowIso: string,
    reason: string,
    tenant: string | null,
  ): Promise<void> {
    const adapter = this.kernel.adapter
    const policy = this.kernel.config.dunning
    const finalAction = policy.finalAction
    const scheduled = (await adapter.dunningAttempts.findMany({
      tenantId: tenant as any, subscriptionId: attempt.subscriptionId, status: "scheduled",
    })).filter(entry => sameTenant(entry.tenantId, tenant))
    for (const entry of scheduled) {
      await adapter.dunningAttempts.update(entry.id, {status: "canceled", nextAction: "none", result: "dunning_finalized"})
    }
    if (subscription) {
      if (finalAction === "cancel" || finalAction === "terminate") {
        const updated = (await adapter.subscriptions.update(subscription.id, {
          status: "canceled",
          cancelAtPeriodEnd: false,
          canceledAt: nowIso,
          endedAt: nowIso,
        }))!
        if (this.kernel.config.capabilities.includes("entitlements")) {
          await this.kernel.entitlements.revokeForSubscription(updated.id, ctx, "dunning")
        }
        await this.kernel.publish(eventsModule.SubscriptionCanceled, {
          subscriptionId: updated.id,
          customerId: updated.customerId,
          immediate: true,
        }, ctx)
      } else {
        const updated = (await adapter.subscriptions.update(subscription.id, {status: "unpaid"}))!
        await this.kernel.publish(eventsModule.SubscriptionUpdated, {
          subscriptionId: updated.id,
          status: updated.status,
          planKey: updated.planKey,
          cancelAtPeriodEnd: updated.cancelAtPeriodEnd,
        }, ctx)
      }
    }
    await this.kernel.recordAudit("dunning", attempt.id, "dunning.exhausted", finalAction, ctx, {
      subscriptionId: attempt.subscriptionId,
      ...(attempt.invoiceId ? {invoiceId: attempt.invoiceId} : {}),
      attempts: attempt.attemptNumber,
      reason,
    })
    await this.kernel.publish(eventsModule.DunningExhausted, {
      subscriptionId: attempt.subscriptionId,
      ...(attempt.invoiceId ? {invoiceId: attempt.invoiceId} : {}),
      finalAction,
      attempts: attempt.attemptNumber,
    }, ctx)
    const customer = subscription
      ? await adapter.customers.findById(subscription.customerId)
      : null
    await this.kernel.notify({
      channel: policy.channel,
      template: "dunning.exhausted",
      ...(customer?.email ? {recipient: customer.email} : {}),
      ...(tenant ? {tenantId: tenant} : {}),
      data: {subscriptionId: attempt.subscriptionId, finalAction, invoiceId: attempt.invoiceId ?? null},
    })
    await this.kernel.startWorkflow("dunning-recovery", {
      subscriptionId: attempt.subscriptionId,
      invoiceId: attempt.invoiceId ?? null,
      finalAction,
      reason,
    }, ctx)
  }

  private async processAttempt(attempt: DunningAttempt, ctx: PaymentsOperationContext): Promise<DunningAttempt> {
    const adapter = this.kernel.adapter
    const tenant = this.kernel.tenantOf(ctx)
    const subscription = await adapter.subscriptions.findById(attempt.subscriptionId)
    if (!subscription || !sameTenant(subscription.tenantId, tenant) || subscription.status === "canceled") {
      const canceled = (await adapter.dunningAttempts.update(attempt.id, {
        status: "canceled", nextAction: "none", result: "subscription_inactive",
      }))!
      return canceled
    }
    const outcome = await this.attemptPayment(subscription, attempt.invoiceId, ctx)
    const nowMs = this.kernel.now()
    const nowIso = new Date(nowMs).toISOString()
    if (outcome.succeeded) {
      return adapter.transaction(async adapter => {
        const updated = (await adapter.dunningAttempts.update(attempt.id, {
          status: "succeeded",
          attemptedAt: nowIso,
          result: "succeeded",
          nextAction: "none",
        }))!
        const remaining = (await adapter.dunningAttempts.findMany({
          tenantId: tenant as any, subscriptionId: attempt.subscriptionId, status: "scheduled",
        })).filter(entry => sameTenant(entry.tenantId, tenant))
        for (const entry of remaining) {
          await adapter.dunningAttempts.update(entry.id, {
            status: "canceled", nextAction: "none", result: "payment_succeeded",
          })
        }
        const fresh = await adapter.subscriptions.findById(subscription.id)
        if (fresh && sameTenant(fresh.tenantId, tenant) && (fresh.status === "past_due" || fresh.status === "unpaid")) {
          const reactivated = (await adapter.subscriptions.update(fresh.id, {
            status: "active", pastDueSince: null,
          }))!
          await this.kernel.publish(eventsModule.SubscriptionUpdated, {
            subscriptionId: reactivated.id,
            status: reactivated.status,
            planKey: reactivated.planKey,
            cancelAtPeriodEnd: reactivated.cancelAtPeriodEnd,
          }, ctx)
        }
        await this.kernel.recordAudit("dunning", updated.id, "dunning.attempted", "succeeded", ctx, {
          subscriptionId: attempt.subscriptionId,
          attemptNumber: attempt.attemptNumber,
          ...(attempt.invoiceId ? {invoiceId: attempt.invoiceId} : {}),
        })
        await this.kernel.publish(eventsModule.DunningAttempted, {
          attemptId: updated.id,
          subscriptionId: attempt.subscriptionId,
          ...(attempt.invoiceId ? {invoiceId: attempt.invoiceId} : {}),
          attemptNumber: attempt.attemptNumber,
          result: "succeeded",
          nextAction: "none",
        }, ctx)
        return updated
      })
    }
    const reason = outcome.reason ?? "payment_failed"
    const policy = this.kernel.config.dunning
    const graceAnchor = Date.parse(subscription.pastDueSince ?? nowIso)
    const graceEndMs = graceAnchor + policy.graceDays * 86_400_000
    const graceExpired = nowMs >= graceEndMs
    const others = (await adapter.dunningAttempts.findMany({
      tenantId: tenant as any, subscriptionId: attempt.subscriptionId, status: "scheduled",
    })).filter(entry => sameTenant(entry.tenantId, tenant) && entry.id !== attempt.id)
    const nextScheduled = others.sort((left, right) => left.attemptNumber - right.attemptNumber)[0]
    const finalize = !nextScheduled || graceExpired
    const nextAction: DunningAttempt["nextAction"] = finalize ? finalNextAction(policy.finalAction) : "retry"
    return adapter.transaction(async adapter => {
      const updated = (await adapter.dunningAttempts.update(attempt.id, {
        status: "failed",
        attemptedAt: nowIso,
        result: reason,
        nextAction,
      }))!
      await this.kernel.recordAudit("dunning", updated.id, "dunning.attempted", finalize ? "exhausted" : "failed", ctx, {
        subscriptionId: attempt.subscriptionId,
        attemptNumber: attempt.attemptNumber,
        ...(attempt.invoiceId ? {invoiceId: attempt.invoiceId} : {}),
        reason,
        nextAction,
      })
      await this.kernel.publish(eventsModule.DunningAttempted, {
        attemptId: updated.id,
        subscriptionId: attempt.subscriptionId,
        ...(attempt.invoiceId ? {invoiceId: attempt.invoiceId} : {}),
        attemptNumber: attempt.attemptNumber,
        result: "failed",
        nextAction,
        ...(nextScheduled && !finalize ? {nextAttemptAt: nextScheduled.dueAt} : {}),
      }, ctx)
      if (finalize) {
        await this.finalize(subscription, updated, ctx, nowIso, reason, tenant)
      }
      return updated
    })
  }

  async processDue(ctx: PaymentsOperationContext = {}): Promise<DunningAttempt[]> {
    this.kernel.assertCapability("dunning")
    const tenant = this.kernel.tenantOf(ctx)
    const nowIso = new Date(this.kernel.now()).toISOString()
    const scheduled = (await this.kernel.adapter.dunningAttempts.findMany({
      tenantId: tenant as any, status: "scheduled",
    })).filter(attempt => sameTenant(attempt.tenantId, tenant) && attempt.dueAt <= nowIso)
      .sort((left, right) => left.dueAt.localeCompare(right.dueAt) || left.attemptNumber - right.attemptNumber)
    const processed: DunningAttempt[] = []
    const touchedSubscriptions = new Set<string>()
    for (const candidate of scheduled) {
      if (touchedSubscriptions.has(candidate.subscriptionId)) continue
      const fresh = await this.kernel.adapter.dunningAttempts.findById(candidate.id)
      if (!fresh || fresh.status !== "scheduled") continue
      touchedSubscriptions.add(candidate.subscriptionId)
      processed.push(await this.processAttempt(fresh, ctx))
    }
    return processed
  }

  async list(ctx: PaymentsOperationContext = {}, filter: DunningFilter = {}): Promise<DunningAttempt[]> {
    this.kernel.assertCapability("dunning")
    const tenant = this.kernel.tenantOf(ctx)
    const attempts = (await this.kernel.adapter.dunningAttempts.findMany({
      tenantId: tenant as any,
      ...(filter.subscriptionId ? {subscriptionId: filter.subscriptionId} : {}),
      ...(filter.invoiceId ? {invoiceId: filter.invoiceId} : {}),
      ...(filter.status ? {status: filter.status} : {}),
      ...(filter.customerId ? {customerId: filter.customerId} : {}),
    })).filter(attempt => sameTenant(attempt.tenantId, tenant))
    return attempts.sort((left, right) => left.createdAt.localeCompare(right.createdAt)
      || left.attemptNumber - right.attemptNumber)
  }

  async cancelForSubscription(
    subscriptionId: string,
    ctx: PaymentsOperationContext = {},
    reason = "canceled",
  ): Promise<DunningAttempt[]> {
    this.kernel.assertCapability("dunning")
    const adapter = this.kernel.adapter
    const tenant = this.kernel.tenantOf(ctx)
    return adapter.transaction(async adapter => {
      const scheduled = (await adapter.dunningAttempts.findMany({
        tenantId: tenant as any, subscriptionId, status: "scheduled",
      })).filter(attempt => sameTenant(attempt.tenantId, tenant))
      const canceled: DunningAttempt[] = []
      for (const attempt of scheduled) {
        const updated = (await adapter.dunningAttempts.update(attempt.id, {
          status: "canceled", nextAction: "none", result: reason,
        }))!
        canceled.push(updated)
      }
      if (canceled.length) {
        await this.kernel.recordAudit("dunning", subscriptionId, "dunning.canceled", reason, ctx, {
          subscriptionId, canceled: canceled.length,
        })
      }
      return canceled
    })
  }
}
