import "reflect-metadata"
import {describe, expect, it} from "bun:test"
import {PAYMENTS_ERRORS} from "../source/errors.ts"
import {CANONICAL_ENTITIES} from "../source/persistence/model.ts"
import {assertNoCardData, containsCardData, isCardKey, redactSensitive} from "../source/providers/security.ts"
import {planPaymentsJobs} from "../source/jobs.ts"
import {context, expectPaymentsErrorAsync, seedPlan, setupKernel, TAX_RULES} from "./helpers.ts"

describe("multi-tenant isolation", () => {
  it("requires a tenant in multi-tenant mode and never leaks foreign resources", async () => {
    const {kernel, provider} = setupKernel({config: {multiTenant: true, taxes: {rules: TAX_RULES}}})
    const anon = context({tenantId: null})
    await expectPaymentsErrorAsync(() => kernel.plans.listPlans(anon), PAYMENTS_ERRORS.TENANT_FORBIDDEN.code)
    await expectPaymentsErrorAsync(
      () => kernel.checkout.createSession({planKey: "pro", customer: {email: "x@example.test"}, idempotencyKey: "x"}, anon),
      PAYMENTS_ERRORS.TENANT_FORBIDDEN.code,
    )
    await expectPaymentsErrorAsync(() => kernel.invoices.list(anon), PAYMENTS_ERRORS.TENANT_FORBIDDEN.code)
    await expectPaymentsErrorAsync(() => kernel.audit.list(anon), PAYMENTS_ERRORS.TENANT_FORBIDDEN.code)

    const ctxA = context({tenantId: "tenant-a", actorId: "a1"})
    const ctxB = context({tenantId: "tenant-b", actorId: "b1"})
    await seedPlan(kernel, ctxA, {
      key: "pro", amount: 1000, entitlements: [{feature: "pro_features", kind: "boolean"}],
    })
    const sessionA = await kernel.checkout.createSession({
      planKey: "pro", customer: {email: "a@example.test"}, idempotencyKey: "a-checkout",
    }, ctxA)
    const hookA = provider.completeSession(sessionA.providerSessionId, "succeeded")
    const processed = await kernel.reconciliation.handleWebhook({payload: hookA.payload, signature: hookA.signature}, ctxA)
    expect(processed.status).toBe("processed")
    const subscriptionA = await kernel.subscriptions.get(processed.result!.subscriptionId as string, ctxA)
    const customerIdA = subscriptionA.customerId
    expect((await kernel.entitlements.check({feature: "pro_features"}, ctxA)).allowed).toBe(true)
    const invoiceA = await kernel.invoices.create({
      customerId: customerIdA,
      subscriptionId: subscriptionA.id,
      lineItems: [{description: "Tenant A", quantity: 1, unitAmount: 1000}],
      jurisdiction: "FR",
    }, ctxA)

    // Tenant B sees nothing from tenant A, with the same not-found refusal as a missing id.
    await expectPaymentsErrorAsync(() => kernel.subscriptions.get(subscriptionA.id, ctxB), PAYMENTS_ERRORS.SUBSCRIPTION_NOT_FOUND.code)
    await expectPaymentsErrorAsync(() => kernel.subscriptions.get("missing", ctxB), PAYMENTS_ERRORS.SUBSCRIPTION_NOT_FOUND.code)
    await expectPaymentsErrorAsync(() => kernel.invoices.get(invoiceA.id, ctxB), PAYMENTS_ERRORS.INVOICE_NOT_FOUND.code)
    await expectPaymentsErrorAsync(() => kernel.invoices.get("missing", ctxB), PAYMENTS_ERRORS.INVOICE_NOT_FOUND.code)
    await expectPaymentsErrorAsync(() => kernel.checkout.getSession(sessionA.id, ctxB), PAYMENTS_ERRORS.CHECKOUT_NOT_FOUND.code)
    await expectPaymentsErrorAsync(() => kernel.checkout.getSession("missing", ctxB), PAYMENTS_ERRORS.CHECKOUT_NOT_FOUND.code)
    expect(await kernel.subscriptions.list(ctxB)).toEqual([])
    expect(await kernel.invoices.list(ctxB)).toEqual([])
    expect(await kernel.plans.listPlans(ctxB)).toEqual([])
    await expectPaymentsErrorAsync(() => kernel.plans.getPlan("pro", {}, ctxB), PAYMENTS_ERRORS.PLAN_NOT_FOUND.code)
    expect(await kernel.plans.listPrices(ctxB, {})).toEqual([])
    expect(await kernel.entitlements.list(ctxB)).toEqual([])
    const checkB = await kernel.entitlements.check({feature: "pro_features"}, ctxB)
    expect(checkB.allowed).toBe(false)
    expect(checkB.reason).toBe("not_entitled")

    // Tenant B can run its own isolated journey.
    await seedPlan(kernel, ctxB, {
      key: "pro", amount: 3000, entitlements: [{feature: "pro_features", kind: "boolean"}],
    })
    await expectPaymentsErrorAsync(
      () => kernel.checkout.createSession({planKey: "pro", customerId: customerIdA, idempotencyKey: "b-hijack"}, ctxB),
      PAYMENTS_ERRORS.CUSTOMER_NOT_FOUND.code,
    )
    const subscriptionB = await kernel.subscriptions.create({
      planKey: "pro", customer: {email: "b@example.test"},
    }, ctxB)
    expect(subscriptionB.tenantId).toBe("tenant-b")
    expect(subscriptionB.amount).toBe(3000)
    expect((await kernel.subscriptions.list(ctxA, {})).map(subscription => subscription.id)).toEqual([subscriptionA.id])
    expect((await kernel.subscriptions.list(ctxB, {})).map(subscription => subscription.id)).toEqual([subscriptionB.id])
    // Tenant B cannot pay or mutate tenant A's invoice.
    await expectPaymentsErrorAsync(() => kernel.invoices.payInvoice(invoiceA.id, ctxB), PAYMENTS_ERRORS.INVOICE_NOT_FOUND.code)
    expect((await kernel.invoices.list(ctxA)).map(invoice => invoice.id)).toEqual([invoiceA.id])
  })

  it("enforces per-tenant quotas independently", async () => {
    const {kernel} = setupKernel({
      config: {
        multiTenant: true,
        taxes: {rules: TAX_RULES},
        quotas: {maxActiveSubscriptionsPerTenant: 1},
      },
    })
    const ctxA = context({tenantId: "tenant-a"})
    const ctxB = context({tenantId: "tenant-b"})
    await seedPlan(kernel, ctxA, {key: "pro", amount: 1000})
    await seedPlan(kernel, ctxB, {key: "pro", amount: 1000})
    await kernel.subscriptions.create({planKey: "pro", customer: {email: "a1@example.test"}}, ctxA)
    const quota = await expectPaymentsErrorAsync(
      () => kernel.subscriptions.create({planKey: "pro", customer: {email: "a2@example.test"}}, ctxA),
      PAYMENTS_ERRORS.QUOTA_EXCEEDED.code,
    )
    expect(quota.details?.scope).toBe("tenant")
    expect(quota.details?.tenantId).toBe("tenant-a")
    const other = await kernel.subscriptions.create({planKey: "pro", customer: {email: "b1@example.test"}}, ctxB)
    expect(other.tenantId).toBe("tenant-b")
  })
})

describe("capability gating, PCI and data minimization", () => {
  it("refuses disabled capabilities without writing any records and keeps existing data intact", async () => {
    const {kernel, adapter} = setupKernel()
    const ctx = context()
    await seedPlan(kernel, ctx, {key: "pro", amount: 1000})
    await kernel.subscriptions.create({planKey: "pro", customer: {email: "keep@example.test"}}, ctx)
    expect(await adapter.subscriptions.count()).toBe(1)

    const limited = setupKernel({
      adapter,
      config: {capabilities: ["foundation", "plans", "checkout"]},
    }).kernel
    await expectPaymentsErrorAsync(() => limited.subscriptions.list(ctx), PAYMENTS_ERRORS.CAPABILITY_DISABLED.code)
    await expectPaymentsErrorAsync(() => limited.entitlements.check({feature: "x"}, ctx), PAYMENTS_ERRORS.CAPABILITY_DISABLED.code)
    await expectPaymentsErrorAsync(() => limited.invoices.list(ctx), PAYMENTS_ERRORS.CAPABILITY_DISABLED.code)
    await expectPaymentsErrorAsync(() => limited.taxes.quote({amount: 100, jurisdiction: "FR"}, ctx), PAYMENTS_ERRORS.CAPABILITY_DISABLED.code)
    await expectPaymentsErrorAsync(() => limited.dunning.processDue(ctx), PAYMENTS_ERRORS.CAPABILITY_DISABLED.code)
    expect(await adapter.subscriptions.count()).toBe(1)
    // Plans and checkout remain mounted.
    const session = await limited.checkout.createSession({
      planKey: "pro", customer: {email: "limited@example.test"}, idempotencyKey: "limited-1",
    }, ctx)
    expect(session.status).toBe("pending")
    const jobs = planPaymentsJobs(limited.config)
    expect(jobs.jobs.map(job => job.name)).toEqual(["payments.webhook.process", "payments.cleanup"])
    expect(jobs.outbox).toBe(true)

    const foundationOnly = setupKernel({config: {capabilities: ["foundation"]}}).kernel
    await expectPaymentsErrorAsync(
      () => foundationOnly.plans.createPlan({key: "x", name: "X"}, ctx),
      PAYMENTS_ERRORS.CAPABILITY_DISABLED.code,
    )
    await expectPaymentsErrorAsync(
      () => foundationOnly.checkout.createSession({planKey: "x", customer: {email: "x@example.test"}, idempotencyKey: "f"}, ctx),
      PAYMENTS_ERRORS.CAPABILITY_DISABLED.code,
    )
    expect(await foundationOnly.adapter.plans.count()).toBe(0)
    expect(await foundationOnly.adapter.checkoutSessions.count()).toBe(0)
  })

  it("rejects and redacts card data everywhere and never defines card columns", async () => {
    expect(isCardKey("cardNumber")).toBe(true)
    expect(isCardKey("CVV")).toBe(true)
    expect(isCardKey("pan")).toBe(true)
    expect(isCardKey("email")).toBe(false)
    expect(containsCardData({payment: {card_number: "4242424242424242"}})).toBe(true)
    expect(containsCardData({email: "a@example.test"})).toBe(false)
    expect(() => assertNoCardData({cvv: "123"})).toThrow(expect.objectContaining({code: PAYMENTS_ERRORS.CARD_DATA_FORBIDDEN.code}))
    try {
      assertNoCardData({customer: {email: "x", card: {number: "4242424242424242", cvv: "123"}}})
    } catch (error: any) {
      expect(error.details?.field).toContain("card")
      expect(JSON.stringify(error.toJSON())).not.toContain("4242424242424242")
      expect(JSON.stringify(error.toJSON())).not.toContain("123")
    }
    expect(redactSensitive({pan: "4242424242424242", secret: "s", ok: true})).toEqual({pan: "[redacted]", secret: "[redacted]", ok: true})

    const {kernel, adapter} = setupKernel()
    const ctx = context()
    await seedPlan(kernel, ctx, {key: "pro", amount: 1000})
    await expectPaymentsErrorAsync(
      () => kernel.subscriptions.create({
        planKey: "pro",
        customer: {email: "pci@example.test", cvv: "123"} as any,
      }, ctx),
      PAYMENTS_ERRORS.CARD_DATA_FORBIDDEN.code,
    )
    const subscription = await kernel.subscriptions.create({
      planKey: "pro", customer: {email: "safe@example.test"},
    }, ctx)
    await expectPaymentsErrorAsync(
      () => kernel.invoices.create({
        customerId: subscription.customerId,
        lineItems: [{description: "x", quantity: 1, unitAmount: 100}],
        metadata: {cardNumber: "4242424242424242"},
      }, ctx),
      PAYMENTS_ERRORS.CARD_DATA_FORBIDDEN.code,
    )
    await expectPaymentsErrorAsync(
      () => kernel.entitlements.grant({feature: "x", customerId: subscription.customerId, cvv: "999"} as any, ctx),
      PAYMENTS_ERRORS.CARD_DATA_FORBIDDEN.code,
    )
    expect(await adapter.customers.count()).toBe(1)
    expect(await adapter.invoices.count()).toBe(0)
    const serialized = JSON.stringify(await adapter.customers.findMany({}))
    expect(serialized).not.toContain("cardNumber")
    expect(serialized).not.toContain("4242424242424242")
    expect(serialized).not.toContain("cvv")

    for (const entity of CANONICAL_ENTITIES) {
      for (const field of entity.fields) {
        expect(isCardKey(field.name)).toBe(false)
      }
    }
  })
})
