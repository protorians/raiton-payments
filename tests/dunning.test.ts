import "reflect-metadata"
import {describe, expect, it} from "bun:test"
import {PAYMENTS_ERRORS} from "../source/errors.ts"
import {context, expectPaymentsErrorAsync, seedPlan, setupKernel} from "./helpers.ts"

describe("dunning", () => {
  it("schedules retries idempotently, processes due attempts with an injected clock and stops on success", async () => {
    const {kernel, provider, clock} = setupKernel({
      config: {
        dunning: {
          maxAttempts: 3,
          retryDelaysSeconds: [100, 200, 400],
          graceDays: 7,
          finalAction: "cancel",
          channel: "email",
        },
      },
    })
    const ctx = context()
    await seedPlan(kernel, ctx, {key: "pro", amount: 1000})
    const subscription = await kernel.subscriptions.create({
      planKey: "pro", customer: {email: "dunning@example.test"},
    }, ctx)
    const invoice = await kernel.invoices.create({
      customerId: subscription.customerId,
      subscriptionId: subscription.id,
      lineItems: [{description: "Monthly", quantity: 1, unitAmount: 1000}],
    }, ctx)
    provider.setFailureMode(true, "insufficient_funds")
    const attempts = await kernel.dunning.onPaymentFailure({
      subscriptionId: subscription.id, invoiceId: invoice.id, reason: "insufficient_funds",
    }, ctx)
    expect(attempts).toHaveLength(3)
    expect(attempts.map(attempt => attempt.status)).toEqual(["scheduled", "scheduled", "scheduled"])
    expect(attempts.map(attempt => attempt.attemptNumber)).toEqual([1, 2, 3])
    expect(attempts[0].dueAt).toBe(new Date(clock.value + 100_000).toISOString())
    expect(attempts[1].dueAt).toBe(new Date(clock.value + 200_000).toISOString())
    expect(attempts[2].dueAt).toBe(new Date(clock.value + 400_000).toISOString())
    expect((await kernel.subscriptions.get(subscription.id, ctx)).status).toBe("past_due")

    const replay = await kernel.dunning.onPaymentFailure({subscriptionId: subscription.id}, ctx)
    expect(replay.map(attempt => attempt.id)).toEqual(attempts.map(attempt => attempt.id))
    expect(await kernel.dunning.list(ctx, {subscriptionId: subscription.id})).toHaveLength(3)
    expect(kernel.events.published().some(event => event.name === "payments.dunning.scheduled")).toBe(true)

    expect(await kernel.dunning.processDue(ctx)).toEqual([])
    clock.advance(101)
    const first = await kernel.dunning.processDue(ctx)
    expect(first).toHaveLength(1)
    expect(first[0].status).toBe("failed")
    expect(first[0].nextAction).toBe("retry")
    expect(first[0].result).toBe("insufficient_funds")
    let listed = await kernel.dunning.list(ctx, {subscriptionId: subscription.id})
    expect(listed.map(attempt => attempt.status)).toEqual(["failed", "scheduled", "scheduled"])
    const failedEvents = kernel.events.published().filter(event => event.name === "payments.dunning.attempted")
    expect(failedEvents).toHaveLength(1)
    expect(failedEvents[0].payload.result).toBe("failed")
    expect(failedEvents[0].payload.nextAction).toBe("retry")
    expect(failedEvents[0].payload.nextAttemptAt).toBeTruthy()

    provider.setFailureMode(false)
    clock.advance(200)
    const second = await kernel.dunning.processDue(ctx)
    expect(second).toHaveLength(1)
    expect(second[0].status).toBe("succeeded")
    expect(second[0].attemptNumber).toBe(2)
    listed = await kernel.dunning.list(ctx, {subscriptionId: subscription.id})
    expect(listed.map(attempt => attempt.status)).toEqual(["failed", "succeeded", "canceled"])
    expect((await kernel.subscriptions.get(subscription.id, ctx)).status).toBe("active")
    expect((await kernel.invoices.get(invoice.id, ctx)).status).toBe("paid")
    expect(await kernel.dunning.list(ctx, {subscriptionId: subscription.id, status: "scheduled"})).toHaveLength(0)
    expect(await kernel.dunning.processDue(ctx)).toEqual([])
    expect(kernel.events.published().filter(event => event.name === "payments.dunning.attempted")).toHaveLength(2)
    const audits = await kernel.audit.list(ctx, {resourceType: "dunning"})
    expect(audits.some(audit => audit.action === "dunning.attempted" && audit.decision === "succeeded")).toBe(true)
    expect(audits.some(audit => audit.action === "dunning.attempted" && audit.decision === "failed")).toBe(true)
  })

  it("exhausts retries and terminates the subscription with finalAction cancel", async () => {
    const {kernel, provider, clock} = setupKernel({
      config: {
        dunning: {
          maxAttempts: 2,
          retryDelaysSeconds: [100, 100],
          graceDays: 1,
          finalAction: "cancel",
          channel: "email",
        },
      },
    })
    const ctx = context()
    await seedPlan(kernel, ctx, {
      key: "pro", amount: 1000, entitlements: [{feature: "pro_features", kind: "boolean"}],
    })
    const subscription = await kernel.subscriptions.create({
      planKey: "pro", customer: {email: "exhaust@example.test"},
    }, ctx)
    provider.setFailureMode(true, "card_declined")
    await kernel.dunning.onPaymentFailure({subscriptionId: subscription.id, reason: "card_declined"}, ctx)
    clock.advance(101)
    const first = await kernel.dunning.processDue(ctx)
    expect(first).toHaveLength(1)
    expect(first[0].status).toBe("failed")
    expect(first[0].nextAction).toBe("retry")
    expect((await kernel.subscriptions.get(subscription.id, ctx)).status).toBe("past_due")
    clock.advance(101)
    const second = await kernel.dunning.processDue(ctx)
    expect(second).toHaveLength(1)
    expect(second[0].status).toBe("failed")
    expect(second[0].nextAction).toBe("terminate")
    expect(second[0].result).toBe("card_declined")
    const canceled = await kernel.subscriptions.get(subscription.id, ctx)
    expect(canceled.status).toBe("canceled")
    expect(canceled.canceledAt).toBeTruthy()
    expect(await kernel.dunning.list(ctx, {subscriptionId: subscription.id, status: "scheduled"})).toHaveLength(0)
    const exhausted = kernel.events.published().filter(event => event.name === "payments.dunning.exhausted")
    expect(exhausted).toHaveLength(1)
    expect(exhausted[0].payload.finalAction).toBe("cancel")
    expect(exhausted[0].payload.attempts).toBe(2)
    expect(kernel.events.published().some(event => event.name === "payments.subscription.canceled")).toBe(true)
    expect((await kernel.entitlements.check({feature: "pro_features"}, ctx)).allowed).toBe(false)
    expect(await kernel.dunning.processDue(ctx)).toEqual([])
  })

  it("applies grace expiry and suspends (unpaid) even when attempts remain", async () => {
    const {kernel, provider, clock} = setupKernel({
      config: {
        dunning: {
          maxAttempts: 3,
          retryDelaysSeconds: [100, 100, 100],
          graceDays: 0,
          finalAction: "suspend",
          channel: "webhook",
        },
      },
    })
    const ctx = context()
    await seedPlan(kernel, ctx, {
      key: "pro", amount: 1000, entitlements: [{feature: "pro_features", kind: "boolean"}],
    })
    const subscription = await kernel.subscriptions.create({
      planKey: "pro", customer: {email: "suspend@example.test"},
    }, ctx)
    provider.setFailureMode(true, "card_declined")
    await kernel.dunning.onPaymentFailure({subscriptionId: subscription.id, reason: "card_declined"}, ctx)
    clock.advance(101)
    const processed = await kernel.dunning.processDue(ctx)
    expect(processed).toHaveLength(1)
    expect(processed[0].status).toBe("failed")
    expect(processed[0].nextAction).toBe("suspend")
    const suspended = await kernel.subscriptions.get(subscription.id, ctx)
    expect(suspended.status).toBe("unpaid")
    const listed = await kernel.dunning.list(ctx, {subscriptionId: subscription.id})
    expect(listed.map(attempt => attempt.status)).toEqual(["failed", "canceled", "canceled"])
    const exhausted = kernel.events.published().filter(event => event.name === "payments.dunning.exhausted")
    expect(exhausted).toHaveLength(1)
    expect(exhausted[0].payload.finalAction).toBe("suspend")
    const check = await kernel.entitlements.check({feature: "pro_features"}, ctx)
    expect(check.allowed).toBe(false)
    expect(check.reason).toBe("subscription_unpaid")
    await expectPaymentsErrorAsync(
      () => kernel.dunning.onPaymentFailure({subscriptionId: "missing"}, ctx),
      PAYMENTS_ERRORS.SUBSCRIPTION_NOT_FOUND.code,
    )
  })

  it("cancels scheduled dunning when an invoice is disputed", async () => {
    const {kernel, provider} = setupKernel()
    const ctx = context()
    await seedPlan(kernel, ctx, {key: "pro", amount: 1000})
    const subscription = await kernel.subscriptions.create({
      planKey: "pro", customer: {email: "dispute@example.test"},
    }, ctx)
    const invoice = await kernel.invoices.create({
      customerId: subscription.customerId,
      subscriptionId: subscription.id,
      lineItems: [{description: "Monthly", quantity: 1, unitAmount: 1000}],
    }, ctx)
    provider.setFailureMode(true)
    await expectPaymentsErrorAsync(() => kernel.invoices.payInvoice(invoice.id, ctx), PAYMENTS_ERRORS.PROVIDER_PAYMENT_FAILED.code)
    expect(await kernel.dunning.list(ctx, {subscriptionId: subscription.id, status: "scheduled"})).toHaveLength(4)
    await kernel.invoices.markDisputed(invoice.id, "contested charge", ctx)
    expect(await kernel.dunning.list(ctx, {subscriptionId: subscription.id, status: "scheduled"})).toHaveLength(0)
    expect(await kernel.dunning.list(ctx, {subscriptionId: subscription.id, status: "canceled"})).toHaveLength(4)
    expect(kernel.events.published().some(event => event.name === "payments.invoice.disputed")).toBe(true)
  })
})
