import "reflect-metadata"
import {describe, expect, it} from "bun:test"
import {PAYMENTS_ERRORS} from "../source/errors.ts"
import {context, createClock, expectPaymentsErrorAsync, seedPlan, setupKernel, WEBHOOK_SECRET} from "./helpers.ts"

const DAY = 86_400

describe("plans and prices", () => {
  it("keeps plan versions immutable and selects the latest active version", async () => {
    const {kernel} = setupKernel()
    const ctx = context()
    const plan = await kernel.plans.createPlan({
      key: "starter",
      name: "Starter",
      entitlements: [{feature: "projects", kind: "limit", limit: 3}],
    }, ctx)
    expect(plan.version).toBe(1)
    expect(plan.status).toBe("active")
    const updated = await kernel.plans.updatePlan(plan.id, {
      name: "Starter Plus",
      entitlements: [{feature: "projects", kind: "limit", limit: 10}, {feature: "sso", kind: "boolean"}],
    }, ctx)
    expect(updated.version).toBe(2)
    expect(updated.id).not.toBe(plan.id)
    const original = await kernel.plans.getPlan("starter", {version: 1}, ctx)
    expect(original.name).toBe("Starter")
    expect(original.entitlements).toEqual([{feature: "projects", kind: "limit", limit: 3}])
    expect(original.updatedAt).toBe(plan.updatedAt)
    const latest = await kernel.plans.getPlan("starter", {}, ctx)
    expect(latest.version).toBe(2)
    expect(latest.name).toBe("Starter Plus")
    const archived = await kernel.plans.updatePlan(latest.id, {status: "archived"}, ctx)
    expect(archived.status).toBe("archived")
    expect(archived.version).toBe(2)
    await expectPaymentsErrorAsync(
      () => kernel.plans.createPlan({key: "starter", name: "Dup", version: 1}, ctx),
      PAYMENTS_ERRORS.PLAN_CONFLICT.code,
    )
    await expectPaymentsErrorAsync(
      () => kernel.plans.createPlan({key: "bad", name: "Bad", entitlements: [{feature: "x", kind: "limit", limit: 0}]}, ctx),
      PAYMENTS_ERRORS.PLAN_INVALID.code,
    )
    await expectPaymentsErrorAsync(
      () => kernel.plans.createPlan({key: "bad2", name: "Bad", entitlements: [{feature: "x"}, {feature: "x"}]}, ctx),
      PAYMENTS_ERRORS.PLAN_INVALID.code,
    )
    const listed = await kernel.plans.listPlans(ctx, {})
    expect(listed.map(item => `${item.key}@${item.version}`).sort()).toEqual(["starter@1", "starter@2"])
  })

  it("validates price currency, interval, amount and trial bounds", async () => {
    const {kernel} = setupKernel()
    const ctx = context()
    const {plan} = await seedPlan(kernel, ctx, {key: "price-plan", createPrice: false})
    await expectPaymentsErrorAsync(
      () => kernel.plans.createPrice({planId: plan.id, currency: "JPY", amount: 1000, interval: "month"}, ctx),
      PAYMENTS_ERRORS.CURRENCY_UNSUPPORTED.code,
    )
    await expectPaymentsErrorAsync(
      () => kernel.plans.createPrice({planId: plan.id, currency: "EUR", amount: 1000, interval: "hour"}, ctx),
      PAYMENTS_ERRORS.INTERVAL_UNSUPPORTED.code,
    )
    await expectPaymentsErrorAsync(
      () => kernel.plans.createPrice({planId: plan.id, currency: "EUR", amount: 0, interval: "month"}, ctx),
      PAYMENTS_ERRORS.PRICE_INVALID.code,
    )
    await expectPaymentsErrorAsync(
      () => kernel.plans.createPrice({planId: plan.id, currency: "EUR", amount: 1000, interval: "month", trialDays: 400}, ctx),
      PAYMENTS_ERRORS.TRIAL_INVALID.code,
    )
    const price = await kernel.plans.createPrice({
      planId: plan.id, currency: "EUR", amount: 1000, interval: "month", trialDays: 7,
    }, ctx)
    expect(price.currency).toBe("EUR")
    expect(price.trialDays).toBe(7)
    expect(price.status).toBe("active")
    const prices = await kernel.plans.listPrices(ctx, {planKey: "price-plan"})
    expect(prices).toHaveLength(1)
    expect((await kernel.plans.getPrice(price.id, ctx)).id).toBe(price.id)
  })
})

describe("checkout, webhook and entitlements", () => {
  it("completes the full purchase journey idempotently and grants entitlements", async () => {
    const {kernel, adapter, provider} = setupKernel()
    const ctx = context()
    await seedPlan(kernel, ctx, {
      key: "pro",
      amount: 2000,
      entitlements: [{feature: "pro_features", kind: "boolean"}, {feature: "api_calls", kind: "limit", limit: 100}],
    })
    const input = {
      planKey: "pro",
      customer: {email: "alice@example.test", name: "Alice", jurisdiction: "FR"},
      idempotencyKey: "idem-1",
    }
    const session = await kernel.checkout.createSession(input, ctx)
    expect(session.status).toBe("pending")
    expect(session.amount).toBe(2000)
    expect(session.currency).toBe("EUR")
    expect(session.redirectUrl).toContain("checkout.fake.raiton.local")
    expect(session.providerSessionId).toBeTruthy()

    const replay = await kernel.checkout.createSession(input, ctx)
    expect(replay.id).toBe(session.id)
    expect(await adapter.checkoutSessions.count()).toBe(1)
    expect(await adapter.customers.count()).toBe(1)
    await expectPaymentsErrorAsync(
      () => kernel.checkout.createSession({...input, planKey: "pro", customer: {email: "other@example.test"}}, ctx),
      PAYMENTS_ERRORS.IDEMPOTENCY_CONFLICT.code,
    )
    await expectPaymentsErrorAsync(
      () => kernel.checkout.createSession({planKey: "pro", customer: {email: "x@example.test"}}, ctx),
      PAYMENTS_ERRORS.IDEMPOTENCY_REQUIRED.code,
    )

    const before = await kernel.checkout.status(session.id, ctx)
    expect(before.session.status).toBe("pending")
    expect(before.subscription).toBeNull()
    expect(before.entitlements).toEqual([])

    const hook = provider.completeSession(session.providerSessionId, "succeeded")
    const processed = await kernel.checkout.handleWebhook({payload: hook.payload, signature: hook.signature}, ctx)
    expect(processed.status).toBe("processed")
    expect(processed.duplicate).toBe(false)
    const subscriptionId = processed.result?.subscriptionId as string
    expect(subscriptionId).toBeTruthy()

    const status = await kernel.checkout.status(session.id, ctx)
    expect(status.session.status).toBe("completed")
    expect(status.subscription?.id).toBe(subscriptionId)
    expect(status.subscription?.status).toBe("active")
    expect(status.entitlements).toHaveLength(2)

    const feature = await kernel.entitlements.check({feature: "pro_features"}, ctx)
    expect(feature.allowed).toBe(true)
    expect(feature.reason).toBe("entitled")
    const missing = await kernel.entitlements.check({feature: "sso"}, ctx)
    expect(missing.allowed).toBe(false)
    expect(missing.reason).toBe("not_entitled")
    await expectPaymentsErrorAsync(
      () => kernel.entitlements.requireEntitlement({feature: "sso"}, ctx),
      PAYMENTS_ERRORS.ENTITLEMENT_DENIED.code,
    )

    const consumed = await kernel.entitlements.consume({feature: "api_calls", quantity: 3}, ctx)
    expect(consumed.used).toBe(3)
    expect(consumed.remaining).toBe(97)
    const checkLimited = await kernel.entitlements.check({feature: "api_calls", quantity: 98}, ctx)
    expect(checkLimited.allowed).toBe(false)
    expect(checkLimited.reason).toBe("limit_exceeded")
    await expectPaymentsErrorAsync(
      () => kernel.entitlements.consume({feature: "api_calls", quantity: 98}, ctx),
      PAYMENTS_ERRORS.QUOTA_EXCEEDED.code,
    )
    expect((await kernel.entitlements.list(ctx, {feature: "api_calls"}))[0].used).toBe(3)

    const duplicate = await kernel.checkout.handleWebhook({payload: hook.payload, signature: hook.signature}, ctx)
    expect(duplicate.duplicate).toBe(true)
    expect(duplicate.status).toBe("duplicate")
    expect(await adapter.subscriptions.count()).toBe(1)
    expect(await adapter.entitlements.count()).toBe(2)
    expect(await adapter.payments.count()).toBe(1)
    expect(await adapter.providerEvents.count()).toBe(1)

    const names = kernel.events.published().map(event => event.name)
    expect(names).toContain("payments.checkout.created")
    expect(names).toContain("payments.checkout.completed")
    expect(names).toContain("payments.subscription.created")
    expect(names).toContain("payments.entitlement.granted")
    expect(names).toContain("payments.payment.succeeded")
    expect(names).toContain("payments.audit.recorded")
    const audits = await kernel.audit.list(ctx, {resourceType: "checkout"})
    expect(audits.some(audit => audit.action === "checkout.completed" && audit.decision === "completed")).toBe(true)
    expect(audits.every(audit => audit.actorId === "actor-1" && audit.correlationId === "corr-1")).toBe(true)

    await expectPaymentsErrorAsync(
      () => kernel.checkout.getSession("missing", ctx),
      PAYMENTS_ERRORS.CHECKOUT_NOT_FOUND.code,
    )
  })

  it("marks failed sessions and refuses forged, stale or card-bearing webhooks", async () => {
    const {kernel, adapter, provider, clock} = setupKernel()
    const ctx = context()
    await seedPlan(kernel, ctx, {key: "pro", amount: 1500})
    const session = await kernel.checkout.createSession({
      planKey: "pro", customer: {email: "bob@example.test"}, idempotencyKey: "idem-fail",
    }, ctx)

    await expectPaymentsErrorAsync(
      () => kernel.checkout.createSession({
        planKey: "pro", customer: {email: "card@example.test", cardNumber: "4242424242424242", cvv: "123"} as any,
        idempotencyKey: "idem-card",
      }, ctx),
      PAYMENTS_ERRORS.CARD_DATA_FORBIDDEN.code,
    )
    expect(await adapter.checkoutSessions.count()).toBe(1)
    expect(await adapter.customers.count()).toBe(1)

    const hook = provider.completeSession(session.providerSessionId, "succeeded")
    await expectPaymentsErrorAsync(
      () => kernel.checkout.handleWebhook({payload: hook.payload, signature: "t=1,v1=deadbeef"}, ctx),
      PAYMENTS_ERRORS.WEBHOOK_INVALID.code,
    )
    await expectPaymentsErrorAsync(
      () => kernel.checkout.handleWebhook({payload: hook.payload, signature: hook.signature, timestamp: hook.timestamp - 1}, ctx),
      PAYMENTS_ERRORS.WEBHOOK_INVALID.code,
    )
    await expectPaymentsErrorAsync(
      () => kernel.checkout.handleWebhook({payload: hook.payload, signature: hook.signature, timestamp: "bad"}, ctx),
      PAYMENTS_ERRORS.WEBHOOK_INVALID.code,
    )
    clock.advance(600)
    await expectPaymentsErrorAsync(
      () => kernel.checkout.handleWebhook({payload: hook.payload, signature: hook.signature}, ctx),
      PAYMENTS_ERRORS.WEBHOOK_INVALID.code,
    )
    expect(await adapter.subscriptions.count()).toBe(0)
    expect(await adapter.providerEvents.count()).toBe(0)

    // A valid signature over an event carrying card fields is rejected fail-closed.
    const cardEvent = JSON.stringify({
      eventId: "evt_card",
      type: "checkout.completed",
      data: {sessionId: session.providerSessionId, cardNumber: "4242424242424242", cvv: "999"},
    })
    const timestamp = Math.floor(clock.value / 1000)
    const signature = provider.signWebhook(cardEvent, WEBHOOK_SECRET, timestamp)
    await expectPaymentsErrorAsync(
      () => kernel.checkout.handleWebhook({payload: cardEvent, signature}, ctx),
      PAYMENTS_ERRORS.CARD_DATA_FORBIDDEN.code,
    )
    expect(await adapter.providerEvents.count()).toBe(0)

    const failedSession = await kernel.checkout.createSession({
      planKey: "pro", customer: {email: "bob-failed@example.test"}, idempotencyKey: "idem-fail-2",
    }, ctx)
    const failed = provider.completeSession(failedSession.providerSessionId, "failed", {reason: "insufficient_funds"})
    const failedResult = await kernel.checkout.handleWebhook({payload: failed.payload, signature: failed.signature}, ctx)
    expect(failedResult.status).toBe("processed")
    const status = await kernel.checkout.status(failedSession.id, ctx)
    expect(status.session.status).toBe("failed")
    expect(status.session.failureReason).toBe("insufficient_funds")
    expect(await adapter.subscriptions.count()).toBe(0)
  })

  it("enforces checkout session and active subscription quotas", async () => {
    const first = setupKernel({config: {quotas: {maxCheckoutSessions: 1}}})
    const ctx = context()
    await seedPlan(first.kernel, ctx, {key: "pro", amount: 1000})
    await first.kernel.checkout.createSession({
      planKey: "pro", customer: {email: "one@example.test"}, idempotencyKey: "q1",
    }, ctx)
    const quota = await expectPaymentsErrorAsync(
      () => first.kernel.checkout.createSession({
        planKey: "pro", customer: {email: "two@example.test"}, idempotencyKey: "q2",
      }, ctx),
      PAYMENTS_ERRORS.QUOTA_EXCEEDED.code,
    )
    expect(quota.details?.dimension).toBe("checkout_sessions")
    expect(quota.details?.limit).toBe(1)

    const second = setupKernel({config: {quotas: {maxActiveSubscriptions: 1}}})
    await seedPlan(second.kernel, ctx, {key: "pro", amount: 1000})
    await second.kernel.subscriptions.create({
      planKey: "pro", customer: {email: "sub1@example.test"},
    }, ctx)
    const subQuota = await expectPaymentsErrorAsync(
      () => second.kernel.subscriptions.create({
        planKey: "pro", customer: {email: "sub2@example.test"},
      }, ctx),
      PAYMENTS_ERRORS.QUOTA_EXCEEDED.code,
    )
    expect(subQuota.details?.dimension).toBe("active_subscriptions")
    expect(subQuota.details?.limit).toBe(1)
  })
})

describe("subscriptions lifecycle", () => {
  it("supports trials, deterministic proration, downgrade, cancellation and renewal", async () => {
    const {kernel, clock} = setupKernel()
    const ctx = context()
    await seedPlan(kernel, ctx, {
      key: "pro", amount: 2000,
      entitlements: [{feature: "pro_features", kind: "boolean"}, {feature: "api_calls", kind: "limit", limit: 100}],
    })
    await seedPlan(kernel, ctx, {
      key: "enterprise", amount: 6000,
      entitlements: [
        {feature: "pro_features", kind: "boolean"},
        {feature: "api_calls", kind: "limit", limit: 1000},
        {feature: "sso", kind: "boolean"},
      ],
    })

    const trial = await kernel.subscriptions.create({
      planKey: "pro", customer: {email: "trial@example.test"}, trialDays: 14,
    }, ctx)
    expect(trial.status).toBe("trialing")
    expect(trial.trialEnd).toBe(new Date(clock.value + 14 * DAY * 1000).toISOString())
    expect(trial.currentPeriodEnd).toBe(trial.trialEnd!)
    expect((await kernel.entitlements.check({feature: "pro_features"}, ctx)).allowed).toBe(true)
    clock.advance(15 * DAY)
    const renewedTrial = await kernel.subscriptions.renew(trial.id, {autoPay: false}, ctx)
    expect(renewedTrial.subscription.status).toBe("active")
    expect(renewedTrial.subscription.currentPeriodStart).toBe(trial.trialEnd!)
    expect(renewedTrial.invoice?.status).toBe("open")
    expect(renewedTrial.invoice?.total).toBe(2000)
    expect(renewedTrial.invoice?.subscriptionId).toBe(trial.id)

    // Fresh deterministic clock for half-period proration (Jan 31 days, 15.5 days elapsed).
    const fresh = setupKernel({clock: createClock(Date.parse("2026-01-01T00:00:00.000Z"))})
    const freshCtx = context()
    await seedPlan(fresh.kernel, freshCtx, {
      key: "pro", amount: 2000,
      entitlements: [{feature: "pro_features", kind: "boolean"}, {feature: "api_calls", kind: "limit", limit: 100}],
    })
    await seedPlan(fresh.kernel, freshCtx, {
      key: "enterprise", amount: 6000,
      entitlements: [
        {feature: "pro_features", kind: "boolean"},
        {feature: "api_calls", kind: "limit", limit: 1000},
        {feature: "sso", kind: "boolean"},
      ],
    })
    const sub = await fresh.kernel.subscriptions.create({
      planKey: "pro", customer: {email: "billing@example.test"},
    }, freshCtx)
    expect(sub.currentPeriodEnd).toBe("2026-02-01T00:00:00.000Z")
    fresh.clock.advance(15 * DAY + 12 * 3600)
    const upgraded = await fresh.kernel.subscriptions.changePlan(sub.id, {planKey: "enterprise"}, freshCtx)
    expect(upgraded.proration.fromAmount).toBe(2000)
    expect(upgraded.proration.toAmount).toBe(6000)
    expect(upgraded.proration.credit).toBe(1000)
    expect(upgraded.proration.charge).toBe(3000)
    expect(upgraded.proration.net).toBe(2000)
    expect(upgraded.subscription.planKey).toBe("enterprise")
    expect(upgraded.subscription.amount).toBe(6000)
    expect(upgraded.invoice?.total).toBe(2000)
    expect(upgraded.invoice?.status).toBe("open")
    const activeEntitlements = await fresh.kernel.entitlements.list(freshCtx, {status: "active"})
    expect(activeEntitlements.map(item => item.feature).sort()).toEqual(["api_calls", "pro_features", "sso"])
    expect(activeEntitlements.find(item => item.feature === "api_calls")?.limit).toBe(1000)
    expect((await fresh.kernel.entitlements.check({feature: "sso"}, freshCtx)).allowed).toBe(true)
    const revoked = await fresh.kernel.entitlements.list(freshCtx, {status: "revoked"})
    expect(revoked).toHaveLength(2)

    const downgraded = await fresh.kernel.subscriptions.changePlan(sub.id, {planKey: "pro"}, freshCtx)
    expect(downgraded.proration.net).toBe(-2000)
    expect(downgraded.invoice).toBeNull()
    expect(downgraded.subscription.amount).toBe(2000)
    const afterDowngrade = await fresh.kernel.entitlements.list(freshCtx, {status: "active"})
    expect(afterDowngrade.map(item => item.feature).sort()).toEqual(["api_calls", "pro_features"])
    expect((await fresh.kernel.entitlements.check({feature: "sso"}, freshCtx)).allowed).toBe(false)

    const scheduled = await fresh.kernel.subscriptions.cancel(sub.id, {atPeriodEnd: true, reason: "too expensive"}, freshCtx)
    expect(scheduled.status).toBe("active")
    expect(scheduled.cancelAtPeriodEnd).toBe(true)
    fresh.clock.advance(20 * DAY)
    const ended = await fresh.kernel.subscriptions.renew(sub.id, {}, freshCtx)
    expect(ended.subscription.status).toBe("canceled")
    expect(ended.invoice).toBeNull()
    expect((await fresh.kernel.entitlements.list(freshCtx, {status: "active"}))).toHaveLength(0)
    await expectPaymentsErrorAsync(
      () => fresh.kernel.subscriptions.cancel(sub.id, {immediate: true}, freshCtx),
      PAYMENTS_ERRORS.SUBSCRIPTION_CANCELED.code,
    )

    const other = await fresh.kernel.subscriptions.create({
      planKey: "pro", customer: {email: "cancel@example.test"},
    }, freshCtx)
    const canceled = await fresh.kernel.subscriptions.cancel(other.id, {immediate: true}, freshCtx)
    expect(canceled.status).toBe("canceled")
    expect(canceled.canceledAt).toBeTruthy()
    expect(fresh.kernel.events.published().some(event => event.name === "payments.subscription.canceled")).toBe(true)
    expect(kernel.events.published().some(event => event.name === "payments.subscription.renewed")).toBe(true)
    expect(fresh.kernel.events.published().some(event => event.name === "payments.subscription.updated")).toBe(true)
  })

  it("scopes entitlements by organization and user and denies on past_due/canceled as configured", async () => {
    const {kernel} = setupKernel()
    const ctx = context()
    await seedPlan(kernel, ctx, {
      key: "orgplan", amount: 3000,
      entitlements: [{feature: "org_feature", kind: "boolean"}],
    })
    const subscription = await kernel.subscriptions.create({
      planKey: "orgplan",
      customer: {email: "org@example.test", organizationId: "org-a", userId: "user-1"},
    }, ctx)
    expect((await kernel.entitlements.check({feature: "org_feature", organizationId: "org-a"}, ctx)).allowed).toBe(true)
    expect((await kernel.entitlements.check({feature: "org_feature", organizationId: "org-b"}, ctx)).allowed).toBe(false)
    expect((await kernel.entitlements.check({feature: "org_feature"}, ctx)).allowed).toBe(false)
    const mismatch = await kernel.entitlements.check(
      {feature: "org_feature", organizationId: "org-b"},
      context({organizationId: "org-a"}),
    )
    expect(mismatch.reason).toBe("organization_mismatch")

    const granted = await kernel.entitlements.grant({
      feature: "reports", kind: "limit", limit: 5, organizationId: "org-a", userId: "user-1",
    }, ctx)
    expect(granted.source).toBe("grant")
    expect((await kernel.entitlements.check({feature: "reports", organizationId: "org-a", userId: "user-1"}, ctx)).allowed).toBe(true)
    expect((await kernel.entitlements.check({feature: "reports", organizationId: "org-a", userId: "user-2"}, ctx)).allowed).toBe(false)
    await expectPaymentsErrorAsync(
      () => kernel.entitlements.consume({feature: "reports", organizationId: "org-a", userId: "user-1", quantity: 6}, ctx),
      PAYMENTS_ERRORS.QUOTA_EXCEEDED.code,
    )
    const used = await kernel.entitlements.consume({feature: "reports", organizationId: "org-a", userId: "user-1", quantity: 5}, ctx)
    expect(used.remaining).toBe(0)
    await expectPaymentsErrorAsync(
      () => kernel.entitlements.consume({feature: "reports", organizationId: "org-a", userId: "user-1", quantity: 1}, ctx),
      PAYMENTS_ERRORS.QUOTA_EXCEEDED.code,
    )

    await kernel.dunning.onPaymentFailure({subscriptionId: subscription.id, reason: "card_declined"}, ctx)
    const pastDue = await kernel.entitlements.check({feature: "org_feature", organizationId: "org-a"}, ctx)
    expect(pastDue.allowed).toBe(false)
    expect(pastDue.reason).toBe("subscription_past_due")

    const allowed = setupKernel({config: {entitlements: {allowPastDue: true, allowCanceled: true}}})
    const allowedCtx = context()
    await seedPlan(allowed.kernel, allowedCtx, {
      key: "flex", amount: 1000, entitlements: [{feature: "flex_feature", kind: "boolean"}],
    })
    const flexSub = await allowed.kernel.subscriptions.create({
      planKey: "flex", customer: {email: "flex@example.test"},
    }, allowedCtx)
    await allowed.kernel.dunning.onPaymentFailure({subscriptionId: flexSub.id, reason: "card_declined"}, allowedCtx)
    expect((await allowed.kernel.entitlements.check({feature: "flex_feature"}, allowedCtx)).allowed).toBe(true)
    await allowed.kernel.subscriptions.cancel(flexSub.id, {immediate: true}, allowedCtx)
    expect((await allowed.kernel.entitlements.check({feature: "flex_feature"}, allowedCtx)).allowed).toBe(true)
  })
})
