import {
  type PaymentProvider,
  type ProviderCheckoutInput,
  type ProviderCheckoutSession,
  type ProviderInvoice,
  type ProviderInvoiceInput,
  type ProviderPaymentInput,
  type ProviderPaymentResult,
  type ProviderRefund,
  type ProviderRefundInput,
  type ProviderSubscription,
  type ProviderSubscriptionInput,
  type ProviderSubscriptionPatch,
  type ProviderWebhookEvent,
  type ProviderWebhookInput,
  type ProviderWebhookVerification,
  type BillingInterval,
} from "../types.ts"
import {PAYMENTS_ERRORS, PaymentsError} from "../errors.ts"
import {assertNoCardData} from "./security.ts"
import {checkTimestampFresh, hmacHex, isRecord, parseSignatureHeader, safeEqualString} from "./signing.ts"

export interface FakePaymentProviderOptions {
  webhookSecret?: string
  toleranceSeconds?: number
  clock?: () => number
  failureMode?: boolean
  failureReason?: string
}

interface FakeSessionRecord extends ProviderCheckoutSession {
  input: ProviderCheckoutInput
  metadata: Record<string, unknown>
}

function addInterval(iso: string, interval: BillingInterval): string {
  const date = new Date(iso)
  switch (interval) {
    case "day": date.setUTCDate(date.getUTCDate() + 1); break
    case "week": date.setUTCDate(date.getUTCDate() + 7); break
    case "month": date.setUTCMonth(date.getUTCMonth() + 1); break
    case "year": date.setUTCFullYear(date.getUTCFullYear() + 1); break
  }
  return date.toISOString()
}

/**
 * Deterministic test provider. It performs no network I/O, signs webhooks with
 * HMAC-SHA256 and never stores card data. Useful for tests, demos and agents.
 */
export class FakePaymentProvider implements PaymentProvider {
  readonly name = "fake"
  readonly version = "0.1.0"

  private readonly webhookSecret?: string
  private readonly toleranceSeconds: number
  private readonly clock: () => number
  private counter = 0
  private failureMode: boolean
  private failureReason: string
  private readonly sessions = new Map<string, FakeSessionRecord>()
  private readonly subscriptions = new Map<string, ProviderSubscription>()
  private readonly invoices = new Map<string, ProviderInvoice>()
  private readonly payments = new Map<string, ProviderPaymentResult>()
  private readonly refunds = new Map<string, ProviderRefund>()

  constructor(options: FakePaymentProviderOptions = {}) {
    this.webhookSecret = options.webhookSecret
    this.toleranceSeconds = options.toleranceSeconds ?? 300
    this.clock = options.clock ?? (() => Date.now())
    this.failureMode = options.failureMode ?? false
    this.failureReason = options.failureReason ?? "card_declined"
  }

  private nowIso(): string {
    return new Date(this.clock()).toISOString()
  }

  private nextId(prefix: string): string {
    this.counter += 1
    return `fake_${prefix}_${String(this.counter).padStart(6, "0")}`
  }

  /** Toggle deterministic payment failure for subsequent payInvoice calls. */
  setFailureMode(enabled: boolean, reason?: string): this {
    this.failureMode = enabled
    if (reason) this.failureReason = reason
    return this
  }

  get failureEnabled(): boolean {
    return this.failureMode
  }

  async createCheckoutSession(input: ProviderCheckoutInput): Promise<ProviderCheckoutSession> {
    assertNoCardData(input, "provider.createCheckoutSession")
    const id = this.nextId("cs")
    const session: FakeSessionRecord = {
      id,
      url: `https://checkout.fake.raiton.local/session/${id}`,
      status: "open",
      amount: input.amount,
      currency: input.currency,
      expiresAt: new Date(this.clock() + 30 * 60 * 1000).toISOString(),
      input: {...input},
      metadata: {...(input.metadata ?? {})},
    }
    this.sessions.set(id, session)
    return {
      id: session.id, url: session.url, status: session.status,
      amount: session.amount, currency: session.currency, expiresAt: session.expiresAt,
    }
  }

  async retrieveCheckoutSession(sessionId: string): Promise<ProviderCheckoutSession | null> {
    const session = this.sessions.get(sessionId)
    if (!session) return null
    return {
      id: session.id, url: session.url, status: session.status,
      amount: session.amount, currency: session.currency, expiresAt: session.expiresAt,
    }
  }

  async createSubscription(input: ProviderSubscriptionInput): Promise<ProviderSubscription> {
    assertNoCardData(input, "provider.createSubscription")
    const id = this.nextId("sub")
    const start = this.nowIso()
    const trialDays = input.trialDays ?? 0
    const trialing = trialDays > 0
    const trialEnd = trialing ? new Date(this.clock() + trialDays * 86_400_000).toISOString() : undefined
    const subscription: ProviderSubscription = {
      id,
      customerId: input.customerId,
      planKey: input.planKey,
      status: trialing ? "trialing" : "active",
      amount: input.amount,
      currency: input.currency,
      currentPeriodStart: start,
      currentPeriodEnd: trialing ? trialEnd! : addInterval(start, input.interval),
      trialEnd,
      cancelAtPeriodEnd: false,
    }
    this.subscriptions.set(id, subscription)
    return {...subscription}
  }

  async updateSubscription(id: string, patch: ProviderSubscriptionPatch): Promise<ProviderSubscription> {
    const current = this.subscriptions.get(id)
    if (!current) {
      throw new PaymentsError(PAYMENTS_ERRORS.SUBSCRIPTION_NOT_FOUND, {provider: this.name, subscriptionId: id})
    }
    const next: ProviderSubscription = {...current, ...patch}
    this.subscriptions.set(id, next)
    return {...next}
  }

  async cancelSubscription(id: string, input: {atPeriodEnd?: boolean} = {}): Promise<ProviderSubscription> {
    const current = this.subscriptions.get(id)
    if (!current) {
      throw new PaymentsError(PAYMENTS_ERRORS.SUBSCRIPTION_NOT_FOUND, {provider: this.name, subscriptionId: id})
    }
    const atPeriodEnd = input.atPeriodEnd !== false
    const next: ProviderSubscription = atPeriodEnd
      ? {...current, cancelAtPeriodEnd: true}
      : {...current, status: "canceled", cancelAtPeriodEnd: false, canceledAt: this.nowIso()}
    this.subscriptions.set(id, next)
    return {...next}
  }

  async syncSubscription(id: string): Promise<ProviderSubscription | null> {
    const current = this.subscriptions.get(id)
    return current ? {...current} : null
  }

  async createInvoice(input: ProviderInvoiceInput): Promise<ProviderInvoice> {
    assertNoCardData(input, "provider.createInvoice")
    const id = this.nextId("inv")
    const invoice: ProviderInvoice = {
      id,
      customerId: input.customerId,
      amount: input.amount,
      currency: input.currency,
      status: "open",
      hostedUrl: `https://billing.fake.raiton.local/invoice/${id}`,
    }
    this.invoices.set(id, invoice)
    return {...invoice}
  }

  async retrieveInvoice(invoiceId: string): Promise<ProviderInvoice | null> {
    const invoice = this.invoices.get(invoiceId)
    return invoice ? {...invoice} : null
  }

  async payInvoice(invoiceId: string, input: ProviderPaymentInput): Promise<ProviderPaymentResult> {
    assertNoCardData(input, "provider.payInvoice")
    const id = this.nextId("pay")
    if (this.failureMode) {
      const failed: ProviderPaymentResult = {
        id, status: "failed", amount: input.amount, currency: input.currency,
        failureReason: this.failureReason,
      }
      this.payments.set(id, failed)
      return {...failed}
    }
    const result: ProviderPaymentResult = {
      id, status: "succeeded", amount: input.amount, currency: input.currency,
    }
    this.payments.set(id, result)
    const invoice = this.invoices.get(invoiceId)
    if (invoice) this.invoices.set(invoiceId, {...invoice, status: "paid", paidAt: this.nowIso()})
    return {...result}
  }

  async refund(input: ProviderRefundInput): Promise<ProviderRefund> {
    assertNoCardData(input, "provider.refund")
    const id = this.nextId("ref")
    const refund: ProviderRefund = {
      id,
      paymentId: input.paymentId,
      amount: input.amount,
      currency: input.currency,
      status: "succeeded",
    }
    this.refunds.set(id, refund)
    return {...refund}
  }

  /** Sign a raw webhook payload using the `t=<ts>,v1=<hex>` scheme. */
  signWebhook(payload: string, secret: string | undefined, timestamp: number): string {
    if (!secret) {
      throw new PaymentsError(PAYMENTS_ERRORS.SECRET_MISSING, {field: "webhookSecret"})
    }
    return `t=${timestamp},v1=${hmacHex(secret, `${timestamp}.${payload}`)}`
  }

  /**
   * Emit a signed webhook payload for tests. Uses the fake clock and injected
   * secret; never includes card data.
   */
  emitWebhook(
    type: string,
    data: Record<string, unknown>,
    options: {eventId?: string; timestamp?: number; secret?: string} = {},
  ): {event: ProviderWebhookEvent; payload: string; signature: string; timestamp: number} {
    assertNoCardData(data, "provider.emitWebhook")
    const secret = options.secret ?? this.webhookSecret
    if (!secret) {
      throw new PaymentsError(PAYMENTS_ERRORS.SECRET_MISSING, {
        field: "webhookSecret",
        hint: "Configurez PAYMENTS_WEBHOOK_SECRET ou passez secret à emitWebhook.",
      })
    }
    const timestamp = options.timestamp ?? Math.floor(this.clock() / 1000)
    const event: ProviderWebhookEvent = {
      eventId: options.eventId ?? this.nextId("evt"),
      type,
      data: {...data},
      occurredAt: new Date(timestamp * 1000).toISOString(),
    }
    const payload = JSON.stringify(event)
    return {event, payload, signature: this.signWebhook(payload, secret, timestamp), timestamp}
  }

  /** Complete or fail a checkout session and return the signed webhook to deliver. */
  completeSession(
    sessionId: string,
    outcome: "succeeded" | "failed" = "succeeded",
    options: {reason?: string; secret?: string; timestamp?: number} = {},
  ): {event: ProviderWebhookEvent; payload: string; signature: string; timestamp: number} {
    const session = this.sessions.get(sessionId)
    if (!session) {
      throw new PaymentsError(PAYMENTS_ERRORS.CHECKOUT_NOT_FOUND, {provider: this.name, sessionId})
    }
    if (session.status !== "open") {
      throw new PaymentsError(PAYMENTS_ERRORS.CHECKOUT_NOT_PAYABLE, {provider: this.name, sessionId, status: session.status})
    }
    if (outcome === "failed") {
      session.status = "failed"
      return this.emitWebhook("checkout.failed", {
        sessionId,
        reason: options.reason ?? "payment_failed",
        amount: session.amount,
        currency: session.currency,
      }, options)
    }
    session.status = "complete"
    const providerSubscriptionId = this.nextId("sub")
    const trial = 0
    const start = this.nowIso()
    this.subscriptions.set(providerSubscriptionId, {
      id: providerSubscriptionId,
      customerId: session.input.customerId,
      planKey: session.input.planKey,
      status: trial > 0 ? "trialing" : "active",
      amount: session.amount,
      currency: session.currency,
      currentPeriodStart: start,
      currentPeriodEnd: addInterval(start, session.input.interval),
      cancelAtPeriodEnd: false,
    })
    const paymentId = this.nextId("pay")
    this.payments.set(paymentId, {id: paymentId, status: "succeeded", amount: session.amount, currency: session.currency})
    return this.emitWebhook("checkout.completed", {
      sessionId,
      providerSubscriptionId,
      paymentId,
      amount: session.amount,
      currency: session.currency,
      customerId: session.input.customerId,
    }, options)
  }

  verifyWebhook(input: ProviderWebhookInput): ProviderWebhookVerification {
    const secret = input.secret ?? this.webhookSecret
    if (!secret) return {valid: false, reason: "missing_secret"}
    if (!input.payload || typeof input.payload !== "string") return {valid: false, reason: "missing_payload"}
    const parsed = parseSignatureHeader(input.signature)
    const timestamp = input.timestamp ?? parsed.timestamp
    assertNoCardData(parsed, "provider.verifyWebhook")
    if (!parsed.values.length) return {valid: false, reason: "missing_signature"}
    const freshness = checkTimestampFresh(timestamp, this.toleranceSeconds, this.clock())
    if (!freshness.fresh) return {valid: false, reason: freshness.reason}
    const expected = hmacHex(secret, `${timestamp}.${input.payload}`)
    const matched = parsed.values.some(value => safeEqualString(value, expected))
    if (!matched) return {valid: false, reason: "signature_mismatch"}
    let body: unknown
    try {
      body = JSON.parse(input.payload)
    } catch {
      return {valid: false, reason: "invalid_payload"}
    }
    if (!isRecord(body) || typeof body.eventId !== "string" || !body.eventId || typeof body.type !== "string") {
      return {valid: false, reason: "invalid_event"}
    }
    const data = isRecord(body.data) ? body.data : {}
    return {
      valid: true,
      event: {
        eventId: body.eventId,
        type: body.type,
        data,
        ...(typeof body.occurredAt === "string" ? {occurredAt: body.occurredAt} : {}),
      },
    }
  }

  health(): {status: "pass" | "warn" | "fail"; message: string} {
    return {
      status: "pass",
      message: `Fournisseur fake déterministe (${this.failureMode ? "échecs simulés" : "succès"})`,
    }
  }
}
