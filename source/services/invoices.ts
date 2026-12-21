import {randomUUID} from "node:crypto"
import {PAYMENTS_ERRORS, PaymentsError, isPaymentsError} from "../errors.ts"
import * as eventsModule from "../events.ts"
import {assertNoCardData} from "../providers/security.ts"
import type {
  CreditNote,
  Invoice,
  InvoiceDiscount,
  InvoiceLine,
  Payment,
  PaymentsOperationContext,
  Refund,
  Subscription,
  TaxBreakdown,
} from "../types.ts"
import type {PaymentsKernel} from "../kernel.ts"
import {
  ensureIdempotencyKey,
  requestHash,
  requireNonNegativeInt,
  requirePositiveInt,
  requireString,
} from "./helpers.ts"
import type {ProrationResult} from "./subscriptions.ts"

export interface InvoiceLineInput {
  description: string
  quantity?: number
  unitAmount: number
  feature?: string
  planKey?: string
}

export interface InvoiceDiscountInput {
  code?: string
  description?: string
  amount?: number
  percent?: number
}

export interface InvoiceCreateInput {
  customerId: string
  subscriptionId?: string
  currency?: string
  lineItems: InvoiceLineInput[]
  discounts?: InvoiceDiscountInput[]
  jurisdiction?: string | null
  dueDays?: number
  status?: "draft" | "open"
  idempotencyKey?: string
  periodStart?: string | null
  periodEnd?: string | null
  metadata?: Record<string, unknown>
}

export interface RefundCreateInput {
  paymentId: string
  amount?: number
  reason: string
  metadata?: Record<string, unknown>
}

export interface AccountingExportResult {
  format: "json" | "csv"
  count: number
  contentType: string
  content: string
}

export interface InvoicePaymentResult {
  invoice: Invoice
  payment: Payment | null
}

function sameTenant(recordTenant: string | null | undefined, tenant: string | null): boolean {
  return (recordTenant ?? null) === tenant
}

export function formatMinor(amount: number, currency: string): string {
  const sign = amount < 0 ? "-" : ""
  const absolute = Math.abs(amount)
  return `${sign}${Math.floor(absolute / 100)}.${String(absolute % 100).padStart(2, "0")} ${currency}`
}

/** Deterministic PDF-like text representation (no external PDF library). */
export function invoicePdfText(invoice: Invoice): string {
  const lines: string[] = [
    "@raiton/payments — FACTURE",
    `Numéro: ${invoice.number}`,
    `Identifiant: ${invoice.id || "-"}`,
    `Statut: ${invoice.status}`,
    `Client: ${invoice.customerId}`,
    `Devise: ${invoice.currency}`,
    `Émise le: ${invoice.issuedAt ?? "-"}`,
    `Échéance: ${invoice.dueAt ?? "-"}`,
    ...(invoice.periodStart || invoice.periodEnd
      ? [`Période: ${invoice.periodStart ?? "-"} → ${invoice.periodEnd ?? "-"}`]
      : []),
    "Lignes:",
  ]
  for (const line of invoice.lineItems) {
    lines.push(`  - ${line.description} | ${line.quantity} x ${formatMinor(line.unitAmount, invoice.currency)} = ${formatMinor(line.amount, invoice.currency)}`)
  }
  lines.push(`Sous-total: ${formatMinor(invoice.subtotal, invoice.currency)}`)
  lines.push(`Remise: ${formatMinor(invoice.discountAmount, invoice.currency)}`)
  for (const tax of invoice.taxes) {
    lines.push(`Taxe ${tax.name} (${(tax.rate * 100).toFixed(2)}%, ${tax.jurisdiction}): ${formatMinor(tax.taxAmount, invoice.currency)}`)
  }
  lines.push(`Total: ${formatMinor(invoice.total, invoice.currency)}`)
  lines.push(`Payé: ${formatMinor(invoice.amountPaid, invoice.currency)}`)
  lines.push(`Dû: ${formatMinor(invoice.amountDue, invoice.currency)}`)
  for (const note of invoice.creditNotes) {
    lines.push(`Avoir ${note.id}: ${formatMinor(note.amount, invoice.currency)} (${note.reason})`)
  }
  if (invoice.disputed) lines.push(`Contestée: ${invoice.disputeReason ?? "oui"}`)
  return `${lines.join("\n")}\n`
}

export function invoicePdfBytes(invoice: Invoice): Uint8Array {
  return new TextEncoder().encode(invoicePdfText(invoice))
}

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return ""
  const text = String(value)
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/** Invoices, credit notes, refunds, deterministic PDF and accounting export. */
export class InvoicesService {
  constructor(private readonly kernel: PaymentsKernel) {}

  private normalizeLines(input: InvoiceLineInput[]): InvoiceLine[] {
    if (!Array.isArray(input) || input.length === 0) {
      throw new PaymentsError(PAYMENTS_ERRORS.INVOICE_INVALID, {
        field: "lineItems",
        hint: "Une facture exige au moins une ligne.",
      })
    }
    return input.map(entry => {
      const description = requireString(entry?.description, "lineItems.description", PAYMENTS_ERRORS.INVOICE_INVALID)
      const quantity = entry.quantity === undefined
        ? 1
        : requirePositiveInt(entry.quantity, "lineItems.quantity", PAYMENTS_ERRORS.INVOICE_INVALID)
      const unitAmount = requireNonNegativeInt(entry.unitAmount, "lineItems.unitAmount", PAYMENTS_ERRORS.INVOICE_INVALID)
      return {
        description,
        quantity,
        unitAmount,
        amount: quantity * unitAmount,
        ...(entry.feature ? {feature: entry.feature} : {}),
        ...(entry.planKey ? {planKey: entry.planKey} : {}),
      }
    })
  }

  private normalizeDiscounts(input: InvoiceDiscountInput[] | undefined, subtotal: number): InvoiceDiscount[] {
    if (!input || !input.length) return []
    return input.map(entry => {
      const description = entry.description?.trim() || entry.code?.trim() || "Remise"
      if (entry.percent !== undefined && entry.amount !== undefined) {
        throw new PaymentsError(PAYMENTS_ERRORS.INVOICE_INVALID, {
          field: "discounts", hint: "Une remise déclare soit un pourcentage, soit un montant fixe.",
        })
      }
      let amount: number
      if (entry.percent !== undefined) {
        const percent = Number(entry.percent)
        if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
          throw new PaymentsError(PAYMENTS_ERRORS.INVOICE_INVALID, {field: "discounts.percent"})
        }
        amount = Math.round((subtotal * percent) / 100)
      } else {
        amount = requireNonNegativeInt(entry.amount, "discounts.amount", PAYMENTS_ERRORS.INVOICE_INVALID)
      }
      return {
        ...(entry.code ? {code: entry.code} : {}),
        description,
        amount: Math.min(amount, subtotal),
      }
    })
  }

  async create(input: InvoiceCreateInput, ctx: PaymentsOperationContext = {}): Promise<Invoice> {
    this.kernel.assertCapability("invoices")
    assertNoCardData(input, "invoice.create")
    const adapter = this.kernel.adapter
    const tenant = this.kernel.tenantOf(ctx)
    const customer = await adapter.customers.findById(input.customerId)
    if (!customer || !sameTenant(customer.tenantId, tenant)) {
      throw new PaymentsError(PAYMENTS_ERRORS.CUSTOMER_NOT_FOUND, {customerId: input.customerId})
    }
    if (input.subscriptionId) {
      const subscription = await adapter.subscriptions.findById(input.subscriptionId)
      if (!subscription || !sameTenant(subscription.tenantId, tenant)) {
        throw new PaymentsError(PAYMENTS_ERRORS.SUBSCRIPTION_NOT_FOUND, {subscriptionId: input.subscriptionId})
      }
    }
    const lines = this.normalizeLines(input.lineItems)
    const subtotal = lines.reduce((sum, line) => sum + line.amount, 0)
    const discounts = this.normalizeDiscounts(input.discounts, subtotal)
    const discountAmount = Math.min(subtotal, discounts.reduce((sum, discount) => sum + discount.amount, 0))
    const taxableBase = subtotal - discountAmount
    const currency = String(input.currency ?? customer.currency ?? this.kernel.config.defaultCurrency).trim().toUpperCase()
    if (!this.kernel.config.currencies.includes(currency)) {
      throw new PaymentsError(PAYMENTS_ERRORS.CURRENCY_UNSUPPORTED, {
        currency, supported: this.kernel.config.currencies,
      })
    }
    const status = input.status ?? "open"
    if (status !== "draft" && status !== "open") {
      throw new PaymentsError(PAYMENTS_ERRORS.INVOICE_INVALID, {field: "status", value: status})
    }
    const dueDays = input.dueDays === undefined ? this.kernel.config.invoices.dueDays : Number(input.dueDays)
    if (!Number.isInteger(dueDays) || dueDays < 0 || dueDays > 365) {
      throw new PaymentsError(PAYMENTS_ERRORS.INVOICE_INVALID, {field: "dueDays"})
    }
    const jurisdiction = input.jurisdiction !== undefined && input.jurisdiction !== null
      ? requireString(input.jurisdiction, "jurisdiction", PAYMENTS_ERRORS.TAX_JURISDICTION_UNKNOWN).toUpperCase()
      : customer.jurisdiction ? customer.jurisdiction.toUpperCase() : null
    if (!jurisdiction && this.kernel.config.taxes.requireJurisdiction) {
      throw new PaymentsError(PAYMENTS_ERRORS.TAX_JURISDICTION_UNKNOWN, {
        jurisdiction: null,
        reason: "jurisdiction_required",
        hint: "Renseignez la juridiction du client ou de la facture : aucun taux n'est inventé.",
      })
    }
    const idempotencyKey = input.idempotencyKey ? ensureIdempotencyKey(input.idempotencyKey) : null
    const hash = requestHash({
      customerId: input.customerId,
      subscriptionId: input.subscriptionId ?? null,
      currency,
      lines: input.lineItems,
      discounts: input.discounts ?? null,
      jurisdiction,
      dueDays,
      status,
      periodStart: input.periodStart ?? null,
      periodEnd: input.periodEnd ?? null,
    })
    return adapter.transaction(async adapter => {
      if (idempotencyKey) {
        const existing = await adapter.idempotency.findOne({
          tenantId: tenant as any, key: idempotencyKey, operation: "invoice.create",
        })
        if (existing) {
          if (existing.requestHash !== hash) {
            throw new PaymentsError(PAYMENTS_ERRORS.IDEMPOTENCY_CONFLICT, {
              key: idempotencyKey, operation: "invoice.create",
            })
          }
          const stored = existing.result as {invoiceId?: string} | undefined
          if (stored?.invoiceId) {
            const invoice = await adapter.invoices.findById(stored.invoiceId)
            if (invoice && sameTenant(invoice.tenantId, tenant)) return invoice
          }
        }
      }
      let taxes: TaxBreakdown[] = []
      let taxAmount = 0
      let total = taxableBase
      if (jurisdiction) {
        this.kernel.assertCapability("taxes")
        const quote = await this.kernel.taxes.quote({
          amount: taxableBase,
          currency,
          jurisdiction,
          customerId: customer.id,
        }, ctx)
        taxes = quote.breakdown
        taxAmount = quote.taxAmount
        total = quote.total
      }
      const nowIso = this.kernel.iso()
      const issuedAt = status === "open" ? nowIso : null
      const dueAt = status === "open" ? new Date(Date.parse(nowIso) + dueDays * 86_400_000).toISOString() : null
      const count = await adapter.invoices.count({tenantId: tenant as any})
      const number = `INV-${String(count + 1).padStart(6, "0")}`
      let created = await adapter.invoices.create({
        tenantId: tenant,
        number,
        customerId: customer.id,
        subscriptionId: input.subscriptionId ?? null,
        organizationId: customer.organizationId ?? null,
        status,
        currency,
        subtotal,
        discountAmount,
        taxAmount,
        total,
        amountPaid: 0,
        amountDue: status === "open" ? total : 0,
        lineItems: lines,
        discounts,
        taxes,
        jurisdiction,
        creditNotes: [],
        issuedAt,
        dueAt,
        paidAt: null,
        voidedAt: null,
        disputed: false,
        disputeReason: null,
        pdf: null,
        provider: this.kernel.provider.name,
        providerInvoiceId: null,
        checkoutSessionId: null,
        periodStart: input.periodStart ?? null,
        periodEnd: input.periodEnd ?? null,
        ...(input.metadata ? {metadata: input.metadata} : {}),
      })
      if (status === "open") {
        const providerInvoice = await this.kernel.provider.createInvoice({
          invoiceId: created.id,
          customerId: customer.id,
          amount: created.total,
          currency: created.currency,
          description: `Facture ${created.number}`,
          ...(input.metadata ? {metadata: input.metadata} : {}),
        })
        created = (await adapter.invoices.update(created.id, {
          providerInvoiceId: providerInvoice.id,
          pdf: invoicePdfText(created),
        }))!
      } else {
        created = (await adapter.invoices.update(created.id, {pdf: invoicePdfText(created)}))!
      }
      if (idempotencyKey) {
        await adapter.idempotency.create({
          tenantId: tenant,
          key: idempotencyKey,
          operation: "invoice.create",
          status: "completed",
          requestHash: hash,
          result: {invoiceId: created.id},
        })
      }
      await this.kernel.recordAudit("invoice", created.id, "invoice.issued", status === "open" ? "issued" : "draft", ctx, {
        number: created.number, total: created.total, currency: created.currency,
        ...(created.subscriptionId ? {subscriptionId: created.subscriptionId} : {}),
      })
      await this.kernel.publish(eventsModule.InvoiceIssued, {
        invoiceId: created.id,
        number: created.number,
        customerId: created.customerId,
        total: created.total,
        currency: created.currency,
        ...(created.subscriptionId ? {subscriptionId: created.subscriptionId} : {}),
      }, ctx)
      return created
    })
  }

  async generateForSubscription(
    subscription: Subscription,
    ctx: PaymentsOperationContext = {},
    options: {jurisdiction?: string | null} = {},
  ): Promise<Invoice> {
    this.kernel.assertCapability("invoices")
    return this.create({
      customerId: subscription.customerId,
      subscriptionId: subscription.id,
      currency: subscription.currency,
      lineItems: [{
        description: `${subscription.planKey} (${subscription.interval})`,
        quantity: 1,
        unitAmount: subscription.amount,
        planKey: subscription.planKey,
      }],
      ...(options.jurisdiction !== undefined ? {jurisdiction: options.jurisdiction} : {}),
      periodStart: subscription.currentPeriodStart,
      periodEnd: subscription.currentPeriodEnd,
      idempotencyKey: `invoice:${subscription.id}:${subscription.currentPeriodStart}`,
      metadata: {
        kind: "renewal",
        subscriptionId: subscription.id,
        periodStart: subscription.currentPeriodStart,
        periodEnd: subscription.currentPeriodEnd,
      },
    }, ctx)
  }

  async createProrationInvoice(
    subscription: Subscription,
    proration: ProrationResult,
    ctx: PaymentsOperationContext = {},
  ): Promise<Invoice> {
    this.kernel.assertCapability("invoices")
    if (proration.net <= 0) {
      throw new PaymentsError(PAYMENTS_ERRORS.INVOICE_INVALID, {field: "net", reason: "no_positive_proration"})
    }
    return this.create({
      customerId: subscription.customerId,
      subscriptionId: subscription.id,
      currency: subscription.currency,
      lineItems: [{
        description: `Prorata ${proration.fromPlanKey} → ${proration.toPlanKey}`,
        quantity: 1,
        unitAmount: proration.net,
        planKey: proration.toPlanKey,
      }],
      periodStart: subscription.currentPeriodStart,
      periodEnd: subscription.currentPeriodEnd,
      idempotencyKey: `invoice:proration:${subscription.id}:${subscription.currentPeriodStart}:${proration.toPlanKey}:${proration.net}`,
      metadata: {kind: "proration", ...proration, subscriptionId: subscription.id},
    }, ctx)
  }

  async get(id: string, ctx: PaymentsOperationContext = {}): Promise<Invoice> {
    this.kernel.assertCapability("invoices")
    const tenant = this.kernel.tenantOf(ctx)
    const invoice = await this.kernel.adapter.invoices.findById(id)
    if (!invoice || !sameTenant(invoice.tenantId, tenant)) {
      throw new PaymentsError(PAYMENTS_ERRORS.INVOICE_NOT_FOUND, {invoiceId: id})
    }
    return invoice
  }

  async list(
    ctx: PaymentsOperationContext = {},
    filter: {customerId?: string; subscriptionId?: string; status?: Invoice["status"]; overdue?: boolean} = {},
  ): Promise<Invoice[]> {
    this.kernel.assertCapability("invoices")
    const tenant = this.kernel.tenantOf(ctx)
    const now = this.kernel.now()
    const invoices = (await this.kernel.adapter.invoices.findMany({
      tenantId: tenant as any,
      ...(filter.customerId ? {customerId: filter.customerId} : {}),
      ...(filter.subscriptionId ? {subscriptionId: filter.subscriptionId} : {}),
      ...(filter.status ? {status: filter.status} : {}),
    })).filter(invoice => sameTenant(invoice.tenantId, tenant)
      && (!filter.overdue || (invoice.status === "open" && Boolean(invoice.dueAt) && Date.parse(invoice.dueAt!) <= now)))
    return invoices.sort((left, right) => left.createdAt.localeCompare(right.createdAt))
  }

  async pdf(id: string, ctx: PaymentsOperationContext = {}): Promise<{invoiceId: string; text: string; bytes: Uint8Array}> {
    const invoice = await this.get(id, ctx)
    const text = invoicePdfText(invoice)
    return {invoiceId: invoice.id, text, bytes: invoicePdfBytes(invoice)}
  }

  async voidInvoice(id: string, reason: string, ctx: PaymentsOperationContext = {}): Promise<Invoice> {
    this.kernel.assertCapability("invoices")
    const adapter = this.kernel.adapter
    const tenant = this.kernel.tenantOf(ctx)
    const invoice = await adapter.invoices.findById(id)
    if (!invoice || !sameTenant(invoice.tenantId, tenant)) {
      throw new PaymentsError(PAYMENTS_ERRORS.INVOICE_NOT_FOUND, {invoiceId: id})
    }
    if (invoice.status === "paid") {
      throw new PaymentsError(PAYMENTS_ERRORS.INVOICE_NOT_EDITABLE, {invoiceId: id, status: invoice.status})
    }
    if (invoice.status === "void") return invoice
    return adapter.transaction(async adapter => {
      const nowIso = this.kernel.iso()
      const next = {...invoice, status: "void" as const, voidedAt: nowIso, amountDue: 0}
      const updated = (await adapter.invoices.update(id, {
        status: "void",
        voidedAt: nowIso,
        amountDue: 0,
        pdf: invoicePdfText(next),
      }))!
      await this.kernel.recordAudit("invoice", id, "invoice.voided", "voided", ctx, {
        number: updated.number, ...(reason ? {reason} : {}),
      })
      await this.kernel.publish(eventsModule.InvoiceVoided, {
        invoiceId: updated.id, number: updated.number, reason,
      }, ctx)
      return updated
    })
  }

  async creditInvoice(
    id: string,
    input: {amount: number; reason: string},
    ctx: PaymentsOperationContext = {},
  ): Promise<{invoice: Invoice; creditNote: CreditNote}> {
    this.kernel.assertCapability("invoices")
    const adapter = this.kernel.adapter
    const tenant = this.kernel.tenantOf(ctx)
    const invoice = await adapter.invoices.findById(id)
    if (!invoice || !sameTenant(invoice.tenantId, tenant)) {
      throw new PaymentsError(PAYMENTS_ERRORS.INVOICE_NOT_FOUND, {invoiceId: id})
    }
    const amount = requirePositiveInt(input.amount, "amount", PAYMENTS_ERRORS.INVOICE_INVALID)
    const reason = requireString(input.reason, "reason", PAYMENTS_ERRORS.INVOICE_INVALID)
    const alreadyCredited = invoice.creditNotes.reduce((sum, note) => sum + note.amount, 0)
    const remaining = invoice.total - alreadyCredited
    if (amount > remaining) {
      throw new PaymentsError(PAYMENTS_ERRORS.CREDIT_NOTE_EXCEEDED, {
        invoiceId: id, amount, remaining, total: invoice.total, alreadyCredited,
      })
    }
    return adapter.transaction(async adapter => {
      const nowIso = this.kernel.iso()
      const creditNote: CreditNote = {
        id: randomUUID(),
        invoiceId: id,
        amount,
        reason,
        createdBy: ctx.actorId ?? null,
        createdAt: nowIso,
        refundId: null,
      }
      const next = {...invoice, creditNotes: [...invoice.creditNotes, creditNote]}
      const updated = (await adapter.invoices.update(id, {
        creditNotes: next.creditNotes,
        pdf: invoicePdfText(next),
      }))!
      await this.kernel.recordAudit("invoice", id, "invoice.credited", "credited", ctx, {
        creditNoteId: creditNote.id, amount, reason,
      })
      await this.kernel.publish(eventsModule.CreditNoteCreated, {
        creditNoteId: creditNote.id, invoiceId: id, amount, reason,
      }, ctx)
      return {invoice: updated, creditNote}
    })
  }

  /**
   * Mark an invoice paid, record the payment and reactivate a past-due
   * subscription. Idempotent when the invoice is already paid.
   */
  async markPaid(
    id: string,
    input: {providerPaymentId?: string} = {},
    ctx: PaymentsOperationContext = {},
  ): Promise<InvoicePaymentResult> {
    this.kernel.assertCapability("invoices")
    const adapter = this.kernel.adapter
    const tenant = this.kernel.tenantOf(ctx)
    const invoice = await adapter.invoices.findById(id)
    if (!invoice || !sameTenant(invoice.tenantId, tenant)) {
      throw new PaymentsError(PAYMENTS_ERRORS.INVOICE_NOT_FOUND, {invoiceId: id})
    }
    if (invoice.status === "paid") {
      const payment = await adapter.payments.findOne({
        tenantId: tenant as any, invoiceId: invoice.id, status: "succeeded",
      })
      return {invoice, payment}
    }
    if (invoice.status !== "open") {
      throw new PaymentsError(PAYMENTS_ERRORS.INVOICE_NOT_PAYABLE, {invoiceId: id, status: invoice.status})
    }
    return adapter.transaction(async adapter => {
      const nowIso = this.kernel.iso()
      const next = {...invoice, status: "paid" as const, amountPaid: invoice.total, amountDue: 0, paidAt: nowIso}
      const updated = (await adapter.invoices.update(id, {
        status: "paid",
        amountPaid: invoice.total,
        amountDue: 0,
        paidAt: nowIso,
        pdf: invoicePdfText(next),
      }))!
      const payment = await adapter.payments.create({
        tenantId: tenant,
        invoiceId: updated.id,
        subscriptionId: updated.subscriptionId ?? null,
        customerId: updated.customerId,
        provider: this.kernel.provider.name,
        providerPaymentId: input.providerPaymentId ?? `payment:${updated.id}`,
        amount: updated.total,
        currency: updated.currency,
        status: "succeeded",
      })
      await this.kernel.recordAudit("invoice", updated.id, "invoice.paid", "paid", ctx, {
        number: updated.number, total: updated.total, currency: updated.currency, paymentId: payment.id,
      })
      await this.kernel.publish(eventsModule.PaymentSucceeded, {
        paymentId: payment.id,
        invoiceId: updated.id,
        customerId: updated.customerId,
        amount: payment.amount,
        currency: payment.currency,
      }, ctx)
      await this.kernel.publish(eventsModule.InvoicePaid, {
        invoiceId: updated.id,
        number: updated.number,
        customerId: updated.customerId,
        total: updated.total,
        currency: updated.currency,
      }, ctx)
      if (updated.subscriptionId) {
        const subscription = await adapter.subscriptions.findById(updated.subscriptionId)
        if (subscription && sameTenant(subscription.tenantId, tenant)
          && (subscription.status === "past_due" || subscription.status === "unpaid")) {
          const reactivated = (await adapter.subscriptions.update(subscription.id, {
            status: "active",
            pastDueSince: null,
          }))!
          if (this.kernel.config.capabilities.includes("dunning")) {
            await this.kernel.dunning.cancelForSubscription(reactivated.id, ctx, "invoice_paid")
          }
          await this.kernel.publish(eventsModule.SubscriptionUpdated, {
            subscriptionId: reactivated.id,
            status: reactivated.status,
            planKey: reactivated.planKey,
            cancelAtPeriodEnd: reactivated.cancelAtPeriodEnd,
          }, ctx)
        }
      }
      return {invoice: updated, payment}
    })
  }

  async payInvoice(
    id: string,
    ctx: PaymentsOperationContext = {},
    options: {triggerDunning?: boolean} = {},
  ): Promise<InvoicePaymentResult> {
    this.kernel.assertCapability("invoices")
    assertNoCardData({id, ...options}, "invoice.pay")
    const adapter = this.kernel.adapter
    const tenant = this.kernel.tenantOf(ctx)
    const invoice = await adapter.invoices.findById(id)
    if (!invoice || !sameTenant(invoice.tenantId, tenant)) {
      throw new PaymentsError(PAYMENTS_ERRORS.INVOICE_NOT_FOUND, {invoiceId: id})
    }
    if (invoice.status !== "open") {
      throw new PaymentsError(PAYMENTS_ERRORS.INVOICE_NOT_PAYABLE, {invoiceId: id, status: invoice.status})
    }
    let providerInvoiceId = invoice.providerInvoiceId
    if (!providerInvoiceId) {
      const providerInvoice = await this.kernel.provider.createInvoice({
        invoiceId: invoice.id,
        customerId: invoice.customerId,
        amount: invoice.total,
        currency: invoice.currency,
        description: `Facture ${invoice.number}`,
      })
      providerInvoiceId = providerInvoice.id
      await adapter.invoices.update(invoice.id, {providerInvoiceId})
    }
    let result
    try {
      result = await this.kernel.provider.payInvoice(providerInvoiceId, {
        amount: invoice.amountDue,
        currency: invoice.currency,
        invoiceId: invoice.id,
        customerId: invoice.customerId,
        metadata: {invoiceId: invoice.id},
      })
    } catch (error) {
      await this.kernel.recordAudit("invoice", invoice.id, "invoice.payment", "provider_error", ctx, {
        provider: this.kernel.provider.name,
        reason: isPaymentsError(error) ? error.code : "provider_error",
      })
      throw error
    }
    if (result.status !== "succeeded") {
      const reason = result.failureReason ?? "payment_failed"
      const failurePayment = await adapter.transaction(async adapter => {
        const payment = await adapter.payments.create({
          tenantId: tenant,
          invoiceId: invoice.id,
          subscriptionId: invoice.subscriptionId ?? null,
          customerId: invoice.customerId,
          provider: this.kernel.provider.name,
          providerPaymentId: result.id,
          amount: invoice.amountDue,
          currency: invoice.currency,
          status: "failed",
          failureReason: reason,
        })
        await this.kernel.publish(eventsModule.PaymentFailed, {
          paymentId: payment.id,
          invoiceId: invoice.id,
          customerId: invoice.customerId,
          amount: payment.amount,
          currency: payment.currency,
          reason,
        }, ctx)
        await this.kernel.recordAudit("invoice", invoice.id, "invoice.payment", "failed", ctx, {
          invoiceId: invoice.id, paymentId: payment.id, reason,
        })
        if (invoice.subscriptionId) {
          const subscription = await adapter.subscriptions.findById(invoice.subscriptionId)
          if (subscription && sameTenant(subscription.tenantId, tenant) && subscription.status !== "canceled") {
            const nowIso = this.kernel.iso()
            const updated = (await adapter.subscriptions.update(subscription.id, {
              status: "past_due",
              pastDueSince: subscription.pastDueSince ?? nowIso,
            }))!
            await this.kernel.publish(eventsModule.SubscriptionUpdated, {
              subscriptionId: updated.id,
              status: updated.status,
              planKey: updated.planKey,
              cancelAtPeriodEnd: updated.cancelAtPeriodEnd,
            }, ctx)
            if (options.triggerDunning !== false && this.kernel.config.capabilities.includes("dunning")) {
              await this.kernel.dunning.onPaymentFailure({
                subscriptionId: updated.id,
                invoiceId: invoice.id,
                reason,
                paymentId: payment.id,
              }, ctx)
            }
          }
        }
        return payment
      })
      throw new PaymentsError(PAYMENTS_ERRORS.PROVIDER_PAYMENT_FAILED, {
        invoiceId: invoice.id,
        paymentId: failurePayment.id,
        reason,
        provider: this.kernel.provider.name,
      })
    }
    return this.markPaid(invoice.id, {providerPaymentId: result.id}, ctx)
  }

  async markDisputed(id: string, reason: string, ctx: PaymentsOperationContext = {}): Promise<Invoice> {
    this.kernel.assertCapability("invoices")
    const adapter = this.kernel.adapter
    const tenant = this.kernel.tenantOf(ctx)
    const invoice = await adapter.invoices.findById(id)
    if (!invoice || !sameTenant(invoice.tenantId, tenant)) {
      throw new PaymentsError(PAYMENTS_ERRORS.INVOICE_NOT_FOUND, {invoiceId: id})
    }
    const disputeReason = requireString(reason, "reason", PAYMENTS_ERRORS.INVOICE_INVALID)
    return adapter.transaction(async adapter => {
      const next = {...invoice, disputed: true, disputeReason}
      const updated = (await adapter.invoices.update(invoice.id, {
        disputed: true,
        disputeReason,
        pdf: invoicePdfText(next),
      }))!
      await this.kernel.recordAudit("invoice", updated.id, "invoice.disputed", "disputed", ctx, {
        number: updated.number, reason: disputeReason,
      })
      await this.kernel.publish(eventsModule.InvoiceDisputed, {
        invoiceId: updated.id, number: updated.number, reason: disputeReason,
      }, ctx)
      if (updated.subscriptionId && this.kernel.config.capabilities.includes("dunning")) {
        await this.kernel.dunning.cancelForSubscription(updated.subscriptionId, ctx, "invoice_disputed")
      }
      return updated
    })
  }

  async exportAccounting(
    format: "json" | "csv" = "json",
    filter: {from?: string; to?: string; status?: Invoice["status"]} = {},
    ctx: PaymentsOperationContext = {},
  ): Promise<AccountingExportResult> {
    this.kernel.assertCapability("invoices")
    if (format !== "json" && format !== "csv") {
      throw new PaymentsError(PAYMENTS_ERRORS.VALIDATION_FAILED, {field: "format", value: format})
    }
    const invoices = await this.list(ctx, filter.status ? {status: filter.status} : {})
    const fromMs = filter.from ? Date.parse(filter.from) : null
    const toMs = filter.to ? Date.parse(filter.to) : null
    const filtered = invoices.filter(invoice => {
      const at = Date.parse(invoice.issuedAt ?? invoice.createdAt)
      if (fromMs !== null && Number.isFinite(fromMs) && at < fromMs) return false
      if (toMs !== null && Number.isFinite(toMs) && at > toMs) return false
      return true
    })
    const rows = filtered.map(invoice => ({
      invoiceNumber: invoice.number,
      invoiceId: invoice.id,
      customerId: invoice.customerId,
      subscriptionId: invoice.subscriptionId ?? "",
      status: invoice.status,
      currency: invoice.currency,
      subtotal: invoice.subtotal,
      discountAmount: invoice.discountAmount,
      taxAmount: invoice.taxAmount,
      total: invoice.total,
      amountPaid: invoice.amountPaid,
      amountDue: invoice.amountDue,
      issuedAt: invoice.issuedAt ?? "",
      dueAt: invoice.dueAt ?? "",
      paidAt: invoice.paidAt ?? "",
    }))
    if (format === "json") {
      return {
        format,
        count: rows.length,
        contentType: "application/json",
        content: JSON.stringify({
          generatedAt: this.kernel.iso(),
          format: "accounting",
          currency: this.kernel.config.defaultCurrency,
          count: rows.length,
          invoices: rows,
        }, null, 2),
      }
    }
    const headers = [
      "invoiceNumber", "taxAmount", "total", "invoiceId", "customerId", "subscriptionId", "status", "currency",
      "subtotal", "discountAmount", "amountPaid", "amountDue",
      "issuedAt", "dueAt", "paidAt",
    ]
    const lines = [headers.join(",")]
    for (const row of rows) {
      lines.push(headers.map(header => csvCell((row as Record<string, unknown>)[header])).join(","))
    }
    return {format, count: rows.length, contentType: "text/csv", content: `${lines.join("\n")}\n`}
  }

  async createRefund(input: RefundCreateInput, ctx: PaymentsOperationContext = {}): Promise<Refund> {
    this.kernel.assertCapability("invoices")
    assertNoCardData(input, "refund.create")
    const adapter = this.kernel.adapter
    const tenant = this.kernel.tenantOf(ctx)
    const payment = await adapter.payments.findById(input.paymentId)
    if (!payment || !sameTenant(payment.tenantId, tenant)) {
      throw new PaymentsError(PAYMENTS_ERRORS.PAYMENT_NOT_FOUND, {paymentId: input.paymentId})
    }
    if (payment.status !== "succeeded" && payment.status !== "partially_refunded") {
      throw new PaymentsError(PAYMENTS_ERRORS.VALIDATION_FAILED, {
        field: "paymentId", reason: "payment_not_refundable", status: payment.status,
      })
    }
    const existing = (await adapter.refunds.findMany({tenantId: tenant as any, paymentId: payment.id}))
      .filter(refund => sameTenant(refund.tenantId, tenant) && refund.status !== "failed")
    const alreadyRefunded = existing.reduce((sum, refund) => sum + refund.amount, 0)
    const available = payment.amount - alreadyRefunded
    const amount = input.amount === undefined
      ? available
      : requirePositiveInt(input.amount, "amount", PAYMENTS_ERRORS.REFUND_EXCEEDED)
    if (amount <= 0 || amount > available) {
      throw new PaymentsError(PAYMENTS_ERRORS.REFUND_EXCEEDED, {
        paymentId: payment.id,
        requested: amount,
        available,
        paymentAmount: payment.amount,
        alreadyRefunded,
      })
    }
    const reason = requireString(input.reason, "reason", PAYMENTS_ERRORS.VALIDATION_FAILED)
    const providerRefund = await this.kernel.provider.refund({
      paymentId: payment.providerPaymentId,
      amount,
      currency: payment.currency,
      reason,
      ...(payment.invoiceId ? {invoiceId: payment.invoiceId} : {}),
      ...(input.metadata ? {metadata: input.metadata} : {}),
    })
    const fullRefund = alreadyRefunded + amount >= payment.amount
    const outcome = await adapter.transaction(async adapter => {
      let refund = await adapter.refunds.create({
        tenantId: tenant,
        paymentId: payment.id,
        invoiceId: payment.invoiceId ?? null,
        customerId: payment.customerId,
        amount,
        currency: payment.currency,
        reason,
        status: providerRefund.status,
        provider: this.kernel.provider.name,
        providerRefundId: providerRefund.id,
        creditNoteId: null,
      })
      await adapter.payments.update(payment.id, {status: fullRefund ? "refunded" : "partially_refunded"})
      let creditNote: CreditNote | null = null
      if (payment.invoiceId && providerRefund.status !== "failed") {
        const credited = await this.creditInvoice(payment.invoiceId, {amount, reason}, ctx)
        creditNote = credited.creditNote
        refund = (await adapter.refunds.update(refund.id, {creditNoteId: creditNote.id}))!
      }
      if (fullRefund && payment.subscriptionId && this.kernel.config.capabilities.includes("entitlements")) {
        await this.kernel.entitlements.revokeForSubscription(payment.subscriptionId, ctx, "refund")
      }
      await this.kernel.recordAudit("refund", refund.id, "refund.created", refund.status, ctx, {
        paymentId: payment.id,
        amount,
        currency: payment.currency,
        ...(payment.subscriptionId ? {subscriptionId: payment.subscriptionId} : {}),
      })
      await this.kernel.publish(eventsModule.RefundCreated, {
        refundId: refund.id,
        paymentId: payment.id,
        ...(refund.invoiceId ? {invoiceId: refund.invoiceId} : {}),
        amount: refund.amount,
        currency: refund.currency,
        status: refund.status,
      }, ctx)
      return {refund, creditNote}
    })
    return outcome.refund
  }

  async listRefunds(
    ctx: PaymentsOperationContext = {},
    filter: {paymentId?: string; invoiceId?: string; customerId?: string} = {},
  ): Promise<Refund[]> {
    this.kernel.assertCapability("invoices")
    const tenant = this.kernel.tenantOf(ctx)
    return (await this.kernel.adapter.refunds.findMany({
      tenantId: tenant as any,
      ...(filter.paymentId ? {paymentId: filter.paymentId} : {}),
      ...(filter.invoiceId ? {invoiceId: filter.invoiceId} : {}),
      ...(filter.customerId ? {customerId: filter.customerId} : {}),
    })).filter(refund => sameTenant(refund.tenantId, tenant))
  }

  async listPayments(
    ctx: PaymentsOperationContext = {},
    filter: {invoiceId?: string; customerId?: string; status?: Payment["status"]} = {},
  ): Promise<Payment[]> {
    this.kernel.assertCapability("invoices")
    const tenant = this.kernel.tenantOf(ctx)
    return (await this.kernel.adapter.payments.findMany({
      tenantId: tenant as any,
      ...(filter.invoiceId ? {invoiceId: filter.invoiceId} : {}),
      ...(filter.customerId ? {customerId: filter.customerId} : {}),
      ...(filter.status ? {status: filter.status} : {}),
    })).filter(payment => sameTenant(payment.tenantId, tenant))
  }
}
