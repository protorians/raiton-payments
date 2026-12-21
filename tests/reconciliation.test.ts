import "reflect-metadata"
import {describe, expect, it} from "bun:test"
import {PAYMENTS_ERRORS} from "../source/errors.ts"
import {context, expectPaymentsErrorAsync, seedPlan, setupKernel} from "./helpers.ts"

describe("reconciliation", () => {
  it("applies webhooks idempotently by event id and detects mismatches", async () => {
    const {kernel, adapter, provider, clock} = setupKernel()
    const ctx = context()
    await seedPlan(kernel, ctx, {
      key: "pro", amount: 2000,
      entitlements: [{feature: "pro_features", kind: "boolean"}],
    })
    const session = await kernel.checkout.createSession({
      planKey: "pro", customer: {email: "reconcile@example.test"}, idempotencyKey: "reconcile-1",
    }, ctx)
    const hook = provider.completeSession(session.providerSessionId, "succeeded")
    const first = await kernel.reconciliation.handleWebhook({payload: hook.payload, signature: hook.signature}, ctx)
    expect(first.status).toBe("processed")
    expect(first.duplicate).toBe(false)
    const subscriptionId = first.result?.subscriptionId as string
    const subscription = await kernel.subscriptions.get(subscriptionId, ctx)
    expect(await adapter.subscriptions.count()).toBe(1)

    const duplicate = await kernel.reconciliation.handleWebhook({payload: hook.payload, signature: hook.signature}, ctx)
    expect(duplicate.duplicate).toBe(true)
    expect(duplicate.status).toBe("duplicate")
    expect(await adapter.subscriptions.count()).toBe(1)

    // Same session completed again with a fresh event id: idempotent state, no double subscription.
    const again = provider.emitWebhook("checkout.completed", {
      sessionId: session.providerSessionId, amount: 2000, currency: "EUR",
    })
    const againResult = await kernel.reconciliation.handleWebhook({payload: again.payload, signature: again.signature}, ctx)
    expect(againResult.status).toBe("processed")
    expect(againResult.result?.alreadyCompleted).toBe(true)
    expect(await adapter.subscriptions.count()).toBe(1)

    const invoice = await kernel.invoices.create({
      customerId: subscription.customerId,
      subscriptionId: subscription.id,
      lineItems: [{description: "Monthly", quantity: 1, unitAmount: 2000}],
      jurisdiction: "FR",
    }, ctx)
    expect(invoice.total).toBe(2400)
    const paidEvent = provider.emitWebhook("invoice.paid", {
      providerInvoiceId: invoice.providerInvoiceId,
      amount: invoice.total,
      currency: invoice.currency,
      paymentId: "fake_payment_reconcile",
    }, {eventId: "evt_invoice_paid"})
    const paid = await kernel.reconciliation.handleWebhook({payload: paidEvent.payload, signature: paidEvent.signature}, ctx)
    expect(paid.status).toBe("processed")
    expect((await kernel.invoices.get(invoice.id, ctx)).status).toBe("paid")
    const payments = await kernel.invoices.listPayments(ctx, {invoiceId: invoice.id, status: "succeeded"})
    expect(payments.some(payment => payment.providerPaymentId === "fake_payment_reconcile")).toBe(true)
    expect(await adapter.providerEvents.count()).toBe(3)

    const invoice2 = await kernel.invoices.create({
      customerId: subscription.customerId,
      subscriptionId: subscription.id,
      lineItems: [{description: "Second", quantity: 1, unitAmount: 1000}],
    }, ctx)
    const mismatchEvent = provider.emitWebhook("invoice.paid", {
      providerInvoiceId: invoice2.providerInvoiceId,
      amount: 1,
      currency: invoice2.currency,
    }, {eventId: "evt_amount_mismatch"})
    const mismatch = await kernel.reconciliation.handleWebhook({payload: mismatchEvent.payload, signature: mismatchEvent.signature}, ctx)
    expect(mismatch.status).toBe("mismatch")
    expect(mismatch.exceptionId).toBeTruthy()
    expect((await kernel.invoices.get(invoice2.id, ctx)).status).toBe("open")
    const openExceptions = await kernel.reconciliation.listExceptions(ctx, {status: "open"})
    expect(openExceptions).toHaveLength(1)
    expect(openExceptions[0].kind).toBe("amount_mismatch")
    expect(openExceptions[0].invoiceId).toBe(invoice2.id)
    const resolved = await kernel.reconciliation.resolveException(mismatch.exceptionId!, ctx)
    expect(resolved.status).toBe("resolved")
    expect(await kernel.reconciliation.listExceptions(ctx, {status: "resolved"})).toHaveLength(1)

    const ghost = provider.emitWebhook("subscription.updated", {subscriptionId: "ghost-sub"}, {eventId: "evt_ghost"})
    const ghostResult = await kernel.reconciliation.handleWebhook({payload: ghost.payload, signature: ghost.signature}, ctx)
    expect(ghostResult.status).toBe("mismatch")
    const ghostExceptions = await kernel.reconciliation.listExceptions(ctx, {status: "open"})
    expect(ghostExceptions.some(exception => exception.kind === "missing_locally")).toBe(true)

    const unknown = provider.emitWebhook("some.unknown.event", {foo: "bar"}, {eventId: "evt_unknown"})
    const unknownResult = await kernel.reconciliation.handleWebhook({payload: unknown.payload, signature: unknown.signature}, ctx)
    expect(unknownResult.status).toBe("ignored")

    const events = await kernel.reconciliation.listEvents(ctx, {})
    expect(events.length).toBe(6)
    expect(events.some(event => event.eventId === "evt_amount_mismatch" && event.status === "mismatch")).toBe(true)
    expect(kernel.events.published().some(event => event.name === "payments.reconciliation.mismatch")).toBe(true)
    expect(kernel.events.published().some(event => event.name === "payments.reconciliation.processed")).toBe(true)

    // Clock used for freshness: an old timestamp is rejected.
    const stale = provider.emitWebhook("invoice.paid", {
      providerInvoiceId: invoice2.providerInvoiceId, amount: 1000, currency: invoice2.currency,
    }, {eventId: "evt_stale", timestamp: Math.floor(clock.value / 1000) - 600})
    await expectPaymentsErrorAsync(
      () => kernel.reconciliation.handleWebhook({payload: stale.payload, signature: stale.signature}, ctx),
      PAYMENTS_ERRORS.WEBHOOK_INVALID.code,
    )
    expect(kernel.events.published().some(event => event.name === "payments.audit.recorded"
      && event.payload.decision === "denied")).toBe(true)
  })

  it("detects drift between local subscriptions/invoices and the provider", async () => {
    const {kernel, provider} = setupKernel()
    const ctx = context()
    await seedPlan(kernel, ctx, {key: "pro", amount: 2000})
    const session = await kernel.checkout.createSession({
      planKey: "pro", customer: {email: "drift@example.test"}, idempotencyKey: "drift-1",
    }, ctx)
    const hook = provider.completeSession(session.providerSessionId, "succeeded")
    const processed = await kernel.reconciliation.handleWebhook({payload: hook.payload, signature: hook.signature}, ctx)
    const subscription = await kernel.subscriptions.get(processed.result!.subscriptionId as string, ctx)
    expect(subscription.providerSubscriptionId).toBeTruthy()
    const invoice = await kernel.invoices.create({
      customerId: subscription.customerId,
      subscriptionId: subscription.id,
      lineItems: [{description: "Monthly", quantity: 1, unitAmount: 2000}],
    }, ctx)
    expect(invoice.providerInvoiceId).toBeTruthy()

    const clean = await kernel.reconciliation.detectDrift(ctx)
    expect(clean.checkedSubscriptions).toBe(1)
    expect(clean.checkedInvoices).toBe(1)
    expect(clean.exceptions).toEqual([])

    await provider.updateSubscription(subscription.providerSubscriptionId!, {status: "canceled"})
    await provider.payInvoice(invoice.providerInvoiceId!, {amount: invoice.total, currency: invoice.currency})
    await kernel.adapter.invoices.update(invoice.id, {total: 9999})
    const drifted = await kernel.reconciliation.detectDrift(ctx)
    expect(drifted.exceptions.length).toBeGreaterThanOrEqual(3)
    const kinds = drifted.exceptions.map(exception => `${exception.kind}:${exception.subscriptionId ?? exception.invoiceId}`)
    expect(kinds).toContain(`status_mismatch:${subscription.id}`)
    expect(kinds).toContain(`status_mismatch:${invoice.id}`)
    expect(drifted.exceptions.some(exception => exception.kind === "amount_mismatch" && exception.invoiceId === invoice.id)).toBe(true)
    await expectPaymentsErrorAsync(
      () => kernel.reconciliation.resolveException("missing", ctx),
      PAYMENTS_ERRORS.RECONCILIATION_NOT_FOUND.code,
    )

    // A second drift scan deduplicates open status mismatches for the subscription.
    const second = await kernel.reconciliation.detectDrift(ctx)
    const subscriptionStatusExceptions = second.exceptions.filter(exception =>
      exception.kind === "status_mismatch" && exception.subscriptionId === subscription.id)
    expect(subscriptionStatusExceptions).toHaveLength(1)
  })

  it("is fail-closed when the webhook secret is missing", async () => {
    const {kernel, provider} = setupKernel()
    const ctx = context()
    await seedPlan(kernel, ctx, {key: "pro", amount: 1000})
    const session = await kernel.checkout.createSession({
      planKey: "pro", customer: {email: "secret@example.test"}, idempotencyKey: "secret-1",
    }, ctx)
    const hook = provider.completeSession(session.providerSessionId, "succeeded")
    const previous = process.env.PAYMENTS_WEBHOOK_SECRET
    delete process.env.PAYMENTS_WEBHOOK_SECRET
    try {
      await expectPaymentsErrorAsync(
        () => kernel.reconciliation.handleWebhook({payload: hook.payload, signature: hook.signature}, ctx),
        PAYMENTS_ERRORS.SECRET_MISSING.code,
      )
    } finally {
      process.env.PAYMENTS_WEBHOOK_SECRET = previous
    }
    expect(await kernel.adapter.subscriptions.count()).toBe(0)
  })
})
