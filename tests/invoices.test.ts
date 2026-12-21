import "reflect-metadata"
import {describe, expect, it} from "bun:test"
import {PAYMENTS_ERRORS} from "../source/errors.ts"
import {invoicePdfBytes, invoicePdfText} from "../source/services/invoices.ts"
import {context, expectPaymentsErrorAsync, seedPlan, setupKernel} from "./helpers.ts"

describe("taxes", () => {
  it("calculates configured jurisdiction rules and never invents rates", async () => {
    const {kernel} = setupKernel()
    const ctx = context()
    const fr = await kernel.taxes.quote({amount: 10000, jurisdiction: "fr"}, ctx)
    expect(fr.rate).toBe(0.2)
    expect(fr.ruleName).toBe("TVA")
    expect(fr.taxAmount).toBe(2000)
    expect(fr.subtotal).toBe(10000)
    expect(fr.total).toBe(12000)
    expect(fr.breakdown[0]).toMatchObject({jurisdiction: "FR", rate: 0.2, taxAmount: 2000, inclusive: false})

    const unknown = await expectPaymentsErrorAsync(
      () => kernel.taxes.quote({amount: 10000, jurisdiction: "ZZ"}, ctx),
      PAYMENTS_ERRORS.TAX_JURISDICTION_UNKNOWN.code,
    )
    expect(unknown.details?.jurisdiction).toBe("ZZ")
    expect(kernel.taxes.listRules().map(rule => rule.jurisdiction)).toEqual(["FR", "US-CA", "DE"])

    const inclusiveKernel = setupKernel({
      config: {taxes: {rules: [{jurisdiction: "GB", name: "VAT", rate: 0.2, inclusive: true}]}},
    })
    const inclusive = await inclusiveKernel.kernel.taxes.quote({amount: 12000, jurisdiction: "GB"}, ctx)
    expect(inclusive.inclusive).toBe(true)
    expect(inclusive.total).toBe(12000)
    expect(inclusive.taxAmount).toBe(2000)
    expect(inclusive.subtotal).toBe(10000)
  })

  it("delegates to an injected tax provider and treats unknown provider answers explicitly", async () => {
    const {kernel} = setupKernel()
    const ctx = context()
    kernel.taxes.setProvider({
      name: "external-tax",
      quote(input) {
        if (input.jurisdiction === "BR") return {rate: 0.1, name: "ICMS", inclusive: false}
        if (input.jurisdiction === "XX") return null
        if (input.jurisdiction === "BOOM") throw new Error("provider down")
        return {rate: 2, name: "invalid"}
      },
    })
    const br = await kernel.taxes.quote({amount: 1000, jurisdiction: "BR"}, ctx)
    expect(br.rate).toBe(0.1)
    expect(br.taxAmount).toBe(100)
    expect(br.total).toBe(1100)
    await expectPaymentsErrorAsync(
      () => kernel.taxes.quote({amount: 1000, jurisdiction: "XX"}, ctx),
      PAYMENTS_ERRORS.TAX_JURISDICTION_UNKNOWN.code,
    )
    await expectPaymentsErrorAsync(
      () => kernel.taxes.quote({amount: 1000, jurisdiction: "BOOM"}, ctx),
      PAYMENTS_ERRORS.TAX_PROVIDER_ERROR.code,
    )
    await expectPaymentsErrorAsync(
      () => kernel.taxes.quote({amount: 1000, jurisdiction: "CA"}, ctx),
      PAYMENTS_ERRORS.TAX_PROVIDER_ERROR.code,
    )
  })

  it("validates request and stored exemptions", async () => {
    const {kernel} = setupKernel()
    const ctx = context()
    const reverse = await kernel.taxes.quote({
      amount: 5000, jurisdiction: "FR", exemption: {reason: "reverse_charge"},
    }, ctx)
    expect(reverse.exempt).toBe(true)
    expect(reverse.taxAmount).toBe(0)
    expect(reverse.total).toBe(5000)
    expect(reverse.exemptionReason).toBe("reverse_charge")

    const certificate = await kernel.taxes.quote({
      amount: 5000, jurisdiction: "FR", exemption: {reason: "certificate", certificateId: "CERT-42"},
    }, ctx)
    expect(certificate.exempt).toBe(true)
    await expectPaymentsErrorAsync(
      () => kernel.taxes.quote({
        amount: 5000, jurisdiction: "FR", exemption: {reason: "certificate"},
      }, ctx),
      PAYMENTS_ERRORS.TAX_EXEMPTION_INVALID.code,
    )
    await expectPaymentsErrorAsync(
      () => kernel.taxes.quote({
        amount: 5000, jurisdiction: "FR", exemption: {reason: "certificate", certificateId: "CERT-42", validUntil: "2020-01-01T00:00:00.000Z"},
      }, ctx),
      PAYMENTS_ERRORS.TAX_EXEMPTION_INVALID.code,
    )
    await expectPaymentsErrorAsync(
      () => kernel.taxes.quote({
        amount: 5000, jurisdiction: "FR", exemption: {reason: "nope" as any},
      }, ctx),
      PAYMENTS_ERRORS.TAX_EXEMPTION_INVALID.code,
    )

    await seedPlan(kernel, ctx, {key: "taxplan", amount: 1000})
    const subscription = await kernel.subscriptions.create({
      planKey: "taxplan", customer: {email: "tax@example.test", jurisdiction: "FR"},
    }, ctx)
    await kernel.taxes.setExemption({
      customerId: subscription.customerId,
      jurisdiction: "FR",
      reason: "exempt_organization",
      validUntil: "2030-01-01T00:00:00.000Z",
    }, ctx)
    const stored = await kernel.taxes.quote({
      amount: 5000, jurisdiction: "FR", customerId: subscription.customerId,
    }, ctx)
    expect(stored.exempt).toBe(true)
    expect(stored.exemptionReason).toBe("exempt_organization")
    const exemptions = await kernel.taxes.listExemptions(ctx, {customerId: subscription.customerId})
    expect(exemptions).toHaveLength(1)
  })
})

describe("invoices, payments and refunds", () => {
  it("generates a subscription invoice with taxes, idempotently, and renders deterministic PDF", async () => {
    const {kernel, adapter, clock} = setupKernel()
    const ctx = context()
    await seedPlan(kernel, ctx, {key: "pro", amount: 2000})
    const subscription = await kernel.subscriptions.create({
      planKey: "pro", customer: {email: "invoice@example.test", jurisdiction: "FR"},
    }, ctx)
    clock.advance(31 * 86_400)
    const invoice = await kernel.invoices.generateForSubscription(subscription, ctx)
    expect(invoice.number).toBe("INV-000001")
    expect(invoice.status).toBe("open")
    expect(invoice.subscriptionId).toBe(subscription.id)
    expect(invoice.subtotal).toBe(2000)
    expect(invoice.taxAmount).toBe(400)
    expect(invoice.total).toBe(2400)
    expect(invoice.amountDue).toBe(2400)
    expect(invoice.taxes[0]).toMatchObject({jurisdiction: "FR", rate: 0.2, taxAmount: 400})
    expect(invoice.lineItems).toHaveLength(1)
    expect(invoice.providerInvoiceId).toBeTruthy()
    expect(invoice.dueAt).toBe(new Date(clock.value + 30 * 86_400_000).toISOString())

    const replay = await kernel.invoices.generateForSubscription(subscription, ctx)
    expect(replay.id).toBe(invoice.id)
    expect(await adapter.invoices.count()).toBe(1)

    const text = invoicePdfText(invoice)
    expect(text).toContain("FACTURE")
    expect(text).toContain(invoice.number)
    expect(text).toContain("TVA")
    expect(text).toContain("24.00 EUR")
    expect(new TextDecoder().decode(invoicePdfBytes(invoice))).toBe(text)
    const pdf = await kernel.invoices.pdf(invoice.id, ctx)
    expect(pdf.text).toBe(text)
    expect(pdf.bytes.length).toBeGreaterThan(20)
    expect(kernel.events.published().some(event => event.name === "payments.invoice.issued")).toBe(true)

    const listed = await kernel.invoices.list(ctx, {subscriptionId: subscription.id})
    expect(listed).toHaveLength(1)
    const overdue = await kernel.invoices.list(ctx, {overdue: true})
    expect(overdue).toHaveLength(0)
  })

  it("applies discounts, blocks unknown jurisdictions and supports credit notes and void", async () => {
    const {kernel, adapter} = setupKernel()
    const ctx = context()
    await seedPlan(kernel, ctx, {key: "pro", amount: 1000})
    const subscription = await kernel.subscriptions.create({
      planKey: "pro", customer: {email: "discount@example.test"},
    }, ctx)
    const customerId = subscription.customerId
    const invoice = await kernel.invoices.create({
      customerId,
      subscriptionId: subscription.id,
      lineItems: [{description: "Seat", quantity: 2, unitAmount: 5000}],
      discounts: [{code: "LAUNCH", percent: 10}],
      jurisdiction: "FR",
      idempotencyKey: "inv-idem-1",
    }, ctx)
    expect(invoice.subtotal).toBe(10000)
    expect(invoice.discountAmount).toBe(1000)
    expect(invoice.taxAmount).toBe(1800)
    expect(invoice.total).toBe(10800)
    expect(invoice.discounts[0]).toMatchObject({code: "LAUNCH", amount: 1000})
    const replay = await kernel.invoices.create({
      customerId,
      subscriptionId: subscription.id,
      lineItems: [{description: "Seat", quantity: 2, unitAmount: 5000}],
      discounts: [{code: "LAUNCH", percent: 10}],
      jurisdiction: "FR",
      idempotencyKey: "inv-idem-1",
    }, ctx)
    expect(replay.id).toBe(invoice.id)
    await expectPaymentsErrorAsync(
      () => kernel.invoices.create({
        customerId,
        lineItems: [{description: "Other", quantity: 1, unitAmount: 100}],
        jurisdiction: "FR",
        idempotencyKey: "inv-idem-1",
      }, ctx),
      PAYMENTS_ERRORS.IDEMPOTENCY_CONFLICT.code,
    )

    const before = await adapter.invoices.count()
    await expectPaymentsErrorAsync(
      () => kernel.invoices.create({
        customerId,
        lineItems: [{description: "Widget", quantity: 1, unitAmount: 1000}],
        jurisdiction: "ZZ",
      }, ctx),
      PAYMENTS_ERRORS.TAX_JURISDICTION_UNKNOWN.code,
    )
    expect(await adapter.invoices.count()).toBe(before)
    await expectPaymentsErrorAsync(
      () => kernel.invoices.create({customerId, lineItems: [], jurisdiction: "FR"}, ctx),
      PAYMENTS_ERRORS.INVOICE_INVALID.code,
    )

    const credited = await kernel.invoices.creditInvoice(invoice.id, {amount: 2000, reason: "gesture"}, ctx)
    expect(credited.creditNote.amount).toBe(2000)
    expect(credited.invoice.creditNotes).toHaveLength(1)
    expect(credited.invoice.pdf).toContain("Avoir")
    await expectPaymentsErrorAsync(
      () => kernel.invoices.creditInvoice(invoice.id, {amount: 20000, reason: "too much"}, ctx),
      PAYMENTS_ERRORS.CREDIT_NOTE_EXCEEDED.code,
    )

    const disputed = await kernel.invoices.markDisputed(invoice.id, "customer contest", ctx)
    expect(disputed.disputed).toBe(true)
    expect(disputed.disputeReason).toBe("customer contest")
    expect(disputed.pdf).toContain("Contestée")

    const voided = await kernel.invoices.voidInvoice(invoice.id, "duplicate", ctx)
    expect(voided.status).toBe("void")
    expect(voided.amountDue).toBe(0)
    expect(voided.voidedAt).toBeTruthy()
    const again = await kernel.invoices.voidInvoice(invoice.id, "duplicate", ctx)
    expect(again.status).toBe("void")
  })

  it("pays invoices via the provider, records failures, triggers dunning and recovers", async () => {
    const {kernel, adapter, provider} = setupKernel()
    const ctx = context()
    await seedPlan(kernel, ctx, {key: "pro", amount: 2000})
    const subscription = await kernel.subscriptions.create({
      planKey: "pro", customer: {email: "pay@example.test"},
    }, ctx)
    const invoice = await kernel.invoices.create({
      customerId: subscription.customerId,
      subscriptionId: subscription.id,
      lineItems: [{description: "Monthly", quantity: 1, unitAmount: 2000}],
    }, ctx)
    const paid = await kernel.invoices.payInvoice(invoice.id, ctx)
    expect(paid.invoice.status).toBe("paid")
    expect(paid.invoice.amountPaid).toBe(2000)
    expect(paid.invoice.amountDue).toBe(0)
    expect(paid.payment?.status).toBe("succeeded")
    expect(kernel.events.published().some(event => event.name === "payments.invoice.paid")).toBe(true)
    expect(kernel.events.published().some(event => event.name === "payments.payment.succeeded")).toBe(true)
    await expectPaymentsErrorAsync(
      () => kernel.invoices.payInvoice(invoice.id, ctx),
      PAYMENTS_ERRORS.INVOICE_NOT_PAYABLE.code,
    )

    const failing = await kernel.invoices.create({
      customerId: subscription.customerId,
      subscriptionId: subscription.id,
      lineItems: [{description: "Second", quantity: 1, unitAmount: 2000}],
    }, ctx)
    provider.setFailureMode(true, "card_declined")
    const failure = await expectPaymentsErrorAsync(
      () => kernel.invoices.payInvoice(failing.id, ctx),
      PAYMENTS_ERRORS.PROVIDER_PAYMENT_FAILED.code,
    )
    expect(failure.details?.reason).toBe("card_declined")
    const failedPayments = await kernel.invoices.listPayments(ctx, {invoiceId: failing.id, status: "failed"})
    expect(failedPayments).toHaveLength(1)
    const pastDue = await kernel.subscriptions.get(subscription.id, ctx)
    expect(pastDue.status).toBe("past_due")
    const attempts = await kernel.dunning.list(ctx, {subscriptionId: subscription.id, status: "scheduled"})
    expect(attempts).toHaveLength(kernel.config.dunning.maxAttempts)
    expect(kernel.events.published().some(event => event.name === "payments.payment.failed")).toBe(true)

    provider.setFailureMode(false)
    const recovered = await kernel.invoices.payInvoice(failing.id, ctx)
    expect(recovered.invoice.status).toBe("paid")
    const active = await kernel.subscriptions.get(subscription.id, ctx)
    expect(active.status).toBe("active")
    expect(await kernel.dunning.list(ctx, {subscriptionId: subscription.id, status: "scheduled"})).toHaveLength(0)
    expect(await kernel.dunning.list(ctx, {subscriptionId: subscription.id, status: "canceled"})).toHaveLength(4)
    expect(await adapter.invoices.count()).toBe(2)
  })

  it("creates refunds with credit notes and adjusts entitlements on full refund", async () => {
    const {kernel, adapter} = setupKernel()
    const ctx = context()
    await seedPlan(kernel, ctx, {
      key: "pro", amount: 2000, entitlements: [{feature: "pro_features", kind: "boolean"}],
    })
    const subscription = await kernel.subscriptions.create({
      planKey: "pro", customer: {email: "refund@example.test"},
    }, ctx)
    const invoice = await kernel.invoices.create({
      customerId: subscription.customerId,
      subscriptionId: subscription.id,
      lineItems: [{description: "Annual prepay", quantity: 1, unitAmount: 2000}],
    }, ctx)
    const paid = await kernel.invoices.payInvoice(invoice.id, ctx)
    const paymentId = paid.payment!.id

    const partial = await kernel.invoices.createRefund({paymentId, amount: 500, reason: "goodwill"}, ctx)
    expect(partial.status).toBe("succeeded")
    expect(partial.amount).toBe(500)
    expect(partial.creditNoteId).toBeTruthy()
    const afterPartial = await kernel.invoices.get(invoice.id, ctx)
    expect(afterPartial.creditNotes).toHaveLength(1)
    expect(afterPartial.creditNotes[0].amount).toBe(500)
    expect((await kernel.invoices.listPayments(ctx, {invoiceId: invoice.id}))[0].status).toBe("partially_refunded")
    expect((await kernel.entitlements.check({feature: "pro_features"}, ctx)).allowed).toBe(true)

    await expectPaymentsErrorAsync(
      () => kernel.invoices.createRefund({paymentId, amount: 5000, reason: "too much"}, ctx),
      PAYMENTS_ERRORS.REFUND_EXCEEDED.code,
    )
    const rest = await kernel.invoices.createRefund({paymentId, amount: 1500, reason: "remaining"}, ctx)
    expect(rest.status).toBe("succeeded")
    const finalInvoice = await kernel.invoices.get(invoice.id, ctx)
    expect(finalInvoice.creditNotes).toHaveLength(2)
    expect((await kernel.invoices.listPayments(ctx, {invoiceId: invoice.id}))[0].status).toBe("refunded")
    expect((await kernel.entitlements.check({feature: "pro_features"}, ctx)).allowed).toBe(false)
    expect(await kernel.entitlements.list(ctx, {status: "active"})).toHaveLength(0)
    expect(kernel.events.published().some(event => event.name === "payments.refund.created")).toBe(true)
    expect(kernel.events.published().some(event => event.name === "payments.credit-note.created")).toBe(true)
    expect(await adapter.refunds.count()).toBe(2)
    const refunds = await kernel.invoices.listRefunds(ctx, {paymentId})
    expect(refunds).toHaveLength(2)
  })

  it("exports accounting data as JSON and CSV", async () => {
    const {kernel} = setupKernel()
    const ctx = context()
    await seedPlan(kernel, ctx, {key: "pro", amount: 1000})
    const subscription = await kernel.subscriptions.create({
      planKey: "pro", customer: {email: "export@example.test", jurisdiction: "FR"},
    }, ctx)
    const first = await kernel.invoices.create({
      customerId: subscription.customerId,
      lineItems: [{description: "Service", quantity: 1, unitAmount: 1000}],
      jurisdiction: "FR",
    }, ctx)
    const second = await kernel.invoices.create({
      customerId: subscription.customerId,
      lineItems: [{description: "Add-on", quantity: 1, unitAmount: 2500}],
      jurisdiction: "FR",
    }, ctx)
    await kernel.invoices.payInvoice(first.id, ctx)

    const json = await kernel.invoices.exportAccounting("json", {}, ctx)
    expect(json.format).toBe("json")
    expect(json.count).toBe(2)
    const parsed = JSON.parse(json.content)
    expect(parsed.invoices).toHaveLength(2)
    expect(parsed.invoices.map((row: any) => row.invoiceNumber)).toContain(first.number)
    expect(parsed.invoices.find((row: any) => row.invoiceId === first.id).status).toBe("paid")
    expect(parsed.invoices.find((row: any) => row.invoiceId === second.id).taxAmount).toBe(500)

    const csv = await kernel.invoices.exportAccounting("csv", {status: "paid"}, ctx)
    expect(csv.format).toBe("csv")
    expect(csv.count).toBe(1)
    expect(csv.contentType).toBe("text/csv")
    expect(csv.content.split("\n")[0]).toContain("invoiceNumber,taxAmount,total")
    expect(csv.content).toContain(first.number)
    expect(csv.content).not.toContain(second.number)

    const filtered = await kernel.invoices.exportAccounting("json", {status: "open"}, ctx)
    expect(filtered.count).toBe(1)
    expect(JSON.parse(filtered.content).invoices[0].invoiceId).toBe(second.id)
  })
})
